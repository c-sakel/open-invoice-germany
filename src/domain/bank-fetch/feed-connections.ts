/**
 * Verbindungen ueber einen Dienst (Kontoinformationsdienst, PayPal): anlegen mit sofortiger Pruefung, neu pruefen,
 * Zugangsdaten tauschen, trennen. Je Firma hoechstens eine Verbindung je Art (der Dienst buendelt beliebig viele Banken).
 * Die Zugangsdaten stehen nur verschluesselt in `secretEnc` und verlassen diese Schicht nie; gespeichert wird erst,
 * wenn der Dienst sie angenommen hat. Der automatische Abruf ist danach eingeschaltet, ohne PIN und ohne Sperrgefahr.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { BANK_FEED_SECRET_PURPOSE, decryptSecret, encryptSecret } from "@/lib/crypto/secrets";
import { logActivity } from "@/domain/activity/log";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { ensureBankMoneyAccount } from "@/domain/accounting/bank/ensure-account";
import { AccountingError } from "@/domain/accounting/errors";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { NotFoundError } from "@/domain/errors";
import { readKeyFile } from "@/domain/bank-feed/open-banking-io";
import { FeedError, type OnlineFeedKind, type RemoteAccount } from "@/domain/bank-feed/provider";
import { getOnlineFeed, isOnlineFeedKind } from "@/domain/bank-feed/registry";
import { onlineConnectSchema, payPalConnectSchema, selectAccountsInputSchema } from "@/schemas/bank-fetch";
import { connectionWatch } from "./connections";
import { BankFetchError } from "./errors";
import { MAX_FETCH_ACCOUNTS } from "./limits";
import { loadBankFetchSettings, nextAutoRunAt } from "./settings";
import { recordedChange } from "@/domain/audit/record";

const LABELS: Record<OnlineFeedKind, string> = { ONLINE: "Online-Verbindung", PAYPAL: "PayPal" };

export interface FeedConnectionRow {
  id: string;
  kind: OnlineFeedKind;
  state: string;
  secretEnc: string | null;
  autoEnabled: boolean;
  lastErrorCode: string | null;
}

/** Nicht archivierte Verbindung eines Dienstes; fremde, unbekannte und FinTS-Zugaenge sehen gleich aus (404). */
export async function loadFeedConnection(orgId: string, id: string): Promise<FeedConnectionRow> {
  const row = await dbInternal.bankConnection.findFirst({
    where: { id, orgId, archivedAt: null },
    select: { id: true, kind: true, state: true, secretEnc: true, autoEnabled: true, lastErrorCode: true },
  });
  if (!row || !isOnlineFeedKind(row.kind)) throw new NotFoundError("Bankzugang nicht gefunden.");
  return { ...row, kind: row.kind };
}

export function readFeedSecret(row: Pick<FeedConnectionRow, "secretEnc">): string {
  if (row.secretEnc === null) throw new BankFetchError("SECRET_UNREADABLE");
  try {
    return decryptSecret(row.secretEnc, BANK_FEED_SECRET_PURPOSE);
  } catch {
    throw new BankFetchError("SECRET_UNREADABLE");
  }
}

function secretFrom(kind: OnlineFeedKind, raw: unknown): string {
  if (kind === "PAYPAL") {
    const { clientId, clientSecret } = payPalConnectSchema.parse(raw);
    return JSON.stringify({ clientId, clientSecret });
  }
  return JSON.stringify(readKeyFile(onlineConnectSchema.parse(raw).keyFile));
}

/**
 * Konten des Dienstes uebernehmen: neue anlegen (gleich ausgewaehlt, solange die Grenze nicht erreicht ist), bekannte
 * fortschreiben. Ein Konto, das der Dienst nicht mehr nennt, bleibt mit seinem Verlauf stehen (der Abruf meldet es als abgelaufen).
 */
