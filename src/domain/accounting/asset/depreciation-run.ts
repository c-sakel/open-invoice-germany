/**
 * AfA-Jahreslauf und Storno je Anlagegut-Jahr (Plan 24d D9), Schreibpfad GoBD.
 *
 * - `previewDepreciation`: je Anlagegut des Jahres Betrag, AfA- und Anlagekonto oder der Grund der Auslassung (abgegangen,
 *   storniert, schon gebucht, Vorjahr fehlt, Konto fehlt, Eröffnung fehlt), dazu Buchungszeilen auf Anlagekonten ohne
 *   Anlagegut (bis 31.12. des Jahres) und `previewHash` = SHA-256 der kanonischen Liste (ohne Bezeichnungen). `blockers`
 *   nennt, was den Lauf jetzt verhindert (zu früh, Dezember geschlossen, Geschäftsjahr fehlt); nicht Teil des Hashes.
 * - `runDepreciation`: Ketten-Retry, eine Transaktion, Sperrreihenfolge D14: Org -> FixedAsset (alle Güter der Firma, nach
 *   Id sortiert). Die Vorschau wird unter Sperre neu gebildet; anderer Hash -> `PREVIEW_CHANGED`. Buchungstag 31.12. (Berlin),
 *   höchstens morgen (`BOOKING_DATE_INVALID`), Dezember offen (`PERIOD_CLOSED`). Je Gut ein Ereignis `DEPRECIATION` mit
 *   `eventKey = DEPR:<asset>:<jahr>:<generation>` (unique je Firma) und eine Buchung D AfA-Konto / C Anlagekonto (Herkunft
 *   `ASSET`, Herkunfts-Id = Ereignis). Ein Konflikt auf dem Ereignisschlüssel -> `DEPRECIATION_EXISTS` (keine Teilbuchung).
 *   ChangeLog `DEPRECIATION_RUN`/`RUN` {Jahr, Anzahl, Summe, Hash, Ereignisse}. Idempotenz: Lauf-Id = SHA-256 über Firma und
 *   Schlüssel; gleiche Eingabe -> gespeichertes Ergebnis (`replayed`), sonst `IDEMPOTENCY_CONFLICT`.
 * - `reverseDepreciation`: AfA-Ereignis der Firma (sonst 404), aktiv und Gut nicht abgegangen (Sammelposten ausgenommen, der
 *   Abgang mindert den Pool nicht), sonst `ASSET_STATE`; Dezember des AfA-Jahres offen (sonst `PERIOD_CLOSED` mit Hinweis
 *   „Dezember des Jahres erst wieder öffnen“, damit der Neulauf möglich bleibt). Generalumkehr der Buchung (Datum nach Spec 3.7) und Ereignis
 *   `REVERSAL`; danach ist das Jahr erneut buchbar (nächste Generation). ChangeLog `FIXED_ASSET`/`DEPRECIATION_REVERSE`.
 *
 * Gebucht wird je Jahr der Planbetrag; fehlt eine AfA eines früheren Planjahres (z. B. nach Storno), wartet das Gut
 * (`PRIOR_YEAR_MISSING`), damit Buchwert und Journal übereinstimmen (gleiche Regel wie beim Abgang). Mindert Skonto die
 * Anschaffungskosten nach der AfA des Jahres, bucht ein weiterer Lauf des Jahres den Unterschied (auch negativ); ist der
 * Dezember schon geschlossen, gleicht das Folgejahr aus.
 */
import { readTransaction } from "@/lib/db-read";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow, lockRows } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { canonicalize } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { depreciationReverseSchema, depreciationRunSchema, type AssetGroup, type AssetMethod } from "@/schemas/accounting-report";
import { ACCOUNTING_CHARTS, type AccountingChart } from "@/schemas/accounting";
import { AccountingError, type AccountingErrorCode } from "../errors";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { assertBookableWithinTx } from "../journal/bookable";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "../journal/write";
import { assertNotAfterTomorrow } from "../manual-entry";
import { costChangesByLine, reducedCents, withCostChanges } from "./cost-changes";
import {
  assetAccountNumber,
  depreciationEventKey,
  depreciationPurpose,
  monthlySchedule,
  planDepreciation,
  plannedYears,
  resolveAssetAccount,
  type AssetLedgerAccount,
} from "../posting/asset";
import {
  ASSET_SELECT,
  EVENT_SELECT,
  FIXED_ASSET_ENTITY,
  activeEvents,
  assertAccountingEnabledWithinTx,
  asGroup,
  asMethod,
  candidateLineWhere,
  detailOf,
  loadAssetLedgerWithinTx,
  loadAssetWithinTx,
  planFacts,
  type AssetDetail,
  type AssetRow,
  type EventRow,
} from "./read";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

