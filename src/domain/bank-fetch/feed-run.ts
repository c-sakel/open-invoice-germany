/**
 * Abruf ueber einen Dienst (Kontoinformationsdienst, PayPal): manuell und automatisch derselbe Ablauf, ohne Dialog und ohne
 * PIN. Je Verbindung laeuft hoechstens ein Abruf (Sperre in der Datenbank). Protokoll, Zeitraeume und Meldungen sind
 * dieselben wie beim FinTS-Abruf; die Umsaetze gelangen ueber `importFeedStatement` in den Bankabgleich.
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { BankImportConflictError, BankImportDuplicateError, importFeedStatement, importsDebits } from "@/domain/bank/import";
import { CamtFormatError } from "@/domain/bank/errors";
import { FeedError } from "@/domain/bank-feed/provider";
import { getOnlineFeed } from "@/domain/bank-feed/registry";
import { feedFetchInputSchema } from "@/schemas/bank-fetch";
import { BankFetchError } from "./errors";
import { loadFeedConnection, readFeedSecret, storeRemoteAccounts } from "./feed-connections";
import { acquireLease, releaseLease } from "./lease";
import { CONSENT_WARN_DAYS, MANUAL_FETCH_MIN_INTERVAL_MS, MAX_TRANSIENT_ATTEMPTS_PER_DAY, TRANSIENT_RETRY_MIN_MS } from "./limits";
import { notifyFeedAction, notifyFetchDoubtful, notifyFetchError } from "./notify";
import { assertManualFromAllowed, recordRun, SYSTEM_ACTOR, type RunContext } from "./run";
import type { RunSummary } from "./run-types";
import { loadBankFetchSettings } from "./settings";
import { addDays, berlinToday, fetchWindow, nextAutoAt } from "./window";

/** Der Zugang selbst ist unbrauchbar: erst mit neuen Zugangsdaten weiter. */
const CREDENTIAL_CODES: ReadonlySet<string> = new Set(["CREDENTIALS_REJECTED", "KEY_FILE_INVALID", "SECRET_UNREADABLE"]);
const TRANSIENT_CODES: ReadonlySet<string> = new Set(["SERVICE_UNREACHABLE", "RATE_LIMITED_REMOTE"]);

const dayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

interface FeedRun {
  runs: RunSummary[];
  /** Erster Fehler; null = alles abgerufen. */
  code: string | null;
}

async function execute(orgId: string, connectionId: string, trigger: "AUTO" | "MANUAL", actorLabel: string, manualFrom: string | undefined, now: Date): Promise<FeedRun> {
  const pre = await loadFeedConnection(orgId, connectionId);
  if (trigger === "MANUAL") {
    if (manualFrom !== undefined) await assertManualFromAllowed(orgId, manualFrom, now);
    const recent = await dbInternal.bankFetchRun.findFirst({
      where: { orgId, connectionId, trigger: "MANUAL", startedAt: { gt: new Date(now.getTime() - MANUAL_FETCH_MIN_INTERVAL_MS) } },
      select: { id: true },
    });
    if (recent) throw new BankFetchError("RATE_LIMITED");
  }
  const lease = await acquireLease(orgId, connectionId, now);
  if (lease === null) throw new BankFetchError("BUSY");
  const ctx: RunContext = { orgId, connectionId, trigger, now, actorLabel, runs: [] };
  let code: string | null = null;
  try {
    const conn = await loadFeedConnection(orgId, connectionId);
    const feed = getOnlineFeed(pre.kind);
    try {
      const secret = readFeedSecret(conn);
      const settings = await loadBankFetchSettings(orgId);
      const chosen = await dbInternal.bankConnectionAccount.findMany({ where: { orgId, connectionId, selected: true }, select: { externalId: true } });
      await feed.refresh(secret, chosen.flatMap((a) => (a.externalId === null ? [] : [a.externalId])));
      const remote = await feed.listAccounts(secret);
      await storeRemoteAccounts(orgId, connectionId, remote, now);
      const accounts = await dbInternal.bankConnectionAccount.findMany({
        where: { orgId, connectionId, selected: true },
        orderBy: { iban: "asc" },
        select: { id: true, iban: true, externalId: true, lastFetchedTo: true },
      });
      const includeDebits = await importsDebits(orgId);
      for (const acc of accounts) {
        const window = fetchWindow({
          today: berlinToday(now),
          lastFetchedTo: acc.lastFetchedTo ? acc.lastFetchedTo.toISOString().slice(0, 10) : null,
          firstFetchDays: settings.firstFetchDays,
          mode: trigger,
          manualFrom,
          maxHistoryDays: null,
        });
        const live = remote.find((r) => r.iban === acc.iban);
        if (!live || live.needsRenewal) {
          // Der Dienst hat hoechstens noch den alten Stand: der Abrufstand bleibt stehen, damit nach der Erneuerung nichts fehlt.
          await recordRun(ctx, acc, window, "CONSENT_EXPIRED", []);
          code ??= "CONSENT_EXPIRED";
          continue;
        }
        try {
          const res = await feed.fetch(secret, live.externalId, window.from, window.to, { includeDebits });
          const bytes = Buffer.byteLength(JSON.stringify(res.raw), "utf8");
          const imported = await importFeedStatement(orgId, res.transactions, {
            actor: actorLabel,
            format: pre.kind,
            accountIban: acc.iban,
            from: window.from,
            to: window.to,
            includeDebits,
            entryCount: res.entryCount,
            skippedReasons: res.skippedReasons,
            raw: res.raw,
            balance: live.balanceCents === null ? null : { amountCents: live.balanceCents, at: live.balanceAt ?? now },
            now,
          }).catch((e: unknown) => {
            if (e instanceof BankImportDuplicateError) return { importId: e.importId, importedCount: 0, duplicateCount: res.transactions.length, doubtful: [], doubtfulCount: 0 };
            throw e;
          });
          await dbInternal.bankConnectionAccount.updateMany({ where: { id: acc.id, orgId }, data: { lastFetchedTo: dayDate(window.to) } });
          const doubts = { doubtful: imported.doubtful, doubtfulCount: imported.doubtfulCount };
          await recordRun(ctx, acc, window, "OK", [], { documents: 1, bytes, importId: imported.importId, importedCount: imported.importedCount, duplicateCount: imported.duplicateCount, doubts });
          if (trigger === "AUTO") await notifyFetchDoubtful(orgId, connectionId, doubts, now);
        } catch (e) {
          const c = e instanceof FeedError ? e.code : e instanceof CamtFormatError ? e.code : e instanceof BankImportConflictError ? "IMPORT_CONFLICT" : null;
          if (c === null) throw e;
          await recordRun(ctx, acc, window, c, []);
          code ??= c;
          // Ohne gueltigen Zugang oder ohne Dienst scheitern die uebrigen Konten genauso.
          if (CREDENTIAL_CODES.has(c) || TRANSIENT_CODES.has(c)) break;
        }
      }
      if (accounts.length === 0) throw new BankFetchError("NO_ACCOUNT_SELECTED");
    } catch (e) {
      if (!(e instanceof FeedError) && !(e instanceof BankFetchError && e.code === "SECRET_UNREADABLE")) throw e;
      code ??= e.code;
      await recordRun(ctx, null, null, e.code, []);
    }
    await conclude(orgId, connectionId, trigger, code, ctx.runs.some((r) => r.result === "OK"), now);
    return { runs: ctx.runs, code };
  } finally {
    await releaseLease(orgId, connectionId, lease);
  }
}