export async function storeRemoteAccounts(orgId: string, connectionId: string, remote: readonly RemoteAccount[], now: Date, actor: string = "system"): Promise<void> {
  await recordedChange({ orgId, actor, at: now }, { table: "BANK_CONNECTION_ACCOUNT", where: { connectionId, orgId } }, async (tx) => {
    const known = await tx.bankConnectionAccount.findMany({ where: { orgId, connectionId }, select: { id: true, iban: true, consentUntil: true } });
    const others = await tx.bankConnectionAccount.findMany({ where: { orgId, selected: true, connection: { archivedAt: null } }, select: { iban: true, connectionId: true } });
    let selected = others.length;
    for (const a of remote) {
      const row = known.find((k) => k.iban === a.iban);
      // Widerrufen vor dem genannten Ende: einmal auf „jetzt“ setzen und dabei bleiben (sonst gaebe es jeden Tag eine neue Meldung).
      const ended = row?.consentUntil != null && row.consentUntil <= now ? row.consentUntil : now;
      const live = {
        externalId: a.externalId,
        bankName: a.bankName,
        productName: a.name,
        currency: a.currency,
        camtSupported: true,
        consentUntil: a.needsRenewal && (a.consentUntil === null || a.consentUntil > now) ? ended : a.consentUntil,
        ...(a.balanceCents !== null ? { balanceCents: a.balanceCents, balanceAt: a.balanceAt ?? now } : {}),
      };
      if (row) {
        await tx.bankConnectionAccount.updateMany({ where: { id: row.id, orgId }, data: live });
        continue;
      }
      // Dasselbe Konto wird nicht ueber zwei Wege abgerufen.
      const select = selected < MAX_FETCH_ACCOUNTS && !others.some((o) => o.iban === a.iban);
      if (select) selected++;
      await tx.bankConnectionAccount.create({ data: { orgId, connectionId, iban: a.iban, ...live, selected: select }, select: { id: true } });
    }
  });
}

/** Geldkonten und bei PayPal die Vorschlagsregeln; ohne Buchhaltung passiert nichts. Regeln buchen nie von selbst. */
async function prepareAccounting(orgId: string, kind: OnlineFeedKind, remote: readonly RemoteAccount[], actor: string, now: Date): Promise<void> {
  for (const a of remote) await ensureBankMoneyAccount(orgId, { iban: a.iban, name: a.bankName }, actor, now);
  if (kind !== "PAYPAL") return;
  const rules = [
    { name: "PayPal-Gebühren", direction: "DBIT", accountIban: PAYPAL_ACCOUNT_ID, textContains: "PayPal-Gebühr", categoryKey: "BANKGEBUEHREN", idempotencyKey: "paypal-connect-fee" },
    { name: "PayPal: Umbuchung auf das Bankkonto", direction: "DBIT", accountIban: PAYPAL_ACCOUNT_ID, textContains: "Umbuchung auf das Bankkonto", categoryKey: "UMBUCHUNG", idempotencyKey: "paypal-connect-payout" },
    { name: "PayPal: Einzahlung vom Bankkonto", direction: "CRDT", accountIban: PAYPAL_ACCOUNT_ID, textContains: "Einzahlung vom Bankkonto", categoryKey: "UMBUCHUNG", idempotencyKey: "paypal-connect-deposit" },
  ];
  for (const rule of rules) {
    try {
      await createBankRule(orgId, rule, actor, { now });
    } catch (e) {
      // Buchhaltung aus, Kategorie umgebaut oder Regel spaeter vom Nutzer geaendert: das Verbinden gelingt trotzdem.
      if (!(e instanceof AccountingError)) throw e;
    }
  }
}

