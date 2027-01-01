/** Reine Hilfen für BWA, GuV und Kontenblatt: Adressen, Zeiträume, Formatierung. Ohne Server-Abhängigkeit. */
import type { ReportFileFormat, ReportFileKind } from "@/domain/accounting/report/files/kinds";
import { formatCents } from "@/lib/money";

export const REPORTS_BASE = "/buchhaltung/auswertungen";

/** So viele Buchungen zeigt das Aufklappen direkt; der Rest steht im Kontenblatt. */
export const DRILL_LIMIT = 25;

export interface DrillRow {
  id: string;
  /** Buchungstag (ISO). */
  day: string;
  number: string;
  text: string;
  document: { label: string; href: string } | null;
  /** Haben positiv. */
  cents: number;
}
export interface DrillData {
  total: number;
  rows: DrillRow[];
}

type Query = Record<string, string | number | undefined>;

export function reportQuery(q: Query): string {
  return new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]]))).toString();
}

export const reportFileHref = (kind: ReportFileKind, format: ReportFileFormat, q: Query): string => `${REPORTS_BASE}/datei/${kind}?${reportQuery({ format, ...q })}`;

export const sheetHref = (account: number, year: number, period?: string): string => `${REPORTS_BASE}/kontenblatt?${reportQuery({ account, year, period })}`;

/** Versandseite mit vorbelegter Auswertung und Zeitraum. */
export const sendHref = (kind: string, year: number, period?: string): string => `${REPORTS_BASE}/senden?${reportQuery({ bericht: kind, year, period })}`;

/** Zehntel Prozent als „12,3 %“. */
export const percentText = (tenths: number | null): string => (tenths === null ? "" : `${(tenths / 10).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`);

/** Betrag oder leer, wenn es keinen Vergleich gibt. */
export const centsText = (cents: number | null): string => (cents === null ? "" : formatCents(cents));

/** Mit Pluszeichen, damit Abweichungen auf einen Blick zu lesen sind. */
export const signedText = (cents: number | null): string => (cents === null ? "" : cents > 0 ? `+${formatCents(cents)}` : formatCents(cents));

const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const QUARTERS = ["Q1", "Q2", "Q3", "Q4"];

/** Nachbarzeitraum gleicher Länge (Dezember → Januar des Folgejahres); null, wenn es das Jahr nicht gibt. */
export function neighbourPeriod(year: number, period: string, step: -1 | 1, years: readonly number[]): { year: number; period: string } | null {
  const list = period === "YEAR" ? ["YEAR"] : period.startsWith("Q") ? QUARTERS : MONTHS;
  const i = list.indexOf(period) + step;
  const target = i < 0 ? { year: year - 1, period: list[list.length - 1] } : i >= list.length ? { year: year + 1, period: list[0] } : { year, period: list[i] };
  return years.includes(target.year) ? target : null;
}
