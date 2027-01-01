/** BWA und GuV als Tabellenzeilen: fertige Texte je Spalte, dazu die Kurzzeile fürs Handy. Rein. */
import { periodMonths } from "@/domain/accounting/report/bwa/period";
import type { BwaAccount, BwaFigures, BwaReport, BwaRow } from "@/domain/accounting/report/bwa/bwa";
import type { GuvReport, GuvRow } from "@/domain/accounting/report/bwa/guv";
import { formatCents } from "@/lib/money";
import type { ResultTableRow } from "./ResultTable";
import { centsText, percentText, signedText } from "./result-ui";

export interface ResultTableData {
  columns: string[];
  groups?: { label: string; span: number }[];
  rows: ResultTableRow[];
}

const join = (...parts: (string | false)[]): string => parts.filter((p) => p !== false && p !== "").join(", ");
/** Zweite Zeile der Kurzangabe am Handy. */
const since = (text: string, cents: number | null): string => (cents === null ? text : `${text}${text === "" ? "" : "\n"}seit Januar ${formatCents(cents)}`);
/** Das Ergebnis ist die Hauptsache und bekommt die stärkste Zeile. */
const TOTAL_KEYS: ReadonlySet<string> = new Set(["ergebnis", "17"]);

/** Spalten: Zeitraum mit Anteil, Vorjahr und Abweichung; „Seit Jahresbeginn“ nur, wenn es etwas anderes zeigt als der Zeitraum. */
export function bwaTable(r: Pick<BwaReport, "period" | "year" | "periodLabel" | "comparable">, visible: readonly BwaRow[]): ResultTableData {
  const showCumulative = periodMonths(r.period).from > 1;
  const prevPeriod = r.comparable.period;
  const prevCumulative = showCumulative && r.comparable.cumulative;
  const figures = (f: BwaFigures, previous: boolean): string[] => [formatCents(f.cents), percentText(f.shareTenths), ...(previous ? [centsText(f.previousCents), signedText(f.deviationCents)] : [])];
  const account = (a: BwaAccount): string[] => [
    formatCents(a.periodCents),
    "",
    ...(prevPeriod ? [centsText(a.previousCents), signedText(a.previousCents === null ? null : a.periodCents - a.previousCents)] : []),
    ...(showCumulative ? [formatCents(a.cumulativeCents), ""] : []),
    ...(prevCumulative ? [centsText(a.cumulativePreviousCents), signedText(a.cumulativePreviousCents === null ? null : a.cumulativeCents - a.cumulativePreviousCents)] : []),
  ];
  const block = (previous: boolean): string[] => ["Betrag", "Anteil", ...(previous ? ["Vorjahr", "Abweichung"] : [])];
  return {
    columns: [...block(prevPeriod), ...(showCumulative ? block(prevCumulative) : [])],
    groups: showCumulative ? [{ label: r.periodLabel, span: block(prevPeriod).length }, { label: `Seit Jahresbeginn ${r.year}`, span: block(prevCumulative).length }] : undefined,
    rows: visible.map((x) => ({
      key: x.key,
      label: x.label,
      help: x.help,
      level: 0,
      kind: TOTAL_KEYS.has(x.key) ? "total" : x.type === "SUM" ? "sum" : "line",
      cells: [...figures(x.period, prevPeriod), ...(showCumulative ? figures(x.cumulative, prevCumulative) : [])],
      meta: since(join(percentText(x.period.shareTenths), x.period.previousCents !== null && `Vorjahr ${formatCents(x.period.previousCents)}`), showCumulative ? x.cumulative.cents : null),
      sign: x.cost ? -1 : 1,
      accounts: x.accounts.map((a) => ({
        number: a.accountNumber,
        name: a.name,
        cells: account(a),
        meta: since(join(a.previousCents !== null && `Vorjahr ${formatCents(a.previousCents)}`), showCumulative ? a.cumulativeCents : null),
      })),
    })),
  };
}

export function guvTable(r: Pick<GuvReport, "previousResultCents">, visible: readonly GuvRow[]): ResultTableData {
  const previous = r.previousResultCents !== null;
  const cells = (cents: number, before: number | null): string[] => [formatCents(cents), ...(previous ? [centsText(before)] : [])];
  const meta = (before: number | null): string => (before === null ? "" : `Vorjahr ${formatCents(before)}`);
  return {
    columns: ["Betrag", ...(previous ? ["Vorjahr"] : [])],
    rows: visible.map((x) => ({
      key: x.key,
      mark: x.mark,
      // Am Handy darf „Jahresüberschuss/Jahresfehlbetrag“ nach dem Schrägstrich umbrechen.
      label: x.label.replace("/", "/\u200b"),
      level: x.level,
      kind: TOTAL_KEYS.has(x.key) ? "total" : x.type === "SUM" ? "sum" : "line",
      cells: cells(x.cents, x.previousCents),
      meta: meta(x.previousCents),
      sign: 1,
      accounts: x.accounts.map((a) => ({ number: a.accountNumber, name: a.name, cells: cells(a.cents, a.previousCents), meta: meta(a.previousCents) })),
    })),
  };
}
