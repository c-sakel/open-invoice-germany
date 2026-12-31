/**
 * Anlagen lesen (Liste, Einzelansicht mit Plan, Ereignissen und Buchwert, Kandidaten aus Buchungszeilen) und gemeinsame
 * Bausteine der Anlagen-Dienste (Ids aus Idempotenz-Schlüsseln, Laden unter Org-Filter, Status, Buchwert).
 *
 * Alle Pfade verlangen eingerichtete und eingeschaltete Buchhaltung (`NOT_SET_UP`, `NOT_ENABLED`). Fremde oder unbekannte
 * Ids -> NotFoundError (404), nie ein Hinweis auf Daten anderer Firmen. Lesen in einer Lese-Transaktion ohne Sperre.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { ASSET_GROUPS, ASSET_METHODS, ASSET_SOURCES, DISPOSAL_KINDS, type AssetGroup, type AssetMethod, type AssetSource, type DisposalKind } from "@/schemas/accounting-report";
import { LEDGER_KINDS } from "@/schemas/accounting";
import { AccountingError } from "../errors";
import { assetBasis, assetHint, plannedYears, type AssetHint, type AssetLedgerAccount, type AssetPlanFacts } from "../posting/asset";
import { costChangesByLine, reducedCents, withCostChanges, type CostChange } from "./cost-changes";
import { bookValueAt, type AssetEventFact } from "./schedule";

type Tx = Prisma.TransactionClient;

export const FIXED_ASSET_ENTITY = "FIXED_ASSET";
export const ASSET_NOT_FOUND = "Anlagegut nicht gefunden.";
export const ASSET_LINE_NOT_FOUND = "Buchungszeile nicht gefunden.";

export type AssetStatus = "ACTIVE" | "DISPOSED" | "CANCELLED";
export type AssetOperation = "create" | "update" | "dispose" | "dispose-depreciation" | "cancel";

/** Buchhaltung eingerichtet und eingeschaltet (`NOT_SET_UP`, `NOT_ENABLED`). */
export async function assertAccountingEnabledWithinTx(tx: Tx, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

/** Deterministische Id je Firma, Vorgang und Idempotenz-Schlüssel: SHA-256 über `fixed-asset:<vorgang>:<orgId>:<key>`, UUID-Format. */
export function assetIdFor(orgId: string, operation: AssetOperation, idempotencyKey: string): string {
  const h = createHash("sha256").update(`fixed-asset:${operation}:${orgId}:${idempotencyKey}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Id aus Pfad/Anfrage: Länge geprüft, sonst 404. */
export function checkedAssetId(id: string): string {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new NotFoundError(ASSET_NOT_FOUND);
  return id;
}

export const ASSET_SELECT = {
  id: true,
  number: true,
  name: true,
  inventoryNo: true,
  note: true,
  group: true,
  method: true,
  source: true,
  acquisitionDate: true,
  costCents: true,
  usefulLifeMonths: true,
  ledgerAccountId: true,
  ledgerAccount: { select: { number: true, name: true } },
  acquisitionLineId: true,
  openingBookValueCents: true,
  openingRemainingMonths: true,
  openingEntryId: true,
  openingEntry: { select: { bookingDate: true } },
  poolYear: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.FixedAssetSelect;

export const EVENT_SELECT = {
  id: true,
  assetId: true,
  kind: true,
  year: true,
  eventDate: true,
  amountCents: true,
  months: true,
  disposalKind: true,
  journalEntryId: true,
  reversesEventId: true,
  eventKey: true,
  reason: true,
  createdAt: true,
} as const satisfies Prisma.AssetEventSelect;

/** Anlagegut mit den Änderungen seiner Anschaffungskosten aus dem Journal (`withCostChanges`); `costCents` = Betrag bei Anlage. */
export type AssetRow = Prisma.FixedAssetGetPayload<{ select: typeof ASSET_SELECT }> & { costChanges: readonly CostChange[] };
export type EventRow = Prisma.AssetEventGetPayload<{ select: typeof EVENT_SELECT }>;

function oneOf<T extends string>(values: readonly T[], value: string): T {
  const v = values.find((x) => x === value);
  if (v === undefined) throw new AccountingError("ASSET_STATE");
  return v;
}

export const asGroup = (v: string): AssetGroup => oneOf(ASSET_GROUPS, v);
export const asMethod = (v: string): AssetMethod => oneOf(ASSET_METHODS, v);
export const asSource = (v: string): AssetSource => oneOf(ASSET_SOURCES, v);
const asDisposalKind = (v: string | null): DisposalKind | null => (v === null ? null : oneOf(DISPOSAL_KINDS, v));

export function eventFact(e: EventRow): AssetEventFact {
  return { id: e.id, kind: oneOf(["DEPRECIATION", "DISPOSAL", "CANCEL", "REVERSAL"] as const, e.kind), eventDate: e.eventDate, year: e.year, amountCents: e.amountCents, reversesEventId: e.reversesEventId };
}

/** Ereignisse ohne Gegenbuchungen und ohne gegengebuchte AfA. */
export function activeEvents<T extends { id: string; kind: string; reversesEventId: string | null }>(events: readonly T[]): T[] {
  const reversed = new Set(events.filter((e) => e.kind === "REVERSAL" && e.reversesEventId !== null).map((e) => e.reversesEventId));
  return events.filter((e) => e.kind !== "REVERSAL" && !reversed.has(e.id));
}

export function statusOf(events: readonly EventRow[]): AssetStatus {
  const active = activeEvents(events);
  if (active.some((e) => e.kind === "CANCEL")) return "CANCELLED";
  if (active.some((e) => e.kind === "DISPOSAL")) return "DISPOSED";
  return "ACTIVE";
}

/** Eingaben des Abschreibungsplans; mit Ereignissen verteilt der Plan Abweichungen der gebuchten AfA (nur nach Kostenänderung). */
export function planFacts(a: AssetRow, events: readonly EventRow[] = []): AssetPlanFacts {
  const active = activeEvents(events);
  const bookedByYear = new Map<number, number>();
  for (const e of active) if (e.kind === "DEPRECIATION" && e.year !== null) bookedByYear.set(e.year, (bookedByYear.get(e.year) ?? 0) + e.amountCents);
  const disposal = active.find((e) => e.kind === "DISPOSAL");
  return {
    method: asMethod(a.method),
    source: asSource(a.source),
    costCents: a.costCents,
    acquisitionDate: a.acquisitionDate,
    usefulLifeMonths: a.usefulLifeMonths,
    openingBookValueCents: a.openingBookValueCents,
    openingRemainingMonths: a.openingRemainingMonths,
    openingDate: a.openingEntry?.bookingDate ?? null,
    poolYear: a.poolYear,
    costChanges: a.costChanges,
    bookedByYear,
    disposal: disposal === undefined || disposal.year === null ? null : { year: disposal.year, amountCents: disposal.amountCents },
  };
}

/**
 * Buchwert zum Stichtag aus den gebuchten Ereignissen. Sammelposten: der Abgang mindert den Pool nicht (§ 6 Abs. 2a S. 3
 * EStG), der Buchwert sinkt nur um die gebuchte Auflösung; Storno -> 0.
 */
export function assetBookValueAt(a: AssetRow, events: readonly EventRow[], date: Date): number {
  const facts = events.map(eventFact);
  if (a.method !== "POOL") {
    if (a.source === "OPENING" && a.openingEntry === null) return 0; // Datenfehler: ohne Eröffnung kein Buchwert
    const { basisCents, startDate } = assetBasis(planFacts(a));
    return bookValueAt({ basisCents: basisCents - reducedCents(a.costChanges, date), acquisitionDate: startDate }, facts, date);
  }
  if (date.getTime() < a.acquisitionDate.getTime()) return 0;
  const active = activeEvents(facts);
  if (active.some((e) => e.kind === "CANCEL" && e.eventDate.getTime() <= date.getTime())) return 0;
  const afa = active.filter((e) => e.kind === "DEPRECIATION" && e.eventDate.getTime() <= date.getTime()).reduce((s, e) => s + e.amountCents, 0);
  return Math.max(0, a.costCents - reducedCents(a.costChanges, date) - afa);
}

/** Anlagegut der Firma (sonst 404) mit allen Ereignissen. */
export async function loadAssetWithinTx(tx: Tx, orgId: string, id: string): Promise<{ asset: AssetRow; events: EventRow[] }> {
  const row = await tx.fixedAsset.findFirst({ where: { id, orgId }, select: ASSET_SELECT });
  if (!row) throw new NotFoundError(ASSET_NOT_FOUND);
  const [asset] = await withCostChanges(tx, orgId, [row]);
  const events = await tx.assetEvent.findMany({ where: { orgId, assetId: id }, orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: EVENT_SELECT });
  return { asset, events };
}

/** Kontenplan der Firma in der Form der Buchungsregeln. */
export async function loadAssetLedgerWithinTx(tx: Tx, orgId: string): Promise<AssetLedgerAccount[]> {
  const rows = await tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, kind: true, systemKey: true, euerKey: true, archived: true } });
  const out: AssetLedgerAccount[] = [];
  for (const r of rows) {
    const kind = LEDGER_KINDS.find((k) => k === r.kind);
    if (kind) out.push({ number: r.number, kind, systemKey: r.systemKey, euerKey: r.euerKey, archived: r.archived });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ansichten
// ---------------------------------------------------------------------------------------------------------------------

export interface AssetEventView {
  id: string;
  kind: "DEPRECIATION" | "DISPOSAL" | "CANCEL" | "REVERSAL";
  year: number | null;
  /** Berliner Tag (ISO). */
  date: string;
  amountCents: number;
  months: number | null;
  disposalKind: DisposalKind | null;
  journalEntryId: string | null;
  reversesEventId: string | null;
  /** true: AfA durch eine Gegenbuchung aufgehoben. */
  reversed: boolean;
  reason: string | null;
}

export interface AssetListItem {
  id: string;
  number: number;
  name: string;
  inventoryNo: string | null;
  group: AssetGroup;
  method: AssetMethod;
  source: AssetSource;
  /** Berliner Tag (ISO). */
  acquisitionDate: string;
  /** Anschaffungskosten nach Skonto (Altbestand: die echten; AfA-Basis ist dort der Restbuchwert zum Übernahmetag). */
  costCents: number;
  accountNumber: number;
  status: AssetStatus;
  /** Buchwert zum Stichtag (`now`). */
  bookValueCents: number;
}

export interface AssetPlanYear {
  year: number;
  plannedCents: number;
  /** Gebuchte (nicht gegengebuchte) AfA des Jahres. */
  bookedCents: number;
}

export interface AssetDetail extends AssetListItem {
  note: string | null;
  accountName: string;
  usefulLifeMonths: number | null;
  acquisitionLineId: string | null;
  openingBookValueCents: number | null;
  openingRemainingMonths: number | null;
  openingEntryId: string | null;
  /** Altbestand: Übernahmetag (Berliner Tag, ISO). */
  openingDate: string | null;
  poolYear: number | null;
  plan: AssetPlanYear[];
  events: AssetEventView[];
  disposal: { date: string; kind: DisposalKind | null; bookValueCents: number } | null;
}

function eventView(e: EventRow, reversedIds: ReadonlySet<string>): AssetEventView {
  return {
    id: e.id,
    kind: eventFact(e).kind,
    year: e.year,
    date: berlinDateKey(e.eventDate),
    amountCents: e.amountCents,
    months: e.months,
    disposalKind: asDisposalKind(e.disposalKind),
    journalEntryId: e.journalEntryId,
    reversesEventId: e.reversesEventId,
    reversed: reversedIds.has(e.id),
    reason: e.reason,
  };
}

export function listItem(a: AssetRow, events: readonly EventRow[], now: Date): AssetListItem {
  return {
    id: a.id,
    number: a.number,
    name: a.name,
    inventoryNo: a.inventoryNo,
    group: asGroup(a.group),
    method: asMethod(a.method),
    source: asSource(a.source),
    acquisitionDate: berlinDateKey(a.acquisitionDate),
    costCents: a.costCents - reducedCents(a.costChanges),
    accountNumber: a.ledgerAccount.number,
    status: statusOf(events),
    bookValueCents: assetBookValueAt(a, events, now),
  };
}

export function detailOf(a: AssetRow, events: readonly EventRow[], now: Date): AssetDetail {
  const active = activeEvents(events);
  const reversedIds = new Set(events.filter((e) => e.kind === "REVERSAL" && e.reversesEventId !== null).map((e) => e.reversesEventId ?? ""));
  const booked = new Map<number, number>();
  for (const e of active) {
    if (e.kind !== "DEPRECIATION" || e.year === null) continue;
    booked.set(e.year, (booked.get(e.year) ?? 0) + e.amountCents);
  }
  const plan = new Map<number, AssetPlanYear>();
  const planned = a.source === "OPENING" && a.openingEntry === null ? [] : plannedYears(planFacts(a, events));
  for (const y of planned) plan.set(y.year, { year: y.year, plannedCents: y.amountCents, bookedCents: 0 });
  for (const [year, cents] of booked) plan.set(year, { year, plannedCents: plan.get(year)?.plannedCents ?? 0, bookedCents: cents });
  const disposal = active.find((e) => e.kind === "DISPOSAL");
  return {
    ...listItem(a, events, now),
    note: a.note,
    accountName: a.ledgerAccount.name,
    usefulLifeMonths: a.usefulLifeMonths,
    acquisitionLineId: a.acquisitionLineId,
    openingBookValueCents: a.openingBookValueCents,
    openingRemainingMonths: a.openingRemainingMonths,
    openingEntryId: a.openingEntryId,
    openingDate: a.openingEntry === null ? null : berlinDateKey(a.openingEntry.bookingDate),
    poolYear: a.poolYear,
    plan: [...plan.values()].sort((x, y) => x.year - y.year),
    events: events.map((e) => eventView(e, reversedIds)),
    disposal: disposal ? { date: berlinDateKey(disposal.eventDate), kind: asDisposalKind(disposal.disposalKind), bookValueCents: disposal.amountCents } : null,
  };
}

interface ReadOptions {
  now?: Date;
}

function readNow(options: ReadOptions): Date {
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  return now;
}

/** Alle Anlagegüter der Firma nach Nummer, mit Status und Buchwert zum Stichtag. */
export async function listAssets(orgId: string, options: ReadOptions = {}): Promise<AssetListItem[]> {
  const now = readNow(options);
  return dbInternal.$transaction(async (tx) => {
    await assertAccountingEnabledWithinTx(tx, orgId);
    const assets = await withCostChanges(tx, orgId, await tx.fixedAsset.findMany({ where: { orgId }, orderBy: { number: "asc" }, select: ASSET_SELECT }));
    const events = await tx.assetEvent.findMany({ where: { orgId }, orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: EVENT_SELECT });
    const byAsset = new Map<string, EventRow[]>();
    for (const e of events) byAsset.set(e.assetId, [...(byAsset.get(e.assetId) ?? []), e]);
    return assets.map((a) => listItem(a, byAsset.get(a.id) ?? [], now));
  });
}

/** Ein Anlagegut der Firma mit Plan, Ereignissen und Buchwert; fremde/unbekannte Id -> 404. */
export async function getAsset(orgId: string, id: string, options: ReadOptions = {}): Promise<AssetDetail> {
  const assetId = checkedAssetId(id);
  const now = readNow(options);
  return dbInternal.$transaction(async (tx) => {
    await assertAccountingEnabledWithinTx(tx, orgId);
    const { asset, events } = await loadAssetWithinTx(tx, orgId, assetId);
    return detailOf(asset, events, now);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Kandidaten (D8): Soll-Zeilen auf Anlagekonten ohne Anlagegut
// ---------------------------------------------------------------------------------------------------------------------

export interface AssetCandidate {
  lineId: string;
  journalEntryId: string;
  fiscalYear: number;
  seq: number;
  origin: string;
  /** Berliner Tage (ISO). */
  documentDate: string;
  bookingDate: string;
  accountNumber: number;
  /** Zeilenbetrag nach schon gebuchtem Skonto. */
  amountCents: number;
  categoryKey: string | null;
  text: string;
}

/**
 * Bedingungen einer Kandidatenzeile (D8): Soll, Konto der Art ASSET mit EÜR-Schlüssel `NEUTRAL_ANLAGE` (Snapshot der Zeile),
 * Buchung aktiv (weder Storno noch storniert), nicht Herkunft IMPORT (Saldenvortrag bzw. Eröffnung eines Altbestands ist keine
 * Anschaffung), noch kein Anlagegut.
 */
export function candidateLineWhere(orgId: string): Prisma.JournalLineWhereInput {
  return {
    orgId,
    side: "D",
    euerKey: "NEUTRAL_ANLAGE",
    ledgerAccount: { kind: "ASSET" },
    fixedAsset: { is: null },
    entry: { origin: { not: "IMPORT" }, reversesEntryId: null, reversedBy: { is: null }, assetOpening: { is: null } },
  };
}

const CANDIDATE_LIMIT = 1000;

/** Buchungszeilen, aus denen ein Anlagegut angelegt werden kann (neueste zuerst, höchstens 1.000). */
export async function listAssetCandidates(orgId: string): Promise<AssetCandidate[]> {
  return dbInternal.$transaction(async (tx) => {
    await assertAccountingEnabledWithinTx(tx, orgId);
    const rows = await tx.journalLine.findMany({
      where: candidateLineWhere(orgId),
      orderBy: [{ entry: { bookingDate: "desc" } }, { entryId: "asc" }, { lineNo: "asc" }],
      take: CANDIDATE_LIMIT,
      select: {
        id: true,
        entryId: true,
        accountNumber: true,
        amountCents: true,
        categoryKey: true,
        entry: { select: { fiscalYear: true, seq: true, origin: true, documentDate: true, bookingDate: true, text: true } },
      },
    });
    const changes = await costChangesByLine(tx, orgId, rows.map((r) => r.id));
    return rows.map((r) => ({
      lineId: r.id,
      journalEntryId: r.entryId,
      fiscalYear: r.entry.fiscalYear,
      seq: r.entry.seq,
      origin: r.entry.origin,
      documentDate: berlinDateKey(r.entry.documentDate),
      bookingDate: berlinDateKey(r.entry.bookingDate),
      accountNumber: r.accountNumber,
      amountCents: r.amountCents - reducedCents(changes.get(r.id) ?? []),
      categoryKey: r.categoryKey,
      text: r.entry.text,
    }));
  });
}

/** Hinweis „Anlagegut anlegen“ für eine soeben geschriebene Geldbuchung (Bank/Kasse): ihre Kandidatenzeilen, sonst null. */
export async function assetHintForEntryWithinTx(tx: Tx, orgId: string, journalEntryId: string | null): Promise<AssetHint | null> {
  if (journalEntryId === null) return null;
  const rows = await tx.journalLine.findMany({ where: { ...candidateLineWhere(orgId), entryId: journalEntryId }, orderBy: { lineNo: "asc" }, select: { id: true } });
  return assetHint(rows.map((r) => r.id));
}
