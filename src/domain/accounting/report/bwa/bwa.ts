/**
 * BWA (kurzfristige Erfolgsrechnung) aus dem Journal, rein lesend. Aufbau angelehnt an die verbreitete BWA-Form 01;
 * Zuordnung der Konten in `ranges.ts`.
 *
 * - Spalten: Zeitraum (Monat, Quartal, Jahr), seit Jahresbeginn, beides mit Vorjahr, Abweichung und Anteil an der
 *   Gesamtleistung. Vorjahr null, wenn es kein Geschäftsjahr gibt oder der Vergleichszeitraum vor dem Beginn der
 *   Buchführung liegt (ein Vergleich gegen leere Monate wäre falsch).
 * - Kosten stehen positiv (Zeile `sign` −1), Erträge positiv (+1); Ergebniszeilen tragen ihr echtes Vorzeichen.
 * - Erfolgskonten ohne Zeile stehen sichtbar unter „Noch nicht zugeordnet“ und zählen im vorläufigen Ergebnis mit: das
 *   Ergebnis ist immer die Summe aller Erfolgskonten (= GuV = Summen und Salden).
 */
import { readTransaction } from "@/lib/db-read";
import type { AccountingChart } from "@/schemas/accounting";
import { REPORT_TX_OPTIONS, reportHeaderTexts, type ReportHeaderTexts } from "../common";
import { loadResultInput, monthSum, type ResultAccount, type ResultInput, type ResultReportOptions, type ResultYear, type Tx } from "./load";
import { resultNotes, type ReportNote } from "./notes";
import { periodMonths, resultPeriodLabel, type ResultPeriod } from "./period";
import { bwaLineOf, type BwaLineKey } from "./ranges";
import { bwaSentences } from "./sentences";

export type BwaSumKey = "gesamtleistung" | "rohertrag" | "betr_rohertrag" | "gesamtkosten" | "betriebsergebnis" | "neutraler_aufwand" | "neutraler_ertrag" | "vor_steuern" | "ergebnis";
export type BwaRowKey = BwaLineKey | BwaSumKey | "ohne";

interface LineDef {
  key: BwaLineKey | "ohne";
  label: string;
  /** +1: Ertrag (Haben positiv), −1: Kosten (Soll positiv). */
  sign: 1 | -1;
  help: string;
}
interface SumDef {
  key: BwaSumKey;
  label: string;
  sign: 1 | -1;
  /** Zeilen, deren Wirkung (Haben positiv) die Summe bildet. */
  of: readonly (BwaLineKey | "ohne")[];
  help: string;
}

const LEISTUNG = ["umsatz", "bestand", "eigenleistung"] as const;
const KOSTEN = ["personal", "raum", "betr_steuern", "versicherung", "besondere", "kfz", "werbung_reise", "warenabgabe", "abschreibung", "reparatur", "sonst_kosten"] as const;
const BETRIEB = [...LEISTUNG, "material", "sonst_erloese", ...KOSTEN] as const;
const NEUTRAL = ["zinsaufwand", "neutral_aufwand", "zinsertrag", "neutral_ertrag", "kalk"] as const;