export const DEPRECIATION_RUN_ENTITY = "DEPRECIATION_RUN";
export const DEPRECIATION_NOT_FOUND = "Abschreibung nicht gefunden.";
const CANDIDATE_LIMIT = 1000;

/** Grund, aus dem ein Anlagegut im Lauf nicht gebucht wird. */
export type DepreciationSkipReason = "DISPOSED" | "CANCELLED" | "ALREADY_BOOKED" | "PRIOR_YEAR_MISSING" | "ACCOUNT_MISSING" | "OPENING_ENTRY_MISSING";

/** Hindernis des Laufs: Fehlercode des ganzen Laufs oder `PRIOR_YEAR_MISSING` (einzelne Güter warten auf ein Vorjahr). */
export type DepreciationBlocker = AccountingErrorCode | "PRIOR_YEAR_MISSING";

/** Fester Hinweis (P9): Storno nur bei offenem Dezember des AfA-Jahres, damit ein Neulauf möglich bleibt. */
export const DECEMBER_REOPEN_HINT = "Dezember des Jahres erst wieder öffnen";

const eventIdSchema = z.string().min(1).max(64);

export interface DepreciationPreviewItem {
  assetId: string;
  number: number;
  name: string;
  method: AssetMethod;
  group: AssetGroup;
  /** Zu buchender Betrag (negativ: Berichtigung nach Skonto); bei „schon gebucht“/„abgegangen“ die gebuchte AfA des Jahres, sonst der Planbetrag. */
  amountCents: number;
  /** AfA-Konto (Soll) und Anlagekonto (Haben); null, wenn nicht gebucht wird. */
  debitAccount: number | null;
  creditAccount: number | null;
  /** Generation des Ereignisschlüssels (Zahl früherer AfA-Ereignisse des Jahres); null, wenn nicht gebucht wird. */
  generation: number | null;
  /** null = wird gebucht. */
  reason: DepreciationSkipReason | null;
}

export interface DepreciationCandidate {
  lineId: string;
  journalEntryId: string;
  /** Berliner Tag (ISO). */
  bookingDate: string;
  accountNumber: number;
  amountCents: number;
  text: string;
}

export interface DepreciationPreview {
  year: number;
  /** Buchungstag (Berliner Tag, ISO): 31.12. des Jahres. */
  bookingDate: string;
  items: DepreciationPreviewItem[];
  /** Zahl und Summe der zu buchenden Güter. */
  count: number;
  totalCents: number;
  /** Buchungszeilen auf Anlagekonten ohne Anlagegut (Buchungstag bis 31.12. des Jahres, neueste zuerst, höchstens 1.000). */
  candidates: DepreciationCandidate[];
  /**
   * Gutschriften des Lieferanten auf Anlagekonten im Jahr (Haben mit Kategorie). Sie lassen sich keinem Anlagegut sicher
   * zuordnen und mindern dessen Anschaffungskosten deshalb nicht von selbst: nur Hinweis, nicht Teil des Hashes.
   */
  credits: DepreciationCandidate[];
  /**
   * Was den Lauf jetzt verhindert (Fehlercodes) bzw. für einzelne Güter aufhält (`PRIOR_YEAR_MISSING`: AfA eines früheren
   * Jahres fehlt, erst dieses Jahr laufen lassen); leer = alles buchbar.
   */
  blockers: DepreciationBlocker[];
  previewHash: string;
}

export interface DepreciationRunEvent {
  eventId: string;
  assetId: string;
  number: number;
  amountCents: number;
  journalEntryId: string;
}

