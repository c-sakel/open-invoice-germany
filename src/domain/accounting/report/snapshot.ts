/**
 * Meldungen als übermittelt festhalten (`TaxReportSnapshot`, Plan 24d D13) und Abweichungen anzeigen.
 *
 * - Markieren nur aus der Oberfläche (Bestätigung + Hinweis Vorerfassung; kein REST/MCP, D15). Der Dienst rechnet den
 *   Bericht unter Org-Sperre neu; der Werte-Hash muss dem angezeigten entsprechen (sonst `PREVIEW_CHANGED`).
 *   USt-VA und ZM nur ohne Klärposten, ZM nicht für Kleinunternehmer, Sondervorauszahlung nur, wenn anzumelden und
 *   erfasst; USt-VA, ZM und EÜR erst nach Ende des Zeitraums (Berliner Kalendertag) und nicht für Zeiträume ganz vor dem
 *   Buchführungsbeginn (sonst `SNAPSHOT_STATE` mit Grund und festem Text). PARTIAL-Jahre sind markierbar und tragen
 *   `partial = true` (D6).
 * - Werte kanonisch (`report/canonical.ts`: sortierte Schlüssel, ganze Cent) samt SHA-256; Quell-Hash über die sortierten
 *   (Journal-Id, `contentSha256`) der zugrunde liegenden Buchungen und die Ids der aktiven 10-Tage-Entscheidungen.
 * - Nur anlegen (Guard + statischer Test): gleiche Werte wie die letzte Meldung des Zeitraums → Replay ohne neuen Eintrag;
 *   abweichende Werte → neue Meldung mit `supersedesId` und `corrected` (Berichtigung). Gleich heißt: gleiche Vordruckwerte
 *   (Bemessungsgrundlagen der USt-VA und ZM-Beträge in vollen Euro, Cent abgeschnitten wie in der Anzeige; Steuerbeträge
 *   und EÜR in Cent), gleicher Formularstand und gleiche Vollständigkeit (`partial`). Bei USt-VA und Sondervorauszahlung
 *   trägt die Berichtigung „Berichtigte Anmeldung“ Kz 10 = 1 (USt 1 A Zeile 10, USt 1 H Zeile 7) in den Werten, bei der ZM
 *   das Kennzeichen `Berichtigung = 1` (im Portal als Berichtigung des ursprünglichen Meldezeitraums abzugeben).
 * - Idempotenz: Id = SHA-256(orgId:Schlüssel); gleiche Anfrage → Replay, anderer Inhalt → `IDEMPOTENCY_CONFLICT`.
 * - ChangeLog `TAX_REPORT` / `SUBMITTED` mit Art, Zeitraum und Hashes (ohne Beträge).
 * - Abweichung: letzte Meldung gegen Neuberechnung je Schlüssel (Zeile + Kz bzw. Spalte, USt-IdNr. + Art); ändert sich ein
 *   Vordruckwert → „berichtigte Meldung nötig“, Centabweichungen ohne Vordruckwirkung nur als Hinweis.
 *
 * Zeitraumschlüssel: USt-VA und ZM `01`…`12` bzw. `Q1`…`Q4`, EÜR `YEAR`, Sondervorauszahlung `SVZ`.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { chunkIds } from "@/lib/id-filter";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import {
  REPORT_KINDS,
  reportDeviationQuerySchema,
  reportPeriodKeySchema,
  snapshotListQuerySchema,
  snapshotMarkSchema,
  type ReportKind,
} from "@/schemas/accounting-report";
import { AccountingError } from "../errors";
import { canonicalJson, diffValues, parseCanonicalValues, sha256Hex, sourceHash, valuesSha256, type CanonicalValues, type SourceEntry, type ValueDifference } from "./canonical";
import { REPORT_TX_OPTIONS } from "./common";
import { periodRange } from "./deadlines";
import { defaultEuerFormYear, euerForms, ustvaForms } from "./forms";
import { euerReportWithinTx } from "./euer/report";
import { prepaymentValueKey, specialPrepaymentWithinTx } from "./vat/prepayment";
import { assertReportEnabled, truncateToEuro, vatReturnWithinTx, yearRange } from "./vat/report";
import { zmReportWithinTx } from "./zm/report";

type Tx = Prisma.TransactionClient;

export const TAX_REPORT_ENTITY = "TAX_REPORT";
export const TAX_REPORT_SUBMITTED = "SUBMITTED";

/** Fester Hinweis, wenn die Neuberechnung von der zuletzt markierten Meldung abweicht. */
export const CORRECTION_NEEDED_TEXT = "berichtigte Meldung nötig";

