/**
 * Serialisierer der Auswertungs-Schnittstellen (EÜR, USt-VA, Sondervorauszahlung, ZM, Kurzauswertung, Meldungen, Abweichung,
 * 10-Tage-Regel, Anlagen, AfA-Lauf, Anlagenspiegel, Wertabgabe). Geld nur als Integer-Cent, Tage als Berliner Kalendertag
 * (JJJJ-MM-TT), Zeitstempel ISO 8601. Jeder Bericht trägt den Vorerfassungshinweis als Feld `disclaimer`. Die Berichte der
 * Dienste sind bereits reine Daten; hier kommen `objectName`, der Hinweis und die Umwandlung der wenigen Datumsfelder dazu.
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { berlinDateKey } from "@/lib/berlin-time";
import { REPORT_DISCLAIMER } from "@/domain/accounting/report/common";
import type { EuerReport } from "@/domain/accounting/report/euer/report";
import type { TenDayCandidate, TenDayDecisionResult } from "@/domain/accounting/report/euer/ten-day";
import type { ReportDeviation, SnapshotView } from "@/domain/accounting/report/snapshot";
import type { AccountSheet } from "@/domain/accounting/report/account-sheet";
import type { BwaReport } from "@/domain/accounting/report/bwa/bwa";
import type { GuvReport } from "@/domain/accounting/report/bwa/guv";
import type { SummaryReport } from "@/domain/accounting/report/summary";
import type { SpecialPrepaymentView } from "@/domain/accounting/report/vat/prepayment";
import type { VatReturnReport } from "@/domain/accounting/report/vat/report";
import type { ZmReport } from "@/domain/accounting/report/zm/report";
import type { AssetCandidate, AssetDetail, AssetListItem } from "@/domain/accounting/asset/read";
import type { AssetRegister } from "@/domain/accounting/asset/register";
import type { DepreciationPreview, DepreciationReverseResult, DepreciationRunResult } from "@/domain/accounting/asset/depreciation-run";
import type { CancelResult } from "@/domain/accounting/asset/cancel";
import type { DisposeResult } from "@/domain/accounting/asset/dispose";
import type { FixedAssetUpdateResult, FixedAssetWriteResult } from "@/domain/accounting/asset/create";
import type { ManualEntryResult } from "@/domain/accounting/manual-entry";

/** Rekursive Umwandlung in reine JSON-Werte: Datum -> ISO 8601, undefined entfällt; BigInt gibt es in den Berichten nicht. */
function wire(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(wire);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, wire(v)]),
    );
  }
  if (typeof value === "bigint") throw new Error("Auswertung: BigInt in der Antwort");
  return value;
}

function plain<T extends object>(value: T): Record<string, unknown> {
  return wire(value) as Record<string, unknown>;
}

/** Berliner Tag eines Datums. */
const day = (d: Date): string => berlinDateKey(d);

const base = <N extends string>(objectName: N) => ({ objectName, disclaimer: REPORT_DISCLAIMER });

export function serializeEuerReport(r: EuerReport) {
  return { ...base("EuerReport"), ...plain(r) };
}

export function serializeVatReturn(r: VatReturnReport) {
  return { ...base("VatReturn"), ...plain(r) };
}

export function serializeSpecialPrepayment(r: SpecialPrepaymentView) {
  return { ...base("SpecialPrepayment"), ...plain(r) };
}

/** ZM: Zeitraum als Berliner Kalendertage (`to` einschließlich), Fälligkeiten als Tag. */
export function serializeZmReport(r: ZmReport) {
  const { from, to, due, warnings, ...rest } = r;
  return {
    ...base("ZmReport"),
    ...plain(rest),
    from: day(from),
    to: day(new Date(to.getTime() - 1)),
    due: day(due),
    warnings: warnings.map((w) => ({ ...plain(w), due: w.due === null ? null : day(w.due) })),
  };
}

export function serializeSummary(r: SummaryReport) {
  return { ...base("ReportSummary"), ...plain(r) };
}

/** Hinweise ohne die Adressen der Oberfläche. */
const noteTexts = (notes: readonly { key: string; text: string }[]) => notes.map(({ key, text }) => ({ key, text }));

/** Ohne die Alltagssätze der Oberfläche (sie duzen und wiederholen nur die Zahlen). */
export function serializeBwa(r: BwaReport) {
  const rest: Partial<BwaReport> = { ...r };
  delete rest.sentences;
  return { ...base("Bwa"), ...plain(rest), notes: noteTexts(r.notes) };
}