export interface DepreciationRunResult {
  runId: string;
  year: number;
  count: number;
  totalCents: number;
  events: DepreciationRunEvent[];
  replayed: boolean;
}

export interface DepreciationReverseResult {
  eventId: string;
  reversalEventId: string;
  reversalEntryId: string;
  /** Berliner Tag der Gegenbuchung (ISO). */
  date: string;
  /** true: Dezember geschlossen, Gegenbuchung im ersten offenen Folgemonat. */
  shifted: boolean;
  asset: AssetDetail;
  replayed: boolean;
}

/** Deterministische Id (UUID-Format) aus SHA-256 über Firma, Vorgang und Schlüssel. */
function idFor(orgId: string, operation: string, idempotencyKey: string): string {
  const h = createHash("sha256").update(`depreciation:${operation}:${orgId}:${idempotencyKey}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Ereignisschlüssel der Gegenbuchung einer AfA (eindeutig je Firma). */
export function depreciationReversalEventKey(eventId: string): string {
  return `DEPR-REV:${eventId}`;
}

/** Buchungstag des Laufs: 31.12. (Berliner Mitternacht). */
function runDay(year: number): Date {
  return berlinMidnight(year, 12, 31);
}

function checkedYear(year: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new AccountingError("VALIDATION");
  return year;
}

async function chartWithinTx(tx: Tx, orgId: string): Promise<AccountingChart> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true } });
  const chart = ACCOUNTING_CHARTS.find((c) => c === s?.chart);
  if (!chart) throw new AccountingError("NOT_SET_UP");
  return chart;
}

/** Monate des Jahres mit AfA (linear, Altbestand, GWG); Sammelposten -> null. */
function monthsInYear(asset: AssetRow, year: number): number | null {
  const schedule = monthlySchedule(planFacts(asset));
  if (schedule === null) return null;
  const startIdx = schedule.start.year * 12 + schedule.start.month - 1;
  const first = Math.max(startIdx, year * 12);
  const last = Math.min(startIdx + schedule.months - 1, year * 12 + 11);
  return Math.max(0, last - first + 1);
}

interface ItemPlan {
  item: DepreciationPreviewItem;
  asset: AssetRow;
}

/** Vorschau-Zeile eines Anlageguts (null = im Jahr nicht relevant). */
function planItem(asset: AssetRow, events: readonly EventRow[], year: number, chart: AccountingChart, accounts: readonly AssetLedgerAccount[]): DepreciationPreviewItem | null {
  const method = asMethod(asset.method);
  const group = asGroup(asset.group);
  const base = { assetId: asset.id, number: asset.number, name: asset.name, method, group, debitAccount: null, creditAccount: null, generation: null };
  const active = activeEvents(events);
  const cancel = active.find((e) => e.kind === "CANCEL");
  const disposal = active.find((e) => e.kind === "DISPOSAL");
  const bookedIn = (y: number) => active.filter((e) => e.kind === "DEPRECIATION" && e.year === y).reduce((s, e) => s + e.amountCents, 0);
  const hasBooking = (y: number) => active.some((e) => e.kind === "DEPRECIATION" && e.year === y);

  if (asset.source === "OPENING" && asset.openingEntry === null) {
    // Datenfehler (Eröffnung fehlt): ohne Restbuchwert kein Plan; nur anzeigen, solange das Gut nicht storniert ist.
    return cancel ? null : { ...base, amountCents: 0, reason: "OPENING_ENTRY_MISSING" };
  }
  const planned = plannedYears(planFacts(asset, events));
  const plannedCents = planned.find((y) => y.year === year)?.amountCents ?? 0;
  const booked = bookedIn(year);
  // Anschaffungskosten nachträglich gemindert (Skonto): das Jahr wird auf den neuen Plan berichtigt, auch wenn schon gebucht.
  const correction = asset.costChanges.length > 0 ? plannedCents - booked : 0;
  const corrects = correction !== 0 && (hasBooking(year) || (method !== "POOL" && disposal !== undefined && disposal.year !== null && disposal.year <= year));

  if (cancel) {
    if (plannedCents === 0 || (cancel.year ?? 0) < year) return null;
    return { ...base, amountCents: plannedCents, reason: "CANCELLED" };
  }
  if (!corrects && method !== "POOL" && disposal && disposal.year !== null && disposal.year <= year) {
    // Abgang bucht die AfA des Abgangsjahres selbst; danach keine AfA mehr.
    if (disposal.year < year) return null;
    return { ...base, amountCents: booked, reason: "DISPOSED" };
  }
  if (!corrects && hasBooking(year)) return { ...base, amountCents: booked, reason: "ALREADY_BOOKED" };
  const amountCents = corrects ? correction : plannedCents;
  if (amountCents === 0) return null;
  if (planned.some((y) => y.year < year && y.amountCents !== 0 && !hasBooking(y.year))) return { ...base, amountCents, reason: "PRIOR_YEAR_MISSING" };
  let debit: number;
  let credit: number;
  try {
    debit = resolveAssetAccount(depreciationPurpose(method, group), chart, accounts);
    credit = assetAccountNumber(asset.ledgerAccount.number, accounts);
  } catch (e) {
    if (e instanceof AccountingError && e.code === "ASSET_ACCOUNT_MISSING") return { ...base, amountCents, reason: "ACCOUNT_MISSING" };
    throw e;
  }
  const generation = events.filter((e) => e.kind === "DEPRECIATION" && e.year === year).length;
  return { ...base, amountCents, debitAccount: debit, creditAccount: credit, generation, reason: null };
}

/** Kanonische Liste ohne Bezeichnungen (Stammtexte ändern die Buchung nicht). */
function previewHashOf(year: number, items: readonly DepreciationPreviewItem[], candidates: readonly DepreciationCandidate[]): string {
  return sha256(
    canonicalize({
      year,
      items: items.map((i) => ({ assetId: i.assetId, number: i.number, method: i.method, group: i.group, amountCents: i.amountCents, debitAccount: i.debitAccount, creditAccount: i.creditAccount, generation: i.generation, reason: i.reason })),
      candidates: candidates.map((c) => c.lineId),
    }),
  );
}

async function blockersWithinTx(tx: Tx, orgId: string, year: number, now: Date, items: readonly DepreciationPreviewItem[]): Promise<DepreciationBlocker[]> {
  const out: DepreciationBlocker[] = [];
  try {
    assertNotAfterTomorrow(`${year}-12-31`, now);
  } catch (e) {
    if (!(e instanceof AccountingError)) throw e;
    out.push(e.code);
  }
  try {
    await assertBookableWithinTx(tx, orgId, runDay(year), "POST", { now });
  } catch (e) {
    if (!(e instanceof AccountingError)) throw e;
    out.push(e.code);
  }
  if (items.some((i) => i.reason === "PRIOR_YEAR_MISSING")) out.push("PRIOR_YEAR_MISSING");
  return out;
}

/** Vorschau innerhalb einer Transaktion (Lesen; im Lauf unter Sperre). */
async function previewWithinTx(tx: Tx, orgId: string, year: number, now: Date): Promise<{ preview: DepreciationPreview; plans: ItemPlan[] }> {
  const chart = await chartWithinTx(tx, orgId);
  const accounts = await loadAssetLedgerWithinTx(tx, orgId);
  const assets = await withCostChanges(tx, orgId, await tx.fixedAsset.findMany({ where: { orgId }, orderBy: { number: "asc" }, select: ASSET_SELECT }));
  const events = await tx.assetEvent.findMany({ where: { orgId }, orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: EVENT_SELECT });
  const byAsset = new Map<string, EventRow[]>();
  for (const e of events) byAsset.set(e.assetId, [...(byAsset.get(e.assetId) ?? []), e]);

  const plans: ItemPlan[] = [];
  for (const asset of assets) {
    const item = planItem(asset, byAsset.get(asset.id) ?? [], year, chart, accounts);
    if (item !== null) plans.push({ item, asset });
  }
  const items = plans.map((p) => p.item);
  const booking = items.filter((i) => i.reason === null);

  const listArgs = {
    orderBy: [{ entry: { bookingDate: "desc" } }, { entryId: "asc" }, { lineNo: "asc" }],
    take: CANDIDATE_LIMIT,
    select: { id: true, entryId: true, accountNumber: true, amountCents: true, entry: { select: { bookingDate: true, text: true } } },
  } satisfies Prisma.JournalLineFindManyArgs;
  const nextYear = berlinMidnight(year + 1, 1, 1);
  const lines = await tx.journalLine.findMany({ where: { AND: [candidateLineWhere(orgId), { entry: { bookingDate: { lt: nextYear } } }] }, ...listArgs });
  const creditLines = await tx.journalLine.findMany({
    where: {
      orgId,
      side: "C",
      euerKey: "NEUTRAL_ANLAGE",
      ledgerAccount: { kind: "ASSET" },
      categoryKey: { not: null },
      settlesEntryId: null,
      entry: { bookingDate: { gte: berlinMidnight(year, 1, 1), lt: nextYear }, reversesEntryId: null, reversedBy: { is: null } },
    },
    ...listArgs,
  });
  const changes = await costChangesByLine(tx, orgId, lines.map((l) => l.id));
  const view = (l: (typeof lines)[number]): DepreciationCandidate => ({ lineId: l.id, journalEntryId: l.entryId, bookingDate: berlinDateKey(l.entry.bookingDate), accountNumber: l.accountNumber, amountCents: l.amountCents - reducedCents(changes.get(l.id) ?? []), text: l.entry.text });
  const candidates = lines.map(view);

  return {
    preview: {
      year,
      bookingDate: berlinDateKey(runDay(year)),
      items,
      count: booking.length,
      totalCents: booking.reduce((s, i) => s + i.amountCents, 0),
      candidates,
      credits: creditLines.map(view),
      blockers: await blockersWithinTx(tx, orgId, year, now, items),
      previewHash: previewHashOf(year, items, candidates),
    },
    plans,
  };
}

/** Vorschau des AfA-Laufs eines Jahres (Lese-Transaktion ohne Sperre). */
export async function previewDepreciation(orgId: string, year: number, options: WriteOptions = {}): Promise<DepreciationPreview> {
  const y = checkedYear(year);
  const now = resolveNow(options);
  return readTransaction(
    async (tx) => {
      await assertAccountingEnabledWithinTx(tx, orgId);
      return (await previewWithinTx(tx, orgId, y, now)).preview;
    },
    TX_OPTIONS,
  );
}

/** Protokollierter Lauf (ChangeLog `DEPRECIATION_RUN`), gelesen für die Wiederholung. */
const runDiffSchema = z.object({
  year: z.number().int(),
  count: z.number().int(),
  totalCents: z.number().int(),
  previewHash: z.string(),
  eventIds: z.array(z.string()),
  requestSha256: z.string(),
});
type RunDiff = z.infer<typeof runDiffSchema>;

function runDiffOf(diffJson: string): RunDiff | null {
  try {
    const r = runDiffSchema.safeParse(JSON.parse(diffJson));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

async function runEventsWithinTx(tx: Tx, orgId: string, eventIds: readonly string[]): Promise<DepreciationRunEvent[]> {
  if (eventIds.length === 0) return [];
  const rows = await tx.assetEvent.findMany({
    where: { orgId, id: { in: [...eventIds] } },
    select: { id: true, assetId: true, amountCents: true, journalEntryId: true, asset: { select: { number: true } } },
  });
  const out: DepreciationRunEvent[] = [];
  for (const r of rows) {
    if (r.journalEntryId === null) throw new AccountingError("ASSET_STATE");
    out.push({ eventId: r.id, assetId: r.assetId, number: r.asset.number, amountCents: r.amountCents, journalEntryId: r.journalEntryId });
  }
  if (out.length !== eventIds.length) throw new AccountingError("ASSET_STATE");
  return out.sort((a, b) => a.number - b.number);
}

/** P2002 auf dem Ereignisschlüssel (orgId, eventKey)? */
function isEventKeyConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  const target = e.meta?.target;
  const text = Array.isArray(target) ? target.join(",") : typeof target === "string" ? target : "";
  return text.includes("eventKey");
}

/** Bucht die AfA eines Jahres für alle Güter der Vorschau (nur mit dem Hash der angezeigten Vorschau). */
export async function runDepreciation(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<DepreciationRunResult> {
  const input = parseOrValidation(() => depreciationRunSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const runId = idFor(orgId, "run", input.idempotencyKey);
  const requestSha256 = sha256(canonicalize({ year: input.year, previewHash: input.previewHash }));
  const day = runDay(input.year);

  try {
    return await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        await lockOrganization(tx, orgId);
        await assertAccountingEnabledWithinTx(tx, orgId);

        const earlier = await tx.changeLog.findFirst({ where: { orgId, entity: DEPRECIATION_RUN_ENTITY, entityId: runId }, select: { diffJson: true } });
        if (earlier) {
          const diff = runDiffOf(earlier.diffJson);
          if (diff === null || diff.requestSha256 !== requestSha256) throw new AccountingError("IDEMPOTENCY_CONFLICT");
          return { runId, year: diff.year, count: diff.count, totalCents: diff.totalCents, events: await runEventsWithinTx(tx, orgId, diff.eventIds), replayed: true };
        }

        // Sperrreihenfolge D14: Org -> alle Anlagegüter der Firma (nach Id sortiert).
        const all = await tx.fixedAsset.findMany({ where: { orgId }, select: { id: true } });
        await lockRows(tx, orgId, all.map((a) => ({ table: "FixedAsset" as const, id: a.id })));

        const { preview, plans } = await previewWithinTx(tx, orgId, input.year, now);
        if (preview.previewHash !== input.previewHash) throw new AccountingError("PREVIEW_CHANGED");
        assertNotAfterTomorrow(`${input.year}-12-31`, now);
        await assertBookableWithinTx(tx, orgId, day, "POST", { now });
        const chart = await chartWithinTx(tx, orgId);
        const accounts = await loadAssetLedgerWithinTx(tx, orgId);

        const events: DepreciationRunEvent[] = [];
        for (const { item, asset } of plans) {
          if (item.reason !== null || item.generation === null) continue;
          const eventId = idFor(orgId, `run-event:${asset.id}`, input.idempotencyKey);
          const draft = planDepreciation({
            asset: { number: asset.number, method: item.method, group: item.group, accountNumber: asset.ledgerAccount.number },
            eventId,
            year: input.year,
            amountCents: item.amountCents,
            day,
            chart,
            accounts,
          });
          const entry = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
          await tx.assetEvent.create({
            data: {
              id: eventId,
              orgId,
              assetId: asset.id,
              kind: "DEPRECIATION",
              year: input.year,
              eventDate: day,
              amountCents: item.amountCents,
              months: monthsInYear(asset, input.year),
              journalEntryId: entry.id,
              eventKey: depreciationEventKey(asset.id, input.year, item.generation),
              createdBy: who,
            },
            select: { id: true },
          });
          events.push({ eventId, assetId: asset.id, number: asset.number, amountCents: item.amountCents, journalEntryId: entry.id });
        }
        const totalCents = events.reduce((s, e) => s + e.amountCents, 0);
        const diff: RunDiff = { year: input.year, count: events.length, totalCents, previewHash: input.previewHash, eventIds: events.map((e) => e.eventId), requestSha256 };
        await appendChangeLog(tx, { orgId, entity: DEPRECIATION_RUN_ENTITY, entityId: runId, action: "RUN", actor: who, at: now, diff: { ...diff } });
        return { runId, year: input.year, count: events.length, totalCents, events, replayed: false };
      }, TX_OPTIONS),
    );
  } catch (e) {
    if (isEventKeyConflict(e)) throw new AccountingError("DEPRECIATION_EXISTS");
    throw e;
  }
}

/** Storno der AfA eines Anlageguts und Jahres (Generalumkehr + Ereignis REVERSAL); danach ist das Jahr erneut buchbar. */
export async function reverseDepreciation(orgId: string, eventId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<DepreciationReverseResult> {
  const idCheck = eventIdSchema.safeParse(eventId);
  if (!idCheck.success) throw new NotFoundError(DEPRECIATION_NOT_FOUND);
  const targetId = idCheck.data;
  const input = parseOrValidation(() => depreciationReverseSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const reversalId = idFor(orgId, "reverse", input.idempotencyKey);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      const target = await tx.assetEvent.findFirst({ where: { id: targetId, orgId }, select: { id: true, assetId: true } });
      if (!target) throw new NotFoundError(DEPRECIATION_NOT_FOUND);
      await lockRow(tx, "FixedAsset", target.assetId, orgId);

      const earlier = await tx.assetEvent.findFirst({ where: { id: reversalId, orgId }, select: EVENT_SELECT });
      if (earlier) {
        if (earlier.kind !== "REVERSAL" || earlier.reversesEventId !== targetId || earlier.reason !== input.reason || earlier.journalEntryId === null) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        const rev = await tx.journalEntry.findFirstOrThrow({ where: { id: earlier.journalEntryId, orgId }, select: { bookingDate: true, reversesEntry: { select: { bookingDate: true } } } });
        const { asset, events } = await loadAssetWithinTx(tx, orgId, target.assetId);
        return {
          eventId: targetId,
          reversalEventId: earlier.id,
          reversalEntryId: earlier.journalEntryId,
          date: berlinDateKey(rev.bookingDate),
          shifted: rev.reversesEntry !== null && rev.reversesEntry.bookingDate.getTime() !== rev.bookingDate.getTime(),
          asset: detailOf(asset, events, now),
          replayed: true,
        };
      }

      const { asset, events } = await loadAssetWithinTx(tx, orgId, target.assetId);
      const event = events.find((e) => e.id === targetId);
      if (!event) throw new NotFoundError(DEPRECIATION_NOT_FOUND);
      if (event.kind !== "DEPRECIATION" || event.journalEntryId === null || event.year === null) throw new AccountingError("ASSET_STATE");
      if (event.year !== input.year) throw new AccountingError("VALIDATION");
      const active = activeEvents(events);
      if (!active.some((e) => e.id === event.id)) throw new AccountingError("ASSET_STATE");
      // Abgang und Storno stehen auf dem gebuchten Restbuchwert; Sammelposten: der Abgang mindert den Pool nicht.
      if (active.some((e) => e.kind === "CANCEL")) throw new AccountingError("ASSET_STATE");
      if (asset.method !== "POOL" && active.some((e) => e.kind === "DISPOSAL")) throw new AccountingError("ASSET_STATE");
      // P9: nur bei offenem Dezember des AfA-Jahres (sonst wanderte die Gegenbuchung in einen Folgemonat und der Neulauf
      // des Jahres scheiterte an der geschlossenen Periode).
      const december = await tx.accountingPeriod.findUnique({ where: { orgId_year_month: { orgId, year: event.year, month: 12 } }, select: { status: true } });
      if (december?.status === "CLOSED") throw new AccountingError("PERIOD_CLOSED", [DECEMBER_REOPEN_HINT]);

      const rev = await reverseJournalEntryWithinTx(tx, orgId, event.journalEntryId, { actor: who, now, reason: input.reason });
      await tx.assetEvent.create({
        data: {
          id: reversalId,
          orgId,
          assetId: asset.id,
          kind: "REVERSAL",
          year: event.year,
          eventDate: rev.bookingDate,
          amountCents: event.amountCents,
          journalEntryId: rev.id,
          reversesEventId: event.id,
          eventKey: depreciationReversalEventKey(event.id),
          reason: input.reason,
          createdBy: who,
        },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: FIXED_ASSET_ENTITY,
        entityId: asset.id,
        action: "DEPRECIATION_REVERSE",
        actor: who,
        at: now,
        diff: { number: asset.number, year: event.year, eventId: event.id, reversalEventId: reversalId, reversalEntryId: rev.id, amountCents: event.amountCents, date: berlinDateKey(rev.bookingDate), shifted: rev.shifted, reason: input.reason },
      });
      const after = await loadAssetWithinTx(tx, orgId, asset.id);
      return { eventId: event.id, reversalEventId: reversalId, reversalEntryId: rev.id, date: berlinDateKey(rev.bookingDate), shifted: rev.shifted, asset: detailOf(after.asset, after.events, now), replayed: false };
    }, TX_OPTIONS),
  );
}