/** Zeilen in Anzeigereihenfolge. */
export const BWA_LAYOUT: readonly (LineDef | SumDef)[] = [
  { key: "umsatz", label: "Umsatzerlöse", sign: 1, help: "Was du deinen Kunden berechnet hast, ohne Umsatzsteuer." },
  { key: "bestand", label: "Bestandsveränderungen", sign: 1, help: "Angefangene Arbeiten und fertige Ware, die mehr oder weniger geworden sind." },
  { key: "eigenleistung", label: "Aktivierte Eigenleistungen", sign: 1, help: "Arbeit, die du in eigene Anlagen gesteckt hast." },
  { key: "gesamtleistung", label: "Gesamtleistung", sign: 1, of: LEISTUNG, help: "Alles, was dein Betrieb geleistet hat. Die Prozentwerte beziehen sich darauf." },
  { key: "material", label: "Material und Wareneinkauf", sign: -1, help: "Material, Ware und Arbeiten, die du eingekauft hast." },
  { key: "rohertrag", label: "Rohertrag", sign: 1, of: [...LEISTUNG, "material"], help: "Was nach Material übrig bleibt." },
  { key: "sonst_erloese", label: "Sonstige betriebliche Erlöse", sign: 1, help: "Nebeneinnahmen, zum Beispiel private Nutzung des Autos." },
  { key: "betr_rohertrag", label: "Betrieblicher Rohertrag", sign: 1, of: [...LEISTUNG, "material", "sonst_erloese"], help: "Davon müssen alle Kosten bezahlt werden." },
  { key: "personal", label: "Personalkosten", sign: -1, help: "Löhne, Gehälter und Sozialabgaben." },
  { key: "raum", label: "Raumkosten", sign: -1, help: "Miete, Strom, Heizung und Reinigung." },
  { key: "betr_steuern", label: "Betriebliche Steuern", sign: -1, help: "Zum Beispiel Kfz-Steuer. Einkommensteuer gehört nicht dazu." },
  { key: "versicherung", label: "Versicherungen und Beiträge", sign: -1, help: "Betriebliche Versicherungen, Kammer und Verbände." },
  { key: "besondere", label: "Besondere Kosten", sign: -1, help: "Frei belegbar durch die Steuerberatung." },
  { key: "kfz", label: "Kfz-Kosten (ohne Steuern)", sign: -1, help: "Tanken, Werkstatt, Versicherung und Leasing." },
  { key: "werbung_reise", label: "Werbe- und Reisekosten", sign: -1, help: "Werbung, Bewirtung, Geschenke und Reisen." },
  { key: "warenabgabe", label: "Kosten der Warenabgabe", sign: -1, help: "Verpackung, Versand und Verkaufsprovisionen." },
  { key: "abschreibung", label: "Abschreibungen", sign: -1, help: "Der Wertverlust deiner Maschinen, Autos und Geräte." },
  { key: "reparatur", label: "Reparatur und Instandhaltung", sign: -1, help: "Reparaturen und Wartung von Geräten und Software." },
  { key: "sonst_kosten", label: "Sonstige Kosten", sign: -1, help: "Büro, Telefon, Porto, Beratung, Gebühren und alles Übrige." },
  { key: "gesamtkosten", label: "Gesamtkosten", sign: -1, of: KOSTEN, help: "Alle Kosten außer Material." },
  { key: "betriebsergebnis", label: "Betriebsergebnis", sign: 1, of: BETRIEB, help: "Was dein Betrieb aus eigener Kraft verdient hat." },
  { key: "zinsaufwand", label: "Zinsaufwand", sign: -1, help: "Zinsen für Kredite und Konto." },
  { key: "neutral_aufwand", label: "Sonstiger neutraler Aufwand", sign: -1, help: "Kosten, die mit dem normalen Geschäft nichts zu tun haben." },
  { key: "neutraler_aufwand", label: "Neutraler Aufwand", sign: -1, of: ["zinsaufwand", "neutral_aufwand"], help: "Zinsen und außergewöhnliche Kosten zusammen." },
  { key: "zinsertrag", label: "Zinserträge", sign: 1, help: "Zinsen, die du bekommen hast." },
  { key: "neutral_ertrag", label: "Sonstiger neutraler Ertrag", sign: 1, help: "Einnahmen außerhalb des normalen Geschäfts." },
  { key: "kalk", label: "Verrechnete kalkulatorische Kosten", sign: 1, help: "Gegenposten zu gedachten Kosten. Bei den meisten Betrieben leer." },
  { key: "neutraler_ertrag", label: "Neutraler Ertrag", sign: 1, of: ["zinsertrag", "neutral_ertrag", "kalk"], help: "Zinsen und außergewöhnliche Einnahmen zusammen." },
  { key: "vor_steuern", label: "Ergebnis vor Steuern", sign: 1, of: [...BETRIEB, ...NEUTRAL], help: "Gewinn oder Verlust, bevor Ertragsteuern abgehen." },
  { key: "steuern", label: "Steuern vom Einkommen und Ertrag", sign: -1, help: "Gewerbesteuer, bei einer GmbH auch Körperschaftsteuer. Deine private Einkommensteuer steht hier nicht." },
  { key: "ohne", label: "Noch nicht zugeordnet", sign: 1, help: "Konten ohne feste Zeile. Sie zählen im Ergebnis mit." },
  { key: "ergebnis", label: "Vorläufiges Ergebnis", sign: 1, of: [...BETRIEB, ...NEUTRAL, "steuern", "ohne"], help: "Das ist unterm Strich übrig." },
];

