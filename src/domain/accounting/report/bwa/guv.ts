/**
 * Gewinn- und Verlustrechnung nach dem Gesamtkostenverfahren (§ 275 Abs. 2 HGB) aus denselben Erfolgskonten wie die BWA,
 * rein lesend. Hilfe für die Kanzlei, kein Jahresabschluss: ohne Abschlussbuchungen, ohne Ergebnisverwendung.
 *
 * - Erträge stehen positiv, Aufwendungen negativ; die Posten lassen sich so einfach zusammenzählen.
 * - Spalten: Zeitraum und derselbe Zeitraum im Vorjahr (§ 265 Abs. 2 HGB verlangt den Vorjahresbetrag je Posten).
 * - Erfolgskonten ohne Posten stehen sichtbar unter „Noch nicht zugeordnet“ und zählen im Jahresergebnis mit.
 */
import { readTransaction } from "@/lib/db-read";
import type { AccountingChart } from "@/schemas/accounting";
import { REPORT_TX_OPTIONS, reportHeaderTexts, type ReportHeaderTexts } from "../common";
import { isComparable } from "./bwa";
import { loadResultInput, monthSum, type ResultInput, type ResultReportOptions, type ResultYear, type Tx } from "./load";
import { resultNotes, type ReportNote } from "./notes";
import { periodMonths, resultPeriodLabel, type ResultPeriod } from "./period";
import { guvLineOf, type GuvLineKey } from "./ranges";

/** Ein Satz zur Abgrenzung (Betriebe mit Einnahmenüberschussrechnung). */
export const GUV_SCOPE_NOTE =
  "Eine GuV braucht, wer bilanziert, zum Beispiel eine GmbH. Machst du eine Einnahmenüberschussrechnung (EÜR), ist sie für dich nur eine Hilfe, abgeben musst du die EÜR.";
export const GUV_DRAFT_NOTE = "Entwurf für die Kanzlei, kein Jahresabschluss. Abschlussbuchungen fehlen noch.";

export type GuvRowKey = GuvLineKey | "5" | "6" | "7" | "15" | "17" | "ohne";

interface Def {
  key: GuvRowKey;
  /** Gliederungszeichen laut Gesetz (leer bei der Zusatzzeile). */
  mark: string;
  label: string;
  level: 0 | 1;
  of: readonly (GuvLineKey | "ohne")[];
  type: "LINE" | "GROUP" | "SUM";
}
const line = (key: GuvLineKey, mark: string, label: string, level: 0 | 1 = 0): Def => ({ key, mark, label, level, of: [key], type: "LINE" });

const VOR_STEUERN = ["1", "2", "3", "4", "5a", "5b", "6a", "6b", "7a", "7b", "8", "9", "10", "11", "12", "13", "14"] as const;

/** Posten in der Reihenfolge des § 275 Abs. 2 HGB. */
export const GUV_LAYOUT: readonly Def[] = [
  line("1", "1.", "Umsatzerlöse"),
  line("2", "2.", "Erhöhung oder Verminderung des Bestands an fertigen und unfertigen Erzeugnissen"),
  line("3", "3.", "Andere aktivierte Eigenleistungen"),
  line("4", "4.", "Sonstige betriebliche Erträge"),
  { key: "5", mark: "5.", label: "Materialaufwand", level: 0, of: ["5a", "5b"], type: "GROUP" },
  line("5a", "a)", "Aufwendungen für Roh-, Hilfs- und Betriebsstoffe und für bezogene Waren", 1),
  line("5b", "b)", "Aufwendungen für bezogene Leistungen", 1),
  { key: "6", mark: "6.", label: "Personalaufwand", level: 0, of: ["6a", "6b"], type: "GROUP" },
  line("6a", "a)", "Löhne und Gehälter", 1),
  line("6b", "b)", "Soziale Abgaben und Aufwendungen für Altersversorgung und für Unterstützung", 1),
  { key: "7", mark: "7.", label: "Abschreibungen", level: 0, of: ["7a", "7b"], type: "GROUP" },
  line("7a", "a)", "Auf immaterielle Vermögensgegenstände des Anlagevermögens und Sachanlagen", 1),
  line("7b", "b)", "Auf Vermögensgegenstände des Umlaufvermögens, soweit sie die üblichen Abschreibungen überschreiten", 1),
  line("8", "8.", "Sonstige betriebliche Aufwendungen"),
  line("9", "9.", "Erträge aus Beteiligungen"),
  line("10", "10.", "Erträge aus anderen Wertpapieren und Ausleihungen des Finanzanlagevermögens"),
  line("11", "11.", "Sonstige Zinsen und ähnliche Erträge"),
  line("12", "12.", "Abschreibungen auf Finanzanlagen und auf Wertpapiere des Umlaufvermögens"),
  line("13", "13.", "Zinsen und ähnliche Aufwendungen"),
  line("14", "14.", "Steuern vom Einkommen und vom Ertrag"),
  { key: "15", mark: "15.", label: "Ergebnis nach Steuern", level: 0, of: VOR_STEUERN, type: "SUM" },
  line("16", "16.", "Sonstige Steuern"),
  { key: "ohne", mark: "", label: "Noch nicht zugeordnet", level: 0, of: ["ohne"], type: "LINE" },
  { key: "17", mark: "17.", label: "Jahresüberschuss/Jahresfehlbetrag", level: 0, of: [...VOR_STEUERN, "16", "ohne"], type: "SUM" },
];