/** Zeitraumschlüssel der Jahresmeldungen. */
export const ANNUAL_PERIOD_KEY = { EUER: "YEAR", SVZ: "SVZ" } as const;

/** Formularstand der ZM (Importformat des Portals, Version laut Quelle ZM_CSV). */
export const ZM_FORM_VERSION = "ZM-CSV v3.0";
/** Formularstand ohne Formulartabelle (Werte nur je Kennzahl bzw. EÜR-Schlüssel). */
export const NO_FORM_VERSION = "NONE";

/** Fester Hinweis, wenn nur Cent abweichen, die der Vordruck (volle Euro) nicht zeigt. */
export const CENT_ONLY_TEXT = "Centabweichung ohne Auswirkung auf den Vordruck";

/** Kennzeichen der berichtigten ZM in den Werten. */
export const ZM_CORRECTION_KEY = "Berichtigung";
/** Hinweis zur Abgabe einer berichtigten ZM (Anzeige). */
export const ZM_CORRECTION_HINT = "Die berichtigte ZM im Portal als Berichtigung des ursprünglichen Meldezeitraums abgeben.";

export const SNAPSHOT_BLOCK_REASONS = ["PERIOD_NOT_ENDED", "PERIOD_BEFORE_START", "NOTHING_TO_REPORT", "CLARIFY"] as const;
export type SnapshotBlockReason = (typeof SNAPSHOT_BLOCK_REASONS)[number];

/** Feste Texte zu SNAPSHOT_STATE (Detail = Grund). */
export const SNAPSHOT_BLOCK_TEXT: Readonly<Record<SnapshotBlockReason, string>> = {
  PERIOD_NOT_ENDED: "Der Zeitraum ist noch nicht abgelaufen; die Meldung kann erst danach als übermittelt markiert werden.",
  PERIOD_BEFORE_START: "Der Zeitraum liegt vollständig vor dem Beginn der Buchführung.",
  NOTHING_TO_REPORT: "Für diesen Zeitraum ist nichts anzumelden.",
  CLARIFY: "Die Meldung hat Klärposten; bitte zuerst klären.",
};

const SNAPSHOT_NOT_FOUND = "Meldung nicht gefunden.";
/** Kennzeichen „Berichtigte Anmeldung“ (Kz 10) in den Werten: mit oder ohne Zeile. */
const CORRECTION_MARK_KEY = /^(Z\d+\.)?Kz10$/;

const SNAPSHOT_SELECT = {
  id: true,
  kind: true,
  year: true,
  periodKey: true,
  formVersion: true,
  valuesJson: true,
  valuesSha256: true,
  sourceSha256: true,
  partial: true,
  corrected: true,
  supersedesId: true,
  supersededBy: { select: { id: true } },
  note: true,
  createdBy: true,
  createdAt: true,
} as const;

type SnapshotRow = Prisma.TaxReportSnapshotGetPayload<{ select: typeof SNAPSHOT_SELECT }>;

