/**
 * Dateien zur OSS-Meldung.
 *
 * `ossPortalCsv`: Importdatei für die EU-Regelung im Portal des BZSt, genau nach der Importhilfe (Version 2.0, Quelle in
 * COMPLIANCE.md § 10): erste Zeile `#v2.0`, UTF-8, Komma, Dezimalpunkt mit zwei Stellen, keine leeren Zeilen.
 *   1,<Land>                                    jedes Land genau einmal, auch wenn es nur in einer Berichtigung vorkommt
 *   2,<Land>,STANDARD|REDUCED,<Satz>,<Netto>,<Steuer>   sonstige Leistungen aus Deutschland
 *   3,<Land>,STANDARD|REDUCED,<Satz>,<Netto>,<Steuer>   Lieferungen aus Deutschland
 *   6,<Land>,<Jahr>,<Quartal>,<bisherige Steuer>,<neue Steuer>   Berichtigung eines früheren Zeitraums
 * Die Satzarten 4 und 5 (Leistungen und Warenversand aus anderen EU-Ländern) kennt dieses Programm nicht.
 *
 * `ossOverviewCsv`: eigene Übersicht für Tabellenprogramme, keine amtliche Datei.
 */
import { col, csvTable } from "@/domain/export/csv-writer";
import { countryName } from "@/lib/countries";
import { InvalidOperationError } from "@/domain/errors";
import { OSS_KIND_LABEL } from "./classify";
import type { OssReport } from "./report";

const MAX_LINES = 6000;

/** Ländercode der Importhilfe: Griechenland heißt dort EL. */
const portalCountry = (code: string): string => {
  const c = code === "GR" ? "EL" : code;
  if (!/^[A-Z]{2}$/.test(c)) throw new InvalidOperationError("Ein Land der Meldung ist unbekannt. Bitte gib die Meldung im Portal von Hand ein.");
  return c;
};

/** Ganze Cent bzw. Basispunkte als Zahl mit Punkt und genau zwei Stellen. */
const two = (n: number): string => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;

/** Grund, warum es keine Importdatei gibt, oder null. */
export function ossPortalBlock(r: OssReport): string | null {
  if (!r.ended) return "Die Datei für das Portal gibt es erst nach dem Ende des Quartals.";
  if (r.undecided.length > 0) return "Bitte bestätige zuerst die Steuer der offenen Rechnungen.";
  if (r.nil) return "Für eine Nullmeldung brauchst du keine Datei. Wähle sie direkt im Portal aus.";
  if (r.rows.some((x) => x.netCents <= 0 || x.taxCents <= 0) || r.corrections.some((c) => c.beforeTaxCents < 0 || c.afterTaxCents < 0)) {
    return "Die Meldung enthält Beträge, die das Portal nicht einlesen kann. Bitte trage die Zahlen von Hand ein.";
  }
  return null;
}

export function ossPortalCsv(r: OssReport): string {
  const block = ossPortalBlock(r);
  if (block !== null) throw new InvalidOperationError(block);
  const countries = [...new Set([...r.rows, ...r.corrections].map((x) => portalCountry(x.countryCode)))].sort();
  const lines = [
    ...countries.map((c) => `1,${c}`),
    ...(["SERVICE", "GOODS"] as const).flatMap((kind) =>
      r.rows.filter((x) => x.kind === kind).map((x) => [kind === "SERVICE" ? "2" : "3", portalCountry(x.countryCode), x.rateType, two(x.rateBasisPoints), two(x.netCents), two(x.taxCents)].join(",")),
    ),
    ...r.corrections.map((c) => ["6", portalCountry(c.countryCode), c.year, c.quarter, two(c.beforeTaxCents), two(c.afterTaxCents)].join(",")),
  ];
  if (lines.length > MAX_LINES) throw new InvalidOperationError("Die Meldung hat zu viele Zeilen für das Portal. Bitte trage die Zahlen von Hand ein.");
  return ["#v2.0", ...lines].join("\n");
}

interface OverviewRow {
  art: string;
  country: string | null;
  period: string | null;
  kind: string | null;
  rate: string | null;
  net: number | null;
  tax: number | null;
  before: number | null;
  after: number | null;
  note: string | null;
}

const row = (r: Partial<OverviewRow> & { art: string }): OverviewRow => ({ country: null, period: null, kind: null, rate: null, net: null, tax: null, before: null, after: null, note: null, ...r });

/** Übersicht zum Nachrechnen und für die Steuerberatung (Semikolon, deutsche Zahlen). */
export function ossOverviewCsv(r: OssReport): string {
  const period = `${r.year} Q${r.quarter}`;
  const rows: OverviewRow[] = [
    ...r.rows.map((x) =>
      row({ art: "Umsatz", country: countryName(x.countryCode), period, kind: OSS_KIND_LABEL[x.kind], rate: `${String(x.rateBasisPoints / 100).replace(".", ",")} %`, net: x.netCents, tax: x.taxCents }),
    ),
    ...r.corrections.map((c) => row({ art: "Berichtigung", country: countryName(c.countryCode), period: `${c.year} Q${c.quarter}`, tax: c.diffTaxCents, before: c.beforeTaxCents, after: c.afterTaxCents })),
    ...r.balances.map((b) => row({ art: "Summe je Land", country: countryName(b.countryCode), period, tax: b.taxCents })),
    row({ art: "Zu zahlen", period, tax: r.payableCents }),
    ...r.notices.map((n) => row({ art: "Hinweis", note: n.text })),
  ];
  return csvTable<OverviewRow>(
    [
      col("Zeile", "text", (x) => x.art),
      col("Land", "text", (x) => x.country),
      col("Zeitraum", "text", (x) => x.period),
      col("Art", "text", (x) => x.kind),
      col("Steuersatz", "text", (x) => x.rate),
      col("Netto", "cents", (x) => x.net),
      col("Steuer", "cents", (x) => x.tax),
      col("Steuer bisher", "cents", (x) => x.before),
      col("Steuer neu", "cents", (x) => x.after),
      col("Hinweis", "text", (x) => x.note),
    ],
    rows,
  );
}