export function serializeGuv(r: GuvReport) {
  const { notes, ...rest } = r;
  return { ...base("Guv"), ...plain(rest), notes: noteTexts(notes) };
}

/** Beleg je Zeile nur als Bezeichnung; die Adresse gilt der Oberfläche. */
export function serializeAccountSheet(r: AccountSheet) {
  const { rows, ...rest } = r;
  return { ...base("AccountSheet"), ...plain(rest), rows: rows.map(({ document, ...row }) => ({ ...plain(row), document: document?.label ?? null })) };
}

export function serializeSnapshot(s: SnapshotView) {
  return { objectName: "TaxReportSnapshot" as const, ...plain(s) };
}

export function serializeDeviation(d: ReportDeviation) {
  return { ...base("ReportDeviation"), ...plain(d) };
}

export function serializeTenDayCandidate(c: TenDayCandidate) {
  return { objectName: "TenDayCandidate" as const, ...plain(c) };
}

export function serializeTenDayDecision(r: TenDayDecisionResult) {
  return { objectName: "TenDayDecision" as const, ...plain(r) };
}

// ── Anlagen ──

export function serializeAssetListItem(a: AssetListItem) {
  return { objectName: "FixedAsset" as const, ...plain(a) };
}

export function serializeAssetDetail(a: AssetDetail) {
  return { objectName: "FixedAssetDetail" as const, ...plain(a) };
}

export function serializeAssetWrite(r: FixedAssetWriteResult | FixedAssetUpdateResult) {
  return { objectName: "FixedAssetResult" as const, ...("changed" in r ? { changed: r.changed } : {}), replayed: r.replayed, asset: serializeAssetDetail(r.asset) };
}

export function serializeDispose(r: DisposeResult) {
  const { asset, ...rest } = r;
  return { objectName: "FixedAssetDisposal" as const, ...plain(rest), asset: serializeAssetDetail(asset) };
}

export function serializeCancel(r: CancelResult) {
  const { asset, ...rest } = r;
  return { objectName: "FixedAssetCancellation" as const, ...plain(rest), asset: serializeAssetDetail(asset) };
}

export function serializeAssetCandidate(c: AssetCandidate) {
  return { objectName: "AssetCandidate" as const, ...plain(c) };
}

export function serializeDepreciationPreview(p: DepreciationPreview) {
  return { objectName: "DepreciationPreview" as const, ...plain(p) };
}

export function serializeDepreciationRun(r: DepreciationRunResult) {
  return { objectName: "DepreciationRun" as const, ...plain(r) };
}

export function serializeDepreciationReverse(r: DepreciationReverseResult) {
  const { asset, ...rest } = r;
  return { objectName: "DepreciationReversal" as const, ...plain(rest), asset: serializeAssetDetail(asset) };
}

export function serializeAssetRegister(r: AssetRegister) {
  return { ...base("AssetRegister"), ...plain(r) };
}

export function serializeWithdrawal(r: ManualEntryResult) {
  return {
    objectName: "Withdrawal" as const,
    id: r.id,
    fiscalYear: r.fiscalYear,
    seq: r.seq,
    number: `${r.seq}/${r.fiscalYear}`,
    originKey: r.originKey,
    totalCents: r.totalCents,
    bookingDate: day(r.bookingDate),
    replayed: r.replayed,
  };
}

// ── Antwort-Schemas (OpenAPI): feste Kopffelder, Einzelheiten je Bericht lose ──

const loose = <N extends string, S extends z.ZodRawShape>(name: N, shape: S, withDisclaimer = true) =>
  z.looseObject({ objectName: z.literal(name), ...(withDisclaimer ? { disclaimer: z.string().describe("Vorerfassungshinweis: verbindlich ist die Buchführung der Kanzlei.") } : {}), ...shape });

const cents = z.number().int();

export const euerReportSchema = loose("EuerReport", {
  year: z.number().int(),
  formYear: z.number().int(),
  formAvailable: z.boolean(),
  header: z.looseObject({ partial: z.boolean(), complete: z.boolean(), taxation: z.string().describe("SOLL | IST.") }),
  lines: z.array(z.looseObject({ lineKey: z.string(), kind: z.string(), amountCents: cents, formCents: cents.nullable() })),
  totals: z.looseObject({ incomeCents: cents, expensesCents: cents, surplusCents: cents.nullable() }),
  clarifications: z.array(z.looseObject({ code: z.string(), text: z.string(), amountCents: cents, count: z.number().int() })),
  notices: z.array(z.looseObject({})),
  complete: z.boolean(),
  values: z.record(z.string(), cents),
  valuesSha256: z.string(),
});

