/**
 * Kern der Server-Actions „Konto verbinden“ fuer Kontodienst und PayPal: gleiche Ergebnisform und feste Texte wie
 * `bank-fetch-core.ts`. Zugangsdaten gehen nur hinein; Antworten enthalten Namen, maskierte IBAN, Stand und Datum.
 */
import { z } from "zod";
import { maskIban } from "@/lib/iban";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import type { OnlineFeedKind } from "@/domain/bank-feed/provider";
import { isOnlineFeedKind } from "@/domain/bank-feed/registry";
import { connectFeed, disconnectFeed, selectFeedAccounts } from "@/domain/bank-fetch/feed-connections";
import { startFeedFetch } from "@/domain/bank-fetch/feed-run";
import { dbInternal } from "@/lib/db";
import { failure, type UiResult } from "./bank-fetch-core";
import { bankFetchErrorText, connectionStateText } from "./bank-fetch-ui";

export interface FeedAccountClientView {
  id: string;
  name: string;
  /** null bei PayPal. */
  ibanMasked: string | null;
  selected: boolean;
  balanceCents: number | null;
  consentUntil: string | null;
  expired: boolean;
}

export interface FeedConnectionClientView {
  id: string;
  kind: OnlineFeedKind;
  title: string;
  state: string;
  stateText: string;
  ok: boolean;
  problem: string | null;
  autoEnabled: boolean;
  lastSuccessAt: string | null;
  accounts: FeedAccountClientView[];
}

const idSchema = z.string().min(1).max(64);
const kindSchema = z.enum(["ONLINE", "PAYPAL"]);

export async function loadFeedConnections(orgId: string, now: Date = new Date()): Promise<FeedConnectionClientView[]> {
  const rows = await dbInternal.bankConnection.findMany({
    where: { orgId, archivedAt: null, kind: { in: ["ONLINE", "PAYPAL"] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, kind: true, state: true, autoEnabled: true, lastErrorCode: true, lastSuccessAt: true,
      accounts: { orderBy: [{ createdAt: "asc" }, { iban: "asc" }], select: { id: true, iban: true, bankName: true, productName: true, selected: true, balanceCents: true, consentUntil: true } },
    },
  });
  return rows.flatMap((c) =>
    isOnlineFeedKind(c.kind)
      ? [
          {
            id: c.id,
            kind: c.kind,
            title: c.kind === "PAYPAL" ? "PayPal" : "Banken über open-banking.io",
            state: c.state,
            stateText: c.state === "READY" ? "Verbunden" : connectionStateText(c.state),
            ok: c.state === "READY",
            problem: c.lastErrorCode === null ? null : bankFetchErrorText(c.lastErrorCode),
            autoEnabled: c.autoEnabled,
            lastSuccessAt: c.lastSuccessAt?.toISOString() ?? null,
            accounts: c.accounts.map((a) => ({
              id: a.id,
              name: a.bankName ?? a.productName ?? "Bankkonto",
              ibanMasked: a.iban === PAYPAL_ACCOUNT_ID ? null : maskIban(a.iban),
              selected: a.selected,
              balanceCents: a.balanceCents,
              consentUntil: a.consentUntil?.toISOString() ?? null,
              expired: a.consentUntil !== null && a.consentUntil <= now,
            })),
          },
        ]
      : [],
  );
}

const newText = (n: number, complete: boolean): string => (n === 0 ? (complete ? "Alles aktuell, keine neuen Umsätze." : "Keine neuen Umsätze.") : n === 1 ? "1 neuer Umsatz geholt." : `${n} neue Umsätze geholt.`);

export interface FeedFetchUi {
  imported: number;
  text: string;
  /** Feste Texte, je Fehler einmal. */
  problems: string[];
}

/** Ohne `id` alle Verbindungen der Firma, die keine PIN brauchen. Eine gestoerte Verbindung haelt die anderen nicht auf. */
export async function fetchFeedsCore(orgId: string, actor: string, id: unknown): Promise<UiResult<FeedFetchUi>> {
  try {
    const ids =
      id === null
        ? (await dbInternal.bankConnection.findMany({ where: { orgId, archivedAt: null, kind: { in: ["ONLINE", "PAYPAL"] } }, orderBy: { createdAt: "asc" }, select: { id: true } })).map((c) => c.id)
        : [idSchema.parse(id)];
    let imported = 0;
    let fetched = false;
    const problems = new Set<string>();
    for (const one of ids) {
      try {
        const { runs, code } = await startFeedFetch(orgId, one, {}, actor);
        imported += runs.reduce((sum, r) => sum + r.importedCount, 0);
        fetched ||= runs.some((r) => r.result === "OK");
        if (code !== null) problems.add(bankFetchErrorText(code));
      } catch (e) {
        problems.add(failure(e, "Abruf").error);
      }
    }
    if (!fetched && problems.size > 0) return { ok: false, error: [...problems].join(" ") };
    return { ok: true, data: { imported, text: newText(imported, problems.size === 0), problems: [...problems] } };
  } catch (e) {
    return failure(e, "Abruf");
  }
}

export interface FeedConnectedUi {
  connection: FeedConnectionClientView;
  fetch: FeedFetchUi | null;
  /** Verbunden, aber der erste Abruf ging nicht. */
  fetchError: string | null;
}

/** Zugangsdaten pruefen, speichern und gleich die ersten Umsaetze holen. */
export async function connectFeedCore(orgId: string, actor: string, kind: unknown, input: unknown): Promise<UiResult<FeedConnectedUi>> {
  try {
    const id = await connectFeed(orgId, kindSchema.parse(kind), input, actor);
    const first = await fetchFeedsCore(orgId, actor, id);
    const connection = (await loadFeedConnections(orgId)).find((c) => c.id === id);
    if (!connection) return { ok: false, error: bankFetchErrorText(null) };
    return { ok: true, data: { connection, fetch: first.ok ? first.data : null, fetchError: first.ok ? null : first.error } };
  } catch (e) {
    return failure(e, "Konto verbinden");
  }
}

export async function disconnectFeedCore(orgId: string, actor: string, id: unknown): Promise<UiResult> {
  try {
    await disconnectFeed(orgId, idSchema.parse(id), actor);
    return { ok: true };
  } catch (e) {
    return failure(e, "Verbindung trennen");
  }
}

export async function selectFeedAccountsCore(orgId: string, actor: string, id: unknown, accountIds: unknown): Promise<UiResult> {
  try {
    await selectFeedAccounts(orgId, idSchema.parse(id), { accountIds }, actor);
    return { ok: true };
  } catch (e) {
    return failure(e, "Konten auswählen");
  }
}