export interface SnapshotView {
  id: string;
  kind: ReportKind;
  year: number;
  periodKey: string;
  /** Formularjahr (`2026`), `ZM-CSV v3.0` oder `NONE` (ohne Formulartabelle). */
  formVersion: string;
  values: CanonicalValues;
  valuesSha256: string;
  sourceSha256: string;
  partial: boolean;
  corrected: boolean;
  supersedesId: string | null;
  supersededById: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface SnapshotMarkResult extends SnapshotView {
  /** true: nichts angelegt (gleicher Schlüssel oder gleiche Werte wie die letzte Meldung). */
  replayed: boolean;
}

/** Beschreibung eines Werteschlüssels: Zeile, Spalte, Kennzahl bzw. USt-IdNr. und Art. */
export interface ValueKeyInfo {
  line: number | null;
  /** EÜR: `ABZ` | `NICHT_ABZ`; USt-VA: `Steuer` | `Bemessung`. */
  column: string | null;
  kz: number | null;
  vatId: string | null;
  zmKind: "L" | "S" | null;
  euerKey: string | null;
  clarification: string | null;
}

export interface DeviationForm {
  /** Einheit des Vordruckwerts: volle Euro (Bemessungsgrundlagen der USt-VA, ZM-Beträge) oder Cent. */
  unit: "EURO" | "CENT";
  /** Differenz des Vordruckwerts in dieser Einheit (0: nur Cent ohne Vordruckwirkung). */
  formDiff: number;
  affectsForm: boolean;
}

export type DeviationLine = ValueDifference & ValueKeyInfo & DeviationForm;

export interface ReportDeviation {
  kind: ReportKind;
  year: number;
  periodKey: string;
  /** Letzte als übermittelt markierte Meldung des Zeitraums (null: keine). */
  snapshot: SnapshotView | null;
  current: {
    values: CanonicalValues;
    valuesSha256: string;
    sourceSha256: string;
    partial: boolean;
    formVersion: string;
    blocked: boolean;
    blockReason: SnapshotBlockReason | null;
  };
  /** Quell-Hash weicht ab (Buchungen bzw. Einstellungen geändert); die Werte können trotzdem gleich sein. */
  sourceChanged: boolean;
  /** Formularstand oder Vollständigkeit (`partial`) der Neuberechnung weichen von der Meldung ab. */
  stateChanged: boolean;
  /** Ein Vordruckwert, der Formularstand oder die Vollständigkeit hat sich geändert. */
  correctionNeeded: boolean;
  notice: { code: "CORRECTION_NEEDED" | "CENT_ONLY"; text: string } | null;
  differences: DeviationLine[];
}

export interface SnapshotOptions {
  now?: Date;
}

interface Computed {
  values: Record<string, number>;
  valuesSha256: string;
  sourceSha256: string;
  partial: boolean;
  formVersion: string;
  formYear: number | null;
  /** Nicht markierbar (Zeitraum, Klärposten, nichts anzumelden); null = markierbar. */
  blockReason: SnapshotBlockReason | null;
  /** Schlüssel des Berichtigungskennzeichens (USt-VA/SVZ Kz 10, ZM `Berichtigung`; EÜR keines). */
  correctionKey: string | null;
}

function narrowKind(v: string): ReportKind {
  const k = REPORT_KINDS.find((x) => x === v);
  if (k === undefined) throw new Error("Meldung: unbekannte Art");
  return k;
}

function toView(row: SnapshotRow): SnapshotView {
  return {
    id: row.id,
    kind: narrowKind(row.kind),
    year: row.year,
    periodKey: row.periodKey,
    formVersion: row.formVersion,
    values: parseCanonicalValues(row.valuesJson),
    valuesSha256: row.valuesSha256,
    sourceSha256: row.sourceSha256,
    partial: row.partial,
    corrected: row.corrected,
    supersedesId: row.supersedesId,
    supersededById: row.supersededBy?.id ?? null,
    note: row.note,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Werte ohne das Kennzeichen „Berichtigte Anmeldung“ (Vergleich mit der Neuberechnung). */
function withoutCorrectionMark(kind: ReportKind, values: CanonicalValues): CanonicalValues {
  if (kind === "USTVA" || kind === "SVZ") return Object.fromEntries(Object.entries(values).filter(([k]) => !CORRECTION_MARK_KEY.test(k)));
  if (kind === "ZM") return Object.fromEntries(Object.entries(values).filter(([k]) => k !== ZM_CORRECTION_KEY));
  return values;
}

/**
 * Meldung im Formularstand der Neuberechnung (nur Vergleich): Eine Sondervorauszahlung, die vor Erscheinen der
 * Formulartabelle markiert wurde (`NONE`, Schlüssel `Kz38`), sagt dasselbe aus wie die Zeile mit Kz 38 des Vordrucks. Ohne
 * die Umschlüsselung meldete eine nachgelieferte Tabelle eine Berichtigung ohne geänderten Wert.
 */
function atCurrentForm(view: SnapshotView, cur: Computed): SnapshotView {
  if (view.kind !== "SVZ" || view.formVersion !== NO_FORM_VERSION || cur.formYear === null) return view;
  const key = prepaymentValueKey(cur.formYear);
  return { ...view, formVersion: cur.formVersion, values: Object.fromEntries(Object.entries(view.values).map(([k, v]) => [k === "Kz38" ? key : k, v])) };
}

/** Formularstand, den ein Aufruf erwartet (Idempotenz-Vergleich). */
function expectedFormVersion(kind: ReportKind, year: number, formYear: number | undefined): string {
  if (kind === "ZM") return ZM_FORM_VERSION;
  if (kind === "EUER") {
    const fy = formYear ?? defaultEuerFormYear(year);
    return euerForms(fy) ? String(fy) : NO_FORM_VERSION;
  }
  const fy = kind === "SVZ" ? year : (formYear ?? year);
  return ustvaForms(fy) ? String(fy) : NO_FORM_VERSION;
}

/**
 * Einheit des Vordruckwerts eines Schlüssels: Bemessungsgrundlagen der USt-VA (Spalte der Basis-Kennzahl bzw.
 * `Kz…Bemessung`), Sondervorauszahlung (USt 1 H Kz 38) und ZM-Beträge in vollen Euro, alles andere (Steuer, Vorsteuer,
 * Rechenzeilen, EÜR, Klärposten) in Cent.
 */
export function formUnitOf(kind: ReportKind, key: string, formYear: number | null): "EURO" | "CENT" {
  if (kind === "ZM") return /^K:/.test(key) ? "CENT" : "EURO";
  if (kind === "SVZ") return /(^|\.)Kz38$/.test(key) ? "EURO" : "CENT";
  if (kind !== "USTVA") return "CENT";
  if (/^Kz\d+\.Bemessung$/.test(key)) return "EURO";
  const m = /^Z(\d+)\.Kz(\d+)$/.exec(key);
  if (!m || formYear === null) return "CENT";
  const line = ustvaForms(formYear)?.ustva.lines.find((l) => l.line === Number(m[1])) ?? null;
  return line !== null && (line.kind === "BASE_TAX" || line.kind === "BASE") && line.kz === Number(m[2]) ? "EURO" : "CENT";
}

/** Differenz in der Einheit des Vordrucks (volle Euro: Cent abgeschnitten wie in der Anzeige). */
export function formDeviation(kind: ReportKind, d: ValueDifference, formYear: number | null): DeviationForm {
  const unit = formUnitOf(kind, d.key, formYear);
  const formDiff = unit === "EURO" ? truncateToEuro(d.currentCents ?? 0) - truncateToEuro(d.snapshotCents ?? 0) : d.diffCents;
  return { unit, formDiff, affectsForm: formDiff !== 0 };
}

/** Vordruckwirksame Differenzen zwischen Meldung (ohne Kennzeichen) und Neuberechnung. */
function formDifferences(kind: ReportKind, snapshotValues: CanonicalValues, current: CanonicalValues, formYear: number | null): DeviationLine[] {
  return diffValues(withoutCorrectionMark(kind, snapshotValues), current).map((d) => ({ ...d, ...describeValueKey(kind, d.key, formYear), ...formDeviation(kind, d, formYear) }));
}

/** Zeitraumgrenzen (Berlin) der Art; SVZ ohne (Anmeldung zu Beginn des Jahres). */
function periodBoundsOf(kind: ReportKind, year: number, periodKey: string): { from: Date; to: Date } | null {
  if (kind === "SVZ") return null;
  if (kind === "EUER") return yearRange(year);
  return periodRange(year, periodKey);
}

function periodBlock(kind: ReportKind, year: number, periodKey: string, now: Date, bookkeepingStart: Date | null): SnapshotBlockReason | null {
  const bounds = periodBoundsOf(kind, year, periodKey);
  if (bounds === null) return null;
  if (bookkeepingStart !== null && bounds.to.getTime() <= bookkeepingStart.getTime()) return "PERIOD_BEFORE_START";
  if (now.getTime() < bounds.to.getTime()) return "PERIOD_NOT_ENDED";
  return null;
}

function validDate(d: Date): boolean {
  return d instanceof Date && !Number.isNaN(d.getTime());
}

/** Zeitraumschlüssel passend zur Art; Formularjahr nur bei USt-VA und EÜR. */
function assertPeriodKey(kind: ReportKind, periodKey: string, formYear: number | undefined): void {
  if (kind === "USTVA" || kind === "ZM") {
    if (!reportPeriodKeySchema.safeParse(periodKey).success) throw new AccountingError("VALIDATION");
  } else if (periodKey !== ANNUAL_PERIOD_KEY[kind]) throw new AccountingError("VALIDATION");
  if (formYear !== undefined && (kind === "ZM" || kind === "SVZ")) throw new AccountingError("VALIDATION");
}

async function entrySources(tx: Tx, orgId: string, ids: readonly string[]): Promise<SourceEntry[]> {
  const out: SourceEntry[] = [];
  for (const chunk of chunkIds(ids)) {
    const rows = await tx.journalEntry.findMany({ where: { orgId, id: { in: chunk } }, select: { id: true, contentSha256: true } });
    out.push(...rows);
  }
  return out;
}

async function partialOf(tx: Tx, orgId: string, year: number): Promise<boolean> {
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { completeness: true } });
  return fy?.completeness === "PARTIAL";
}

/** Rechnet den Bericht in der Transaktion des Aufrufers neu und bildet Werte, Hashes und Zustand der Meldung. */
async function computeWithinTx(
  tx: Tx,
  orgId: string,
  kind: ReportKind,
  year: number,
  periodKey: string,
  formYear: number | undefined,
  now: Date,
  bookkeepingStart: Date | null,
): Promise<Computed> {
  const byPeriod = periodBlock(kind, year, periodKey, now, bookkeepingStart);
  switch (kind) {
    case "USTVA": {
      const { report, sourceEntryIds } = await vatReturnWithinTx(tx, orgId, { year, period: periodKey, formYear, now });
      const form = ustvaForms(report.formYear);
      return {
        values: report.values,
        valuesSha256: valuesSha256(report.values),
        sourceSha256: sourceHash(await entrySources(tx, orgId, sourceEntryIds), []),
        partial: report.partial,
        formVersion: form ? String(report.formYear) : NO_FORM_VERSION,
        formYear: form ? report.formYear : null,
        blockReason: byPeriod ?? (report.complete ? null : "CLARIFY"),
        correctionKey: form ? `Z${form.ustva.correctionLine.line}.Kz${form.ustva.correctionLine.kz}` : "Kz10",
      };
    }
    case "ZM": {
      const { report, sourceEntryIds } = await zmReportWithinTx(tx, orgId, { year, period: periodKey, now });
      return {
        values: report.values,
        valuesSha256: valuesSha256(report.values),
        sourceSha256: sourceHash(await entrySources(tx, orgId, sourceEntryIds), []),
        partial: await partialOf(tx, orgId, year),
        formVersion: ZM_FORM_VERSION,
        formYear: null,
        blockReason: byPeriod ?? (report.smallBusiness ? "NOTHING_TO_REPORT" : report.clarify.length > 0 ? "CLARIFY" : null),
        correctionKey: ZM_CORRECTION_KEY,
      };
    }
    case "EUER": {
      const { report, data } = await euerReportWithinTx(tx, orgId, { year, formYear, now });
      const decisions = [...data.decisions.values()].map((d) => d.id);
      return {
        values: report.values,
        valuesSha256: valuesSha256(report.values),
        sourceSha256: sourceHash(await entrySources(tx, orgId, data.entries.map((e) => e.id)), decisions),
        partial: report.header.partial,
        formVersion: report.formAvailable ? String(report.formYear) : NO_FORM_VERSION,
        formYear: report.formAvailable ? report.formYear : null,
        blockReason: byPeriod,
        correctionKey: null,
      };
    }
    case "SVZ": {
      const view = await specialPrepaymentWithinTx(tx, orgId, year, { now });
      const form = ustvaForms(year);
      const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { id: true } });
      // Quelle: Einstellungen des Jahres samt festgesetztem Betrag und Vorjahresgrundlage des Vorschlags (Zeile 8).
      const settings = canonicalJson({
        vatPeriod: view.vatPeriod,
        permanentExtension: view.permanentExtension ? 1 : 0,
        storedCents: view.storedCents ?? "",
        priorYearLine8Cents: view.suggestion?.line8Cents ?? "",
        suggestionMissing: view.suggestionMissing?.detail ?? "",
      });
      return {
        values: view.values,
        valuesSha256: valuesSha256(view.values),
        sourceSha256: sourceHash(fy ? [{ id: `FiscalYear:${fy.id}`, contentSha256: sha256Hex(settings) }] : [], []),
        partial: await partialOf(tx, orgId, year),
        formVersion: form ? String(year) : NO_FORM_VERSION,
        formYear: form ? year : null,
        blockReason: !view.required || view.storedCents === null ? "NOTHING_TO_REPORT" : null,
        correctionKey: form ? `Z${form.ustva.prepaymentCorrectionLine.line}.Kz${form.ustva.prepaymentCorrectionLine.kz}` : "Kz10",
      };
    }
  }
}