export interface BwaFigures {
  cents: number;
  /** Anteil an der Gesamtleistung in Zehntel Prozent; null ohne Gesamtleistung. */
  shareTenths: number | null;
  /** Derselbe Zeitraum im Vorjahr; null ohne Vergleich. */
  previousCents: number | null;
  /** Dieses Jahr minus Vorjahr; null ohne Vergleich. */
  deviationCents: number | null;
}

export interface BwaAccount {
  accountNumber: number;
  name: string;
  periodCents: number;
  previousCents: number | null;
  cumulativeCents: number;
  cumulativePreviousCents: number | null;
}

export interface BwaRow {
  key: BwaRowKey;
  label: string;
  help: string;
  type: "LINE" | "SUM";
  /** true: Kosten (positiver Betrag mindert das Ergebnis). */
  cost: boolean;
  period: BwaFigures;
  cumulative: BwaFigures;
  /** Konten der Zeile (leer bei Summen). */
  accounts: BwaAccount[];
}

export interface BwaReport {
  year: number;
  period: ResultPeriod;
  periodLabel: string;
  chart: AccountingChart;
  header: ReportHeaderTexts;
  /** Vorjahreszeitraum vollständig vergleichbar. */
  comparable: { period: boolean; cumulative: boolean };
  /** Kurze Sätze in Alltagssprache für den Kopf. */
  sentences: string[];
  notes: ReportNote[];
  rows: BwaRow[];
  /** Gesamtleistung und vorläufiges Ergebnis je Monat (Index 0 = Januar). */
  monthly: { revenueCents: number[]; resultCents: number[] };
  previousMonthly: { revenueCents: number[]; resultCents: number[] } | null;
  totals: { revenueCents: number; resultCents: number; cumulativeRevenueCents: number; cumulativeResultCents: number };
}

export function shareTenths(cents: number, base: number): number | null {
  // −0 vermeiden: Math.round(-0.2) ist -0.
  return base <= 0 ? null : Math.round((cents * 1000) / base) + 0;
}

/** Ist der Zeitraum im Vorjahr ganz gebucht (Jahr angelegt, Beginn der Buchführung nicht später)? */
export function isComparable(prior: ResultYear | null, fromMonth: number): prior is ResultYear {
  return prior !== null && prior.firstMonth <= fromMonth;
}

export async function getBwa(orgId: string, opts: ResultReportOptions): Promise<BwaReport> {
  const report = await readTransaction((tx) => bwaWithinTx(tx, orgId, opts), REPORT_TX_OPTIONS);
  return { ...report, notes: await resultNotes(orgId, { year: report.year, period: report.period, now: opts.now, unassigned: report.rows.some((r) => r.key === "ohne") }) };
}

/** Nur die Zahlen, ohne Hinweise. */
export async function bwaWithinTx(tx: Tx, orgId: string, opts: ResultReportOptions): Promise<Omit<BwaReport, "notes">> {
  const d = await loadResultInput(tx, orgId, opts);
  return computeBwa(d);
}