export const vatReturnSchema = loose("VatReturn", {
  year: z.number().int(),
  period: z.string(),
  formYear: z.number().int(),
  vatPeriod: z.string().describe("MONTH | QUARTER."),
  partial: z.boolean(),
  from: z.string(),
  to: z.string(),
  due: z.string(),
  kz: z.array(z.looseObject({})),
  lines: z.array(z.looseObject({})),
  kz39Cents: cents.nullable(),
  kz83Cents: cents.nullable(),
  clarifications: z.array(z.looseObject({})),
  complete: z.boolean(),
  values: z.record(z.string(), cents),
  valuesSha256: z.string(),
});

export const specialPrepaymentSchema = loose("SpecialPrepayment", {
  year: z.number().int(),
  vatPeriod: z.string(),
  permanentExtension: z.boolean(),
  required: z.boolean(),
  storedCents: cents.nullable(),
  due: z.string().nullable(),
  values: z.record(z.string(), cents),
  valuesSha256: z.string(),
});

export const zmReportSchema = loose("ZmReport", {
  year: z.number().int(),
  period: z.string(),
  zmPeriod: z.string().describe("MONTH | QUARTER."),
  from: z.string(),
  to: z.string(),
  due: z.string(),
  complete: z.boolean(),
  rows: z.array(z.looseObject({})),
  clarify: z.array(z.looseObject({})),
  warnings: z.array(z.looseObject({})),
  notices: z.array(z.looseObject({})),
  values: z.record(z.string(), cents),
  valuesSha256: z.string(),
});

export const summarySchema = loose("ReportSummary", { year: z.number().int(), complete: z.boolean(), rows: z.array(z.looseObject({})), totals: z.looseObject({}) });

const reportNotes = z.array(z.object({ key: z.string(), text: z.string() }));

export const bwaSchema = loose("Bwa", {
  year: z.number().int(),
  period: z.string().describe("01 bis 12, Q1 bis Q4 oder YEAR."),
  chart: z.string().describe("SKR03 | SKR04."),
  rows: z.array(z.looseObject({ key: z.string(), label: z.string(), type: z.string().describe("LINE | SUM."), cost: z.boolean().describe("true: Kosten stehen positiv.") })),
  totals: z.object({ revenueCents: cents, resultCents: cents, cumulativeRevenueCents: cents, cumulativeResultCents: cents }),
  notes: reportNotes,
});

export const guvSchema = loose("Guv", {
  year: z.number().int(),
  period: z.string().describe("01 bis 12, Q1 bis Q4 oder YEAR."),
  rows: z.array(z.looseObject({ key: z.string(), mark: z.string(), label: z.string(), cents, previousCents: cents.nullable() })),
  resultCents: cents,
  previousResultCents: cents.nullable(),
  notes: reportNotes,
});

export const accountSheetSchema = loose("AccountSheet", {
  year: z.number().int(),
  period: z.string(),
  account: z.object({ number: z.number().int(), name: z.string(), kind: z.string() }),
  openingCents: cents,
  debitCents: cents,
  creditCents: cents,
  closingCents: cents,
  total: z.number().int(),
  offset: z.number().int(),
  rows: z.array(z.looseObject({ bookingDate: z.string(), entryNumber: z.string(), text: z.string(), debitCents: cents, creditCents: cents, balanceCents: cents, document: z.string().nullable() })),
});

export const snapshotSchema = loose(
  "TaxReportSnapshot",
  {
    id: z.string(),
    kind: z.string().describe("USTVA | ZM | EUER | SVZ."),
    year: z.number().int(),
    periodKey: z.string(),
    formVersion: z.string(),
    values: z.record(z.string(), z.union([z.number(), z.string()])),
    valuesSha256: z.string(),
    sourceSha256: z.string(),
    partial: z.boolean(),
    corrected: z.boolean(),
    supersedesId: z.string().nullable(),
    supersededById: z.string().nullable(),
    createdBy: z.string(),
    createdAt: z.string(),
  },
  false,
);

export const deviationSchema = loose("ReportDeviation", {
  kind: z.string(),
  year: z.number().int(),
  periodKey: z.string(),
  snapshot: snapshotSchema.nullable(),
  current: z.looseObject({ valuesSha256: z.string(), partial: z.boolean(), blocked: z.boolean() }),
  sourceChanged: z.boolean(),
  stateChanged: z.boolean(),
  correctionNeeded: z.boolean(),
  notice: z.looseObject({ code: z.string(), text: z.string() }).nullable(),
  differences: z.array(z.looseObject({})),
});