/** Zugangsdaten pruefen, speichern und die Konten lesen. Gibt es die Verbindung schon, werden nur die Zugangsdaten getauscht. */
export async function connectFeed(orgId: string, kind: OnlineFeedKind, raw: unknown, actor: string, now: Date = new Date()): Promise<string> {
  const secret = secretFrom(kind, raw);
  const remote = await getOnlineFeed(kind).listAccounts(secret);
  if (remote.length === 0) throw new FeedError("NO_ACCOUNT");
  const settings = await loadBankFetchSettings(orgId);
  const data = {
    secretEnc: encryptSecret(secret, BANK_FEED_SECRET_PURPOSE),
    state: "READY",
    autoEnabled: true,
    nextAutoAt: nextAutoRunAt(now, settings.autoHour),
    lastErrorCode: null,
    credentialsChangedAt: now,
  } satisfies Prisma.BankConnectionUpdateManyMutationInput;
  const { id, created } = await recordedChange({ orgId, actor, at: now }, { table: "BANK_CONNECTION", where: { orgId, kind, archivedAt: null } }, async (tx) => {
    const existing = await tx.bankConnection.findFirst({ where: { orgId, kind, archivedAt: null }, select: { id: true } });
    if (existing) {
      await tx.bankConnection.updateMany({ where: { id: existing.id, orgId }, data });
      return { id: existing.id, created: false };
    }
    const row = await tx.bankConnection.create({ data: { orgId, kind, label: LABELS[kind], bankCode: "", url: "", userId: "", ...data }, select: { id: true } });
    return { id: row.id, created: true };
  });
  await storeRemoteAccounts(orgId, id, remote, now, actor);
  await prepareAccounting(orgId, kind, remote, actor, now);
  await logActivity(dbInternal, {
    orgId,
    entityType: "BANK_CONNECTION",
    entityId: id,
    type: created ? "BANK_CONNECTION_CREATED" : "BANK_CONNECTION_UPDATED",
    actor,
    at: now,
    data: created ? { kind, accounts: remote.length } : { kind, changed: ["secret"] },
  });
  return id;
}

/** Trennen: archivieren und die Zugangsdaten loeschen. Umsaetze, Konten und Protokoll bleiben. */
export async function disconnectFeed(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  const row = await loadFeedConnection(orgId, id);
  await recordedChange({ orgId, actor, at: now, action: "ARCHIVE" }, connectionWatch(orgId, id), async (tx) => {
    const res = await tx.bankConnection.updateMany({
      where: { id: row.id, orgId, archivedAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
      data: { state: "ARCHIVED", archivedAt: now, secretEnc: null, autoEnabled: false, nextAutoAt: null, leaseUntil: null },
    });
    if (res.count !== 1) throw new BankFetchError("BUSY");
    await tx.bankConnectionAccount.updateMany({ where: { connectionId: row.id, orgId }, data: { selected: false } });
  });
  await logActivity(dbInternal, { orgId, entityType: "BANK_CONNECTION", entityId: id, type: "BANK_CONNECTION_ARCHIVED", actor, at: now, data: { kind: row.kind } });
}

export async function selectFeedAccounts(orgId: string, id: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const wanted = new Set(selectAccountsInputSchema.parse(raw).accountIds);
  await loadFeedConnection(orgId, id);
  const accounts = await dbInternal.bankConnectionAccount.findMany({ where: { orgId, connectionId: id }, select: { id: true } });
  for (const w of wanted) if (!accounts.some((a) => a.id === w)) throw new NotFoundError("Konto nicht gefunden.");
  const others = await dbInternal.bankConnectionAccount.count({ where: { orgId, selected: true, connectionId: { not: id }, connection: { archivedAt: null } } });
  if (others + wanted.size > MAX_FETCH_ACCOUNTS) throw new BankFetchError("LIMIT_ACCOUNTS");
  await recordedChange({ orgId, actor, at: now }, connectionWatch(orgId, id), async (tx) => {
    await tx.bankConnectionAccount.updateMany({ where: { orgId, connectionId: id, id: { in: [...wanted] } }, data: { selected: true } });
    await tx.bankConnectionAccount.updateMany({ where: { orgId, connectionId: id, id: { notIn: [...wanted] } }, data: { selected: false } });
  });
  await logActivity(dbInternal, { orgId, entityType: "BANK_CONNECTION", entityId: id, type: "BANK_CONNECTION_UPDATED", actor, at: now, data: { changed: ["accounts"], selected: wanted.size } });
}
