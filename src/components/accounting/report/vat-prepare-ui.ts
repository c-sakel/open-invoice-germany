/** Texte und Ablauf der Seite "Umsatzsteuer vorbereiten" (rein, ohne Server-Abhaengigkeit). */
import type { VatReturnLine, VatReturnReport } from "@/domain/accounting/report/vat/report";
import type { VatPreparation } from "@/domain/accounting/report/vat/prepare";
import { MONTH_NAMES } from "./report-ui";

export const VAT_STEPS = [
  { key: "belege", short: "Belege", title: "Belege buchen" },
  { key: "zahlungen", short: "Zahlungen", title: "Zahlungen zuordnen" },
  { key: "vollstaendig", short: "Vollständig", title: "Fehlende Belege" },
  { key: "zahlen", short: "Zahlen", title: "Zahlen ansehen" },
  { key: "abgeben", short: "Abgeben", title: "Abgeben" },
  { key: "abschliessen", short: "Abschließen", title: "Abschließen" },
] as const;
export type VatStepKey = (typeof VAT_STEPS)[number]["key"];

/** `done` = nichts offen, `open` = Zahl offener Punkte, `none` = Schritt ohne Pruefung. */
export type VatStepState = { state: "done" } | { state: "open"; count: number } | { state: "none" };

const byCount = (count: number): VatStepState => (count > 0 ? { state: "open", count } : { state: "done" });

export function vatStepStates(p: VatPreparation, submitted: boolean): Record<VatStepKey, VatStepState> {
  return {
    belege: byCount(p.unbookedDocuments + p.waitingTasks + p.blockedTasks),
    zahlungen: byCount(p.openBankTransactions),
    vollstaendig: byCount(p.missingReceipts),
    zahlen: { state: "none" },
    abgeben: submitted ? { state: "done" } : { state: "none" },
    abschliessen: p.months.length > 0 && p.months.every((m) => m.status === "CLOSED") ? { state: "done" } : { state: "none" },
  };
}

/** Schritt aus der Adresse (1-basiert); alles andere ist der erste. */
export function parseVatStep(raw: string | undefined): number {
  const n = raw !== undefined && /^\d$/.test(raw) ? Number(raw) : 1;
  return n >= 1 && n <= VAT_STEPS.length ? n : 1;
}

export interface VatSummaryRow {
  key: "output" | "input" | "prepayment" | "other";
  label: string;
  cents: number;
}

/** Kurzfassung der Voranmeldung; die Zeilen ergeben zusammen immer den Betrag der Kz 83 (`null`: keine Formulartabelle). */
export function vatSummary(report: Pick<VatReturnReport, "lines" | "kz39Cents" | "kz83Cents">): { rows: VatSummaryRow[]; totalCents: number } | null {
  if (report.kz83Cents === null) return null;
  const sum = (kind: VatReturnLine["kind"]): number => report.lines.reduce((s, l) => (l.kind === kind ? s + (l.taxCents ?? 0) : s), 0);
  const output = sum("BASE_TAX");
  const input = -sum("INPUT") || 0;
  const prepayment = -(report.kz39Cents ?? 0) || 0;
  const other = report.kz83Cents - output - input - prepayment;
  const rows: VatSummaryRow[] = [
    { key: "output", label: "Umsatzsteuer auf deine Umsätze", cents: output },
    { key: "input", label: "Vorsteuer aus deinen Belegen", cents: input },
  ];
  if (prepayment !== 0) rows.push({ key: "prepayment", label: "Schon gezahlte Sondervorauszahlung", cents: prepayment });
  if (other !== 0) rows.push({ key: "other", label: "Weitere Beträge", cents: other });
  return { rows, totalCents: report.kz83Cents };
}

/** Zeilen mit Werten zum Uebertragen; berechnete Zwischenzeilen rechnet ELSTER selbst. */
export function vatEntryLines(report: Pick<VatReturnReport, "lines">): VatReturnLine[] {
  return report.lines.filter((l) => l.kz !== null && !l.notReported && (l.kind !== "COMPUTED" || l.kz === 83 || l.kz === 39) && ((l.baseEuro ?? 0) !== 0 || (l.taxCents ?? 0) !== 0 || l.kz === 83));
}

/** Alltagsnamen der haeufigen Kennzahlen; alle anderen behalten den Text des Formulars. */
const ENTRY_LABEL: Readonly<Record<number, string>> = {
  81: "Umsätze mit 19 % (netto)",
  86: "Umsätze mit 7 % (netto)",
  66: "Vorsteuer aus Rechnungen",
  83: "Du zahlst (mit Minus: du bekommst zurück)",
};
export const entryLabel = (l: Pick<VatReturnLine, "kz" | "text">): string => (l.kz !== null ? ENTRY_LABEL[l.kz] : undefined) ?? l.text;

export const monthLabel = (m: { year: number; month: number }): string => `${MONTH_NAMES[m.month - 1] ?? m.month} ${m.year}`;

/** "Oktober 2026" bzw. "Oktober bis Dezember 2026" (Monate eines Jahres). */
export function monthsLabel(months: readonly { year: number; month: number }[]): string {
  const first = months[0];
  const last = months[months.length - 1];
  if (!first || !last) return "";
  return first === last ? monthLabel(first) : `${MONTH_NAMES[first.month - 1]} bis ${monthLabel(last)}`;
}