/** Zustand und naechster Lauf. Nur unbrauchbare Zugangsdaten schalten den automatischen Abruf aus. */
async function conclude(orgId: string, connectionId: string, trigger: "AUTO" | "MANUAL", code: string | null, anySuccess: boolean, now: Date): Promise<void> {
  const row = await dbInternal.bankConnection.findFirst({ where: { id: connectionId, orgId, archivedAt: null }, select: { transientFailuresToday: true } });
  if (!row) return;
  const settings = await loadBankFetchSettings(orgId);
  const invalid = code !== null && CREDENTIAL_CODES.has(code);
  const transient = code !== null && TRANSIENT_CODES.has(code);
  const again = transient && trigger === "AUTO" && row.transientFailuresToday + 1 < MAX_TRANSIENT_ATTEMPTS_PER_DAY;
  await dbInternal.bankConnection.updateMany({
    where: { id: connectionId, orgId, archivedAt: null },
    data: {
      state: code === null ? "READY" : code === "CONSENT_EXPIRED" ? "SCA_REQUIRED" : transient ? "READY" : "ERROR",
      lastErrorCode: code,
      lastAttemptAt: now,
      ...(anySuccess ? { lastSuccessAt: now } : {}),
      transientFailuresToday: transient ? { increment: 1 } : 0,
      ...(invalid ? { autoEnabled: false, nextAutoAt: null } : { nextAutoAt: again ? new Date(now.getTime() + TRANSIENT_RETRY_MIN_MS) : nextAutoAt(now, settings.autoHour) }),
    },
  });
}

/** „Jetzt abrufen“ in der Oberflaeche. Fehler je Konto stehen im Ergebnis, nicht als Ausnahme. */
export async function startFeedFetch(orgId: string, connectionId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<FeedRun> {
  const input = feedFetchInputSchema.parse(raw);
  return execute(orgId, connectionId, "MANUAL", actor, input.from, now);
}

/** Automatischer Abruf (nur Hintergrund-Job) mit Meldungen. */
export async function runScheduledFeed(orgId: string, connectionId: string, now: Date): Promise<RunSummary[]> {
  const { runs, code } = await execute(orgId, connectionId, "AUTO", SYSTEM_ACTOR, undefined, now);
  if (code !== null && CREDENTIAL_CODES.has(code)) await notifyFeedAction(orgId, connectionId, "CREDENTIALS", now);
  else if (code !== null && code !== "CONSENT_EXPIRED") await notifyFetchError(orgId, connectionId, code, now);
  return runs;
}

/** Erinnerung vor und nach dem Ende einer Freigabe, je Konto und Ablauftag genau einmal. */
export async function warnExpiringConsents(now: Date): Promise<void> {
  const limit = dayDate(addDays(berlinDateKey(now), CONSENT_WARN_DAYS + 1));
  const rows = await dbInternal.bankConnectionAccount.findMany({
    where: { selected: true, consentUntil: { not: null, lt: limit }, connection: { archivedAt: null, kind: "ONLINE", autoEnabled: true } },
    select: { id: true, orgId: true, connectionId: true, consentUntil: true },
  });
  for (const r of rows) {
    if (r.consentUntil === null) continue;
    await notifyFeedAction(r.orgId, r.connectionId, r.consentUntil <= now ? "EXPIRED" : "RENEW_SOON", now, { id: r.id, until: r.consentUntil });
  }
}