/** Letzte Meldung des Zeitraums (Kopf der Berichtigungskette). */
function headOf(tx: Tx, orgId: string, kind: ReportKind, year: number, periodKey: string): Promise<SnapshotRow | null> {
  return tx.taxReportSnapshot.findFirst({
    where: { orgId, kind, year, periodKey, supersededBy: { is: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: SNAPSHOT_SELECT,
  });
}

/**
 * Markiert eine Meldung als übermittelt (nur Oberfläche). Fehler: VALIDATION (Eingabe, Zeitraum, Bearbeiter),
 * NOT_SET_UP/NOT_ENABLED, FISCAL_YEAR_MISSING, ZM_PERIOD_MISSING, FORM_YEAR_MISSING, PREVIEW_CHANGED (Werte-Hash weicht
 * vom angezeigten ab), SNAPSHOT_STATE (Klärposten, nichts anzumelden), IDEMPOTENCY_CONFLICT.
 */
export async function markReportSubmitted(orgId: string, raw: unknown, actor: string, options: SnapshotOptions = {}): Promise<SnapshotMarkResult> {
  const parsed = snapshotMarkSchema.safeParse(raw);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const input = parsed.data;
  assertPeriodKey(input.kind, input.periodKey, input.formYear);
  const who = typeof actor === "string" ? actor.trim() : "";
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();
  if (!validDate(now)) throw new AccountingError("VALIDATION");
  const id = sha256Hex(`${orgId}:${input.idempotencyKey}`);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const { bookkeepingStart } = await assertReportEnabled(tx, orgId);

      const existing = await tx.taxReportSnapshot.findFirst({ where: { id, orgId }, select: SNAPSHOT_SELECT });
      if (existing) {
        const view = toView(existing);
        const same =
          view.kind === input.kind &&
          view.year === input.year &&
          view.periodKey === input.periodKey &&
          view.formVersion === expectedFormVersion(input.kind, input.year, input.formYear) &&
          valuesSha256(withoutCorrectionMark(view.kind, view.values)) === input.valuesSha256;
        if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        return { ...view, replayed: true };
      }

      const cur = await computeWithinTx(tx, orgId, input.kind, input.year, input.periodKey, input.formYear, now, bookkeepingStart);
      if (cur.valuesSha256 !== input.valuesSha256) throw new AccountingError("PREVIEW_CHANGED");
      if (cur.blockReason !== null) throw new AccountingError("SNAPSHOT_STATE", [cur.blockReason]);

      const head = await headOf(tx, orgId, input.kind, input.year, input.periodKey);
      if (head) {
        const headView = toView(head);
        // Keine neue Aussage: gleiche Vordruckwerte, gleicher Formularstand, gleiche Vollständigkeit -> Replay.
        const comparable = atCurrentForm(headView, cur);
        const sameState = comparable.formVersion === cur.formVersion && comparable.partial === cur.partial;
        if (sameState && !formDifferences(headView.kind, comparable.values, cur.values, cur.formYear).some((d) => d.affectsForm)) return { ...headView, replayed: true };
      }

      const values: Record<string, number> = head && cur.correctionKey !== null ? { ...cur.values, [cur.correctionKey]: 1 } : cur.values;
      const valuesJson = canonicalJson(values);
      const row = await tx.taxReportSnapshot.create({
        data: {
          id,
          orgId,
          kind: input.kind,
          year: input.year,
          periodKey: input.periodKey,
          formVersion: cur.formVersion,
          valuesJson,
          valuesSha256: sha256Hex(valuesJson),
          sourceSha256: cur.sourceSha256,
          partial: cur.partial,
          corrected: head !== null,
          supersedesId: head?.id ?? null,
          createdBy: who,
          createdAt: now,
        },
        select: SNAPSHOT_SELECT,
      });
      await appendChangeLog(tx, {
        orgId,
        entity: TAX_REPORT_ENTITY,
        entityId: row.id,
        action: TAX_REPORT_SUBMITTED,
        actor: who,
        at: now,
        diff: {
          kind: row.kind,
          year: row.year,
          periodKey: row.periodKey,
          formVersion: row.formVersion,
          valuesSha256: row.valuesSha256,
          sourceSha256: row.sourceSha256,
          partial: row.partial,
          corrected: row.corrected,
          supersedesId: row.supersedesId,
        },
      });
      return { ...toView(row), replayed: false };
    }, REPORT_TX_OPTIONS),
  );
}