/** Rechenkern ohne Datenbank (Tests, REST und Oberfläche teilen ihn). */
export function computeBwa(input: ResultInput): Omit<BwaReport, "notes"> {
  const { chart, year, period, current, prior } = input;
  const { from, to } = periodMonths(period);
  const comparable = { period: isComparable(prior, from), cumulative: isComparable(prior, 1) };
  const lineOf = (n: number): BwaLineKey | "ohne" => bwaLineOf(chart, n) ?? "ohne";

  /** Wirkung je Zeile und Monat, Haben positiv. */
  const effects = (y: ResultYear | null): Map<BwaLineKey | "ohne", number[]> => {
    const out = new Map<BwaLineKey | "ohne", number[]>();
    for (const a of y?.accounts ?? []) {
      const months = out.get(lineOf(a.accountNumber)) ?? Array.from({ length: 12 }, () => 0);
      a.months.forEach((c, i) => (months[i] += c));
      out.set(lineOf(a.accountNumber), months);
    }
    return out;
  };
  const cur = effects(current);
  const pri = effects(prior);
  const total = (map: Map<BwaLineKey | "ohne", number[]>, keys: readonly (BwaLineKey | "ohne")[], a: number, b: number): number => keys.reduce((s, k) => s + monthSum(map.get(k) ?? [], a, b), 0);

  const basePeriod = total(cur, LEISTUNG, from, to);
  const baseCum = total(cur, LEISTUNG, 1, to);
  const figures = (keys: readonly (BwaLineKey | "ohne")[], sign: 1 | -1, a: number, base: number, comp: boolean): BwaFigures => {
    const cents = sign * total(cur, keys, a, to) + 0;
    const previousCents = comp ? sign * total(pri, keys, a, to) + 0 : null;
    return { cents, shareTenths: shareTenths(cents, base), previousCents, deviationCents: previousCents === null ? null : cents - previousCents };
  };

  const priorByNumber = new Map((prior?.accounts ?? []).map((a) => [a.accountNumber, a]));
  const accountsOf = (key: BwaLineKey | "ohne", sign: 1 | -1): BwaAccount[] => {
    const merged = new Map<number, { now: ResultAccount | null; before: ResultAccount | null }>();
    for (const a of current.accounts) if (lineOf(a.accountNumber) === key) merged.set(a.accountNumber, { now: a, before: priorByNumber.get(a.accountNumber) ?? null });
    for (const a of prior?.accounts ?? []) if (lineOf(a.accountNumber) === key && !merged.has(a.accountNumber)) merged.set(a.accountNumber, { now: null, before: a });
    return [...merged.entries()]
      .map(([accountNumber, v]) => ({
        accountNumber,
        name: (v.now ?? v.before)?.name ?? "",
        periodCents: sign * monthSum(v.now?.months ?? [], from, to) + 0,
        previousCents: comparable.period ? sign * monthSum(v.before?.months ?? [], from, to) + 0 : null,
        cumulativeCents: sign * monthSum(v.now?.months ?? [], 1, to) + 0,
        cumulativePreviousCents: comparable.cumulative ? sign * monthSum(v.before?.months ?? [], 1, to) + 0 : null,
      }))
      .filter((a) => a.periodCents !== 0 || a.cumulativeCents !== 0 || (a.previousCents ?? 0) !== 0 || (a.cumulativePreviousCents ?? 0) !== 0)
      .sort((a, b) => a.accountNumber - b.accountNumber);
  };

  const rows = BWA_LAYOUT.map((d): BwaRow => {
    const isSum = "of" in d;
    const keys = isSum ? d.of : [d.key];
    return {
      key: d.key,
      label: d.label,
      help: d.help,
      type: isSum ? "SUM" : "LINE",
      cost: d.sign === -1,
      period: figures(keys, d.sign, from, basePeriod, comparable.period),
      cumulative: figures(keys, d.sign, 1, baseCum, comparable.cumulative),
      accounts: isSum ? [] : accountsOf(d.key, d.sign),
    };
  }).filter((r) => r.key !== "ohne" || r.accounts.length > 0);

  const resultDef = BWA_LAYOUT[BWA_LAYOUT.length - 1] as SumDef;
  const monthlyOf = (map: Map<BwaLineKey | "ohne", number[]>): { revenueCents: number[]; resultCents: number[] } => ({
    revenueCents: Array.from({ length: 12 }, (_, i) => total(map, LEISTUNG, i + 1, i + 1)),
    resultCents: Array.from({ length: 12 }, (_, i) => total(map, resultDef.of, i + 1, i + 1)),
  });
  const partial = current.partial;
  const base = {
    year,
    period,
    periodLabel: resultPeriodLabel(period, year),
    chart,
    header: reportHeaderTexts(partial),
    comparable,
    rows,
    monthly: monthlyOf(cur),
    previousMonthly: prior === null ? null : monthlyOf(pri),
    totals: { revenueCents: basePeriod, resultCents: total(cur, resultDef.of, from, to), cumulativeRevenueCents: baseCum, cumulativeResultCents: total(cur, resultDef.of, 1, to) },
  };
  return { ...base, sentences: bwaSentences(base) };
}

const NEUTRAL_SUMS: ReadonlySet<BwaRowKey> = new Set(["neutraler_aufwand", "neutraler_ertrag"]);
const isEmpty = (f: BwaFigures): boolean => f.cents === 0 && (f.previousCents ?? 0) === 0;

/** Zeilen für Anzeige, PDF und CSV: leere Zeilen fallen weg, Summen bleiben (leere neutrale Summen nicht). */
export const visibleBwaRows = (r: Pick<BwaReport, "rows">): BwaRow[] =>
  r.rows.filter((x) => (x.type === "LINE" ? x.accounts.length > 0 : !NEUTRAL_SUMS.has(x.key) || !isEmpty(x.period) || !isEmpty(x.cumulative)));
