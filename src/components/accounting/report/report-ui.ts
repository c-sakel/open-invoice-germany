/**
 * Reine Hilfen der Auswertungs-Oberfläche (Texte, Formatierung, Eingabe der Meldung). Keine Server-Abhängigkeit, damit
 * Komponenten und Tests sie ohne Datenbank nutzen können. Beträge kommen als Integer-Cent bzw. volle Euro (Vordruck).
 */
import { REPORT_DISCLAIMER } from "@/domain/accounting/report/common";
import { formatCents } from "@/lib/money";
import type { ReportKind } from "@/schemas/accounting-report";

/** Hinweis im Bestätigungsdialog „Als übermittelt markieren“. */
export const MARK_CONFIRM_NOTE = REPORT_DISCLAIMER;

export const REPORT_KIND_LABEL: Readonly<Record<ReportKind, string>> = {
  USTVA: "Umsatzsteuer-Voranmeldung",
  ZM: "Zusammenfassende Meldung",
  EUER: "Anlage EÜR",
  SVZ: "Sondervorauszahlung",
};

export const MONTH_NAMES: readonly string[] = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** Betrag in Euro und Cent wie im Vordruck (Spalten EUR und Ct). */
export function eur(cents: number): string {
  return formatCents(cents);
}

/** Betrag in vollen Euro (Bemessungsgrundlagen der USt-VA, ZM). */
export function euroWhole(euro: number): string {
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(euro)} €`;
}

/** Zeitraumschlüssel der Meldung: Voranmeldung und ZM wie angezeigt, EÜR `YEAR`, Sondervorauszahlung `SVZ`. */
export function periodKeyFor(kind: ReportKind, period: string | null): string {
  if (kind === "EUER") return "YEAR";
  if (kind === "SVZ") return "SVZ";
  return period ?? "";
}

/** Eingabe der Meldung: das Formularjahr des angezeigten Berichts geht nur bei USt-VA und EÜR mit (sonst lehnt der Dienst ab). */
export function buildMarkInput(args: { kind: ReportKind; year: number; period: string | null; formYear: number | null; valuesSha256: string; idempotencyKey: string }): Record<string, unknown> {
  return {
    kind: args.kind,
    year: args.year,
    periodKey: periodKeyFor(args.kind, args.period),
    ...((args.kind === "USTVA" || args.kind === "EUER") && args.formYear !== null ? { formYear: args.formYear } : {}),
    valuesSha256: args.valuesSha256,
    confirm: true,
    idempotencyKey: args.idempotencyKey,
  };
}

/** Anzeigename eines Zeitraums: `01` → Januar, `Q2` → 2. Quartal. */
export function periodLabel(period: string): string {
  if (/^Q[1-4]$/.test(period)) return `${period.slice(1)}. Quartal`;
  const m = /^(0[1-9]|1[0-2])$/.exec(period);
  return m ? (MONTH_NAMES[Number(m[1]) - 1] ?? period) : period;
}

/** Zeiträume eines Jahres je Voranmeldungs- bzw. Meldezeitraum. */
export function periodsOf(kind: "MONTH" | "QUARTER"): string[] {
  return kind === "MONTH" ? Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")) : ["Q1", "Q2", "Q3", "Q4"];
}

/** Vorbelegung: das zuletzt abgelaufene Zeitraum des laufenden Jahres, Vorjahre den letzten, Zukunft den ersten. */
export function defaultPeriod(kind: "MONTH" | "QUARTER", year: number, today: { year: number; month: number }): string {
  const list = periodsOf(kind);
  if (year > today.year) return list[0] ?? "01";
  if (year < today.year) return list[list.length - 1] ?? "12";
  const unit = kind === "MONTH" ? 1 : 3;
  const done = Math.floor((today.month - 1) / unit);
  return list[Math.max(0, done - 1)] ?? list[0] ?? "01";
}

export function isPeriodOf(kind: "MONTH" | "QUARTER", period: string): boolean {
  return periodsOf(kind).includes(period);
}

/** Journal-Filter (Jahr, Monat) zu einem Berliner Tag `JJJJ-MM-TT`. */
export function journalHref(day: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(day);
  return m ? `/buchhaltung/journal?year=${m[1]}&month=${Number(m[2])}` : "/buchhaltung/journal";
}

/** Journal zum ganzen Voranmeldungszeitraum: Monat bei Monatsmeldung, sonst das ganze Jahr (der Filter kennt keine Quartale). */
export function vatJournalHref(year: number, period: string): string {
  return /^(0[1-9]|1[0-2])$/.test(period) ? `/buchhaltung/journal?year=${year}&month=${Number(period)}` : `/buchhaltung/journal?year=${year}`;
}

export const TEN_DAY_BASIS_TEXT: Readonly<Record<"DUE_DATE" | "CATEGORY" | "CATEGORY_NOVEMBER", string>> = {
  DUE_DATE: "Fälligkeit laut Beleg",
  CATEGORY: "Fälligkeit laut Kategorie (wiederkehrend, Monatsanfang)",
  CATEGORY_NOVEMBER: "Nur die November-Voranmeldung (monatlich mit Dauerfristverlängerung) ist am 10.01. fällig",
};

export const ZM_CLARIFY_REASON_TEXT: Readonly<Record<"MISSING" | "INVALID" | "NO_INVOICE", string>> = {
  MISSING: "USt-IdNr. des Kunden fehlt",
  INVALID: "USt-IdNr. des Kunden ungültig",
  NO_INVOICE: "Rechnung zur Buchung nicht gefunden",
};

export const ZM_WARNING_TEXT: Readonly<Record<"CURRENT_QUARTER" | "PRIOR_QUARTER", string>> = {
  CURRENT_QUARTER: "Die Grenze für die vierteljährliche Meldung ist im laufenden Quartal überschritten; ab dem Überschreitungsmonat gilt die monatliche Meldung.",
  PRIOR_QUARTER: "Die Grenze für die vierteljährliche Meldung war in einem der vier vorangegangenen Quartale überschritten; die monatliche Meldung ist zu prüfen.",
};

export const ZM_ROUNDING_UNVERIFIED_TEXT = "Beträge in vollen Euro (Cent abgeschnitten); die Rundungsrichtung ist amtlich nicht belegt.";