/** Als übermittelt markierte Meldungen der Firma (älteste zuerst, Original vor Berichtigung), optional nach Art, Jahr und Zeitraum. */
export async function listSnapshots(orgId: string, raw: unknown): Promise<SnapshotView[]> {
  const parsed = snapshotListQuerySchema.safeParse(raw ?? {});
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const q = parsed.data;
  const rows = await dbInternal.taxReportSnapshot.findMany({
    where: { orgId, ...(q.kind !== undefined ? { kind: q.kind } : {}), ...(q.year !== undefined ? { year: q.year } : {}), ...(q.periodKey !== undefined ? { periodKey: q.periodKey } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: SNAPSHOT_SELECT,
  });
  // Bei gleichem Zeitpunkt entscheidet die Stellung in der Berichtigungskette (Original vor Berichtigung).
  const byId = new Map(rows.map((r) => [r.id, r]));
  const depth = new Map<string, number>();
  const depthOf = (r: SnapshotRow): number => {
    const known = depth.get(r.id);
    if (known !== undefined) return known;
    let d = 0;
    for (let cur = r.supersedesId === null ? undefined : byId.get(r.supersedesId); cur !== undefined && d <= rows.length; cur = cur.supersedesId === null ? undefined : byId.get(cur.supersedesId)) d += 1;
    depth.set(r.id, d);
    return d;
  };
  return [...rows]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || depthOf(a) - depthOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(toView);
}

/** Eine Meldung der Firma; fremde oder unbekannte Id → NotFoundError (404). */
export async function getSnapshot(orgId: string, id: string): Promise<SnapshotView> {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new NotFoundError(SNAPSHOT_NOT_FOUND);
  const row = await dbInternal.taxReportSnapshot.findFirst({ where: { id, orgId }, select: SNAPSHOT_SELECT });
  if (!row) throw new NotFoundError(SNAPSHOT_NOT_FOUND);
  return toView(row);
}

/**
 * Abweichung zwischen der letzten als übermittelt markierten Meldung eines Zeitraums und der Neuberechnung, je Schlüssel
 * (Zeile + Kennzahl bzw. Spalte, USt-IdNr. + Art). Ohne Formularjahr rechnet sie mit dem Formularstand der Meldung.
 * Liest in einer Lese-Transaktion ohne Sperre. Fehler wie beim jeweiligen Bericht.
 */
export async function getReportDeviation(orgId: string, raw: unknown, options: SnapshotOptions = {}): Promise<ReportDeviation> {
  const parsed = reportDeviationQuerySchema.safeParse(raw);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { kind, year, periodKey } = parsed.data;
  assertPeriodKey(kind, periodKey, parsed.data.formYear);
  const now = options.now ?? new Date();
  if (!validDate(now)) throw new AccountingError("VALIDATION");

  return dbInternal.$transaction(async (tx) => {
    const { bookkeepingStart } = await assertReportEnabled(tx, orgId);
    const head = await headOf(tx, orgId, kind, year, periodKey);
    const snapshot = head ? toView(head) : null;
    const snapshotForm = snapshot !== null && (kind === "USTVA" || kind === "EUER") && /^\d{4}$/.test(snapshot.formVersion) ? Number(snapshot.formVersion) : undefined;
    const cur = await computeWithinTx(tx, orgId, kind, year, periodKey, parsed.data.formYear ?? snapshotForm, now, bookkeepingStart);
    const comparable = snapshot === null ? null : atCurrentForm(snapshot, cur);
    const differences: DeviationLine[] = comparable === null ? [] : formDifferences(kind, comparable.values, cur.values, cur.formYear);
    const stateChanged = comparable !== null && (comparable.formVersion !== cur.formVersion || comparable.partial !== cur.partial);
    const correctionNeeded = stateChanged || differences.some((d) => d.affectsForm);
    return {
      kind,
      year,
      periodKey,
      snapshot,
      current: {
        values: cur.values,
        valuesSha256: cur.valuesSha256,
        sourceSha256: cur.sourceSha256,
        partial: cur.partial,
        formVersion: cur.formVersion,
        blocked: cur.blockReason !== null,
        blockReason: cur.blockReason,
      },
      sourceChanged: snapshot !== null && snapshot.sourceSha256 !== cur.sourceSha256,
      stateChanged,
      correctionNeeded,
      notice: correctionNeeded
        ? { code: "CORRECTION_NEEDED", text: CORRECTION_NEEDED_TEXT }
        : differences.length > 0
          ? { code: "CENT_ONLY", text: CENT_ONLY_TEXT }
          : null,
      differences,
    };
  }, REPORT_TX_OPTIONS);
}

const EMPTY_INFO: ValueKeyInfo = { line: null, column: null, kz: null, vatId: null, zmKind: null, euerKey: null, clarification: null };

/** Beschreibt einen Werteschlüssel (rein): Zeile, Spalte, Kennzahl (EÜR aus der Formulartabelle) bzw. USt-IdNr. und Art. */
export function describeValueKey(kind: ReportKind, key: string, formYear: number | null): ValueKeyInfo {
  if (kind === "USTVA" || kind === "SVZ") {
    let m = /^Z(\d+)\.Kz(\d+)$/.exec(key);
    if (m) return { ...EMPTY_INFO, line: Number(m[1]), kz: Number(m[2]) };
    m = /^Z(\d+)\.Steuer$/.exec(key);
    if (m) return { ...EMPTY_INFO, line: Number(m[1]), column: "Steuer" };
    m = /^Z(\d+)$/.exec(key);
    if (m) return { ...EMPTY_INFO, line: Number(m[1]) };
    m = /^Kz(\d+)\.(Bemessung|Steuer)$/.exec(key);
    if (m) return { ...EMPTY_INFO, kz: Number(m[1]), column: m[2] };
    m = /^Kz(\d+)$/.exec(key);
    if (m) return { ...EMPTY_INFO, kz: Number(m[1]) };
    return EMPTY_INFO;
  }
  if (kind === "EUER") {
    const forms = formYear === null ? null : euerForms(formYear);
    let m = /^Z(\d+):(ABZ|NICHT_ABZ)$/.exec(key);
    if (m) {
      const line = Number(m[1]);
      const column = m[2] === "ABZ" ? "ABZ" : "NICHT_ABZ";
      return { ...EMPTY_INFO, line, column, kz: forms?.euer.line(line)?.kz[column] ?? null };
    }
    m = /^P:(WITHDRAWAL|DEPOSIT)$/.exec(key);
    if (m) {
      const line = forms === null ? null : m[1] === "WITHDRAWAL" ? forms.euer.privateLines.WITHDRAWAL : forms.euer.privateLines.DEPOSIT;
      return { ...EMPTY_INFO, line, column: line === null ? null : "ABZ", kz: line === null ? null : (forms?.euer.line(line)?.kz.ABZ ?? null) };
    }
    m = /^S:(.+)$/.exec(key);
    if (m) return { ...EMPTY_INFO, euerKey: m[1] };
    m = /^K:(.+)$/.exec(key);
    if (m) return { ...EMPTY_INFO, clarification: m[1] };
    return EMPTY_INFO;
  }
  let m = /^K:([A-Z_]+)\./.exec(key);
  if (m) return { ...EMPTY_INFO, clarification: m[1] };
  m = /^(.+)\.(L|S)$/.exec(key);
  if (m) return { ...EMPTY_INFO, vatId: m[1], zmKind: m[2] === "L" ? "L" : "S" };
  return EMPTY_INFO;
}