export interface GuvAccount {
  accountNumber: number;
  name: string;
  cents: number;
  previousCents: number | null;
}

export interface GuvRow {
  key: GuvRowKey;
  mark: string;
  label: string;
  level: 0 | 1;
  type: "LINE" | "GROUP" | "SUM";
  /** Ertrag positiv, Aufwand negativ. */
  cents: number;
  previousCents: number | null;
  accounts: GuvAccount[];
}

export interface GuvReport {
  year: number;
  period: ResultPeriod;
  periodLabel: string;
  chart: AccountingChart;
  header: ReportHeaderTexts & { draftNote: string; scopeNote: string };
  rows: GuvRow[];
  /** Jahresüberschuss (+) oder Jahresfehlbetrag (−) des Zeitraums. */
  resultCents: number;
  previousResultCents: number | null;
  notes: ReportNote[];
}

export async function getGuv(orgId: string, opts: ResultReportOptions): Promise<GuvReport> {
  const report = await readTransaction((tx) => guvWithinTx(tx, orgId, opts), REPORT_TX_OPTIONS);
  return { ...report, notes: await resultNotes(orgId, { year: report.year, period: report.period, now: opts.now, unassigned: report.rows.some((r) => r.key === "ohne") }) };
}

export async function guvWithinTx(tx: Tx, orgId: string, opts: ResultReportOptions): Promise<Omit<GuvReport, "notes">> {
  return computeGuv(await loadResultInput(tx, orgId, opts));
}

export function computeGuv(input: ResultInput): Omit<GuvReport, "notes"> {
  const { chart, year, period, current, prior } = input;
  const { from, to } = periodMonths(period);
  const comparable = isComparable(prior, from);
  const lineOf = (n: number): GuvLineKey | "ohne" => guvLineOf(chart, n) ?? "ohne";
  const sums = (y: ResultYear | null): Map<number, { name: string; cents: number }> => new Map((y?.accounts ?? []).map((a) => [a.accountNumber, { name: a.name, cents: monthSum(a.months, from, to) }]));
  const cur = sums(current);
  const pri = comparable ? sums(prior) : new Map<number, { name: string; cents: number }>();

  const accounts = new Map<GuvLineKey | "ohne", GuvAccount[]>();
  for (const n of [...new Set([...cur.keys(), ...pri.keys()])].sort((a, b) => a - b)) {
    const now = cur.get(n);
    const before = pri.get(n);
    const a: GuvAccount = { accountNumber: n, name: (now ?? before)?.name ?? "", cents: now?.cents ?? 0, previousCents: comparable ? (before?.cents ?? 0) : null };
    if (a.cents === 0 && (a.previousCents ?? 0) === 0) continue;
    const key = lineOf(n);
    accounts.set(key, [...(accounts.get(key) ?? []), a]);
  }
  const rows = GUV_LAYOUT.map((d): GuvRow => {
    const list = d.of.flatMap((k) => accounts.get(k) ?? []);
    return {
      key: d.key,
      mark: d.mark,
      label: d.label,
      level: d.level,
      type: d.type,
      cents: list.reduce((s, a) => s + a.cents, 0),
      previousCents: comparable ? list.reduce((s, a) => s + (a.previousCents ?? 0), 0) : null,
      accounts: d.type === "LINE" ? list : [],
    };
  }).filter((r) => r.key !== "ohne" || r.accounts.length > 0);
  const last = rows[rows.length - 1];
  return {
    year,
    period,
    periodLabel: resultPeriodLabel(period, year),
    chart,
    header: { ...reportHeaderTexts(current.partial), draftNote: GUV_DRAFT_NOTE, scopeNote: GUV_SCOPE_NOTE },
    rows,
    resultCents: last.cents,
    previousResultCents: last.previousCents,
  };
}

/** Posten für Anzeige, PDF und CSV: leere Posten fallen weg, Summen bleiben. */
export const visibleGuvRows = (r: Pick<GuvReport, "rows">): GuvRow[] => r.rows.filter((x) => x.type === "SUM" || x.cents !== 0 || (x.previousCents ?? 0) !== 0);