export const tenDayCandidateSchema = loose(
  "TenDayCandidate",
  { entryId: z.string(), journalNumber: z.string(), bookingDate: z.string(), amountCents: cents, categoryKeys: z.array(z.string()), allowedTargetYear: z.number().int(), window: z.looseObject({ from: z.string(), to: z.string() }), suggestion: z.looseObject({}), decision: z.looseObject({}).nullable() },
  false,
);

export const tenDayDecisionSchemaOut = loose(
  "TenDayDecision",
  { id: z.string(), journalEntryId: z.string(), decision: z.string().describe("CONFIRMED | REVOKED."), targetYear: z.number().int(), dueDate: z.string(), categoryKey: z.string(), refDecisionId: z.string().nullable(), replayed: z.boolean() },
  false,
);

const assetItemShape = {
  id: z.string(),
  number: z.number().int(),
  name: z.string(),
  inventoryNo: z.string().nullable(),
  group: z.string().describe("INTANGIBLE | VEHICLE | OFFICE | OTHER."),
  method: z.string().describe("LINEAR | GWG | POOL."),
  source: z.string().describe("LINE | MANUAL | OPENING."),
  acquisitionDate: z.string(),
  costCents: cents,
  accountNumber: z.number().int(),
  status: z.string().describe("ACTIVE | DISPOSED | CANCELLED."),
  bookValueCents: cents,
};

export const fixedAssetSchema = loose("FixedAsset", assetItemShape, false);
export const fixedAssetDetailSchema = loose("FixedAssetDetail", { ...assetItemShape, note: z.string().nullable(), plan: z.array(z.looseObject({})), events: z.array(z.looseObject({})) }, false);

export const fixedAssetResultSchema = z.object({ objectName: z.literal("FixedAssetResult"), changed: z.boolean().optional(), replayed: z.boolean(), asset: fixedAssetDetailSchema });
export const fixedAssetDisposalSchema = loose(
  "FixedAssetDisposal",
  { depreciationCents: cents, bookValueCents: cents, depreciationEventId: z.string().nullable(), disposalEventId: z.string(), journalEntryIds: z.array(z.string()), replayed: z.boolean(), asset: fixedAssetDetailSchema },
  false,
);
export const fixedAssetCancellationSchema = loose(
  "FixedAssetCancellation",
  { cancelEventId: z.string(), reversalEntryId: z.string().nullable(), releasedLineId: z.string().nullable(), date: z.string(), replayed: z.boolean(), asset: fixedAssetDetailSchema },
  false,
);

export const assetCandidateSchema = loose(
  "AssetCandidate",
  { lineId: z.string(), journalEntryId: z.string(), fiscalYear: z.number().int(), seq: z.number().int(), origin: z.string(), documentDate: z.string(), bookingDate: z.string(), accountNumber: z.number().int(), amountCents: cents, categoryKey: z.string().nullable(), text: z.string() },
  false,
);

export const depreciationPreviewSchema = loose(
  "DepreciationPreview",
  {
    year: z.number().int(),
    bookingDate: z.string(),
    items: z.array(z.looseObject({})),
    count: z.number().int(),
    totalCents: cents,
    candidates: z.array(z.looseObject({})),
    credits: z.array(z.looseObject({})).describe("Gutschriften des Lieferanten auf Anlagekonten im Jahr; mindern die Anschaffungskosten eines Anlageguts nicht von selbst."),
    blockers: z.array(z.string()).describe("Fehlercodes, die den Lauf verhindern (leer = buchbar)."),
    previewHash: z.string().describe("SHA-256 der Vorschau; der Lauf braucht genau diesen Hash."),
  },
  false,
);
export const depreciationRunSchemaOut = loose("DepreciationRun", { runId: z.string(), year: z.number().int(), count: z.number().int(), totalCents: cents, events: z.array(z.looseObject({})), replayed: z.boolean() }, false);
export const depreciationReversalSchema = loose(
  "DepreciationReversal",
  { eventId: z.string(), reversalEventId: z.string(), reversalEntryId: z.string(), date: z.string(), shifted: z.boolean(), replayed: z.boolean(), asset: fixedAssetDetailSchema },
  false,
);
export const assetRegisterSchema = loose("AssetRegister", { year: z.number().int() });

export const withdrawalResultSchema = z.object({
  objectName: z.literal("Withdrawal"),
  id: z.string(),
  fiscalYear: z.number().int(),
  seq: z.number().int(),
  number: z.string(),
  originKey: z.string(),
  totalCents: cents,
  bookingDate: z.string(),
  replayed: z.boolean(),
});
