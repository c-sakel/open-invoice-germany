/**
 * Baustein fuer die Tabellen des Pruefer-Exports: eine Tabelle nennt ihre Abfrage (seitenweise) und je Spalte Name, Art und
 * Wert. Formatierung, Kopfzeile und Beschreibung in `index.xml` folgen daraus. Jede Abfrage begrenzt selbst auf die Firma.
 */
import { formatTaxRate } from "@/lib/tax-rate";
import { formatRate } from "@/domain/fx/decimal";
import { formatCentsDe, formatMilliCentsDe, formatMilliDe, type CsvColumn, type CsvColumnType, type CsvValue } from "../export-csv";
import { d, isoDayDe, ts, yn, type Window } from "../export-format";

export interface TableRef {
  /** Spalten dieser Tabelle, die auf den Schluessel der Zieltabelle zeigen. */
  columns: readonly string[];
  /** Dateiname der Zieltabelle. */
  file: string;
  /** Schluesselspalten der Zieltabelle in derselben Reihenfolge, falls sie anders heissen. */
  to?: readonly string[];
}

export interface TableDef {
  file: string;
  name: string;
  description: string;
  columns: readonly CsvColumn[];
  /** Zahl der fuehrenden Spalten, die eine Zeile eindeutig benennen (fehlt: kein Schluessel). */
  key?: number;
  refs?: readonly TableRef[];
}

export interface TableContext {
  orgId: string;
  /** Zeitraum als Berliner Kalendertage. */
  window: Window;
  /** Derselbe Zeitraum als `JJJJ-MM-TT`. */
  fromDay: string;
  toDay: string;
  /** Kalenderjahre, die der Zeitraum beruehrt. */
  years: readonly number[];
}

export interface ExportTable extends TableDef {
  rows(ctx: TableContext): AsyncGenerator<CsvValue[]>;
}

type Raw = string | number | boolean | Date | null | undefined;

/**
 * Art einer Spalte: `amount` Cent, `amount5` tausendstel Cent, `quantity` tausendstel Einheit, `rate` Steuersatz in Prozent,
 * `date` Zeitpunkt als Berliner Tag, `day` Text `JJJJ-MM-TT` als Tag, `datetime` Zeitpunkt in UTC, `bool` ja/nein,
 * `fx` Kurs in Mikro-Einheiten je Euro, `percent` Basispunkte als Prozent.
 */
type Kind = "text" | "int" | "amount" | "amount5" | "quantity" | "rate" | "date" | "day" | "datetime" | "bool" | "fx" | "percent";

type Column<R> = readonly [name: string, kind: Kind, value: (keyof R & string) | ((row: R) => Raw)];

const TYPE: Record<Kind, CsvColumnType> = {
  text: "text", int: "int", amount: "amount", amount5: "amount5", quantity: "quantity", rate: "rate", date: "date", day: "date", datetime: "datetime", bool: "text", fx: "text", percent: "rate",
};

function format(kind: Kind, v: Raw): CsvValue {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return kind === "datetime" ? ts(v) : d(v);
  if (typeof v === "boolean") return yn(v);
  if (typeof v === "string") return kind === "day" ? isoDayDe(v) : v;
  switch (kind) {
    case "amount":
    case "percent": // Basispunkte sind hundertstel Prozent, also dieselbe Schreibweise wie Cent
      return formatCentsDe(v);
    case "amount5":
      return formatMilliCentsDe(v);
    case "quantity":
      return formatMilliDe(v);
    case "rate":
      return formatTaxRate(v);
    case "fx":
      return formatRate(v, "de-DE");
    default:
      return v;
  }
}

interface Spec<R> extends Omit<TableDef, "columns"> {
  /** Liefert die Zeilen seitenweise, siehe `paged`. */
  source: (ctx: TableContext) => AsyncIterable<R[]> | Promise<R[]>;
  cols: readonly Column<R>[];
}

export function exportTable<R>(spec: Spec<R>): ExportTable {
  const { source, cols, ...def } = spec;
  return {
    ...def,
    columns: cols.map(([name, kind]) => ({ name, type: TYPE[kind] })),
    async *rows(ctx) {
      const found = source(ctx);
      for await (const page of found instanceof Promise ? [await found] : found) {
        for (const row of page) yield cols.map(([, kind, value]) => format(kind, typeof value === "function" ? value(row) : (row[value] as Raw)));
      }
    },
  };
}

export const TABLE_PAGE = 500;

/** Teil einer Abfrage, der eine Seite beschreibt (Fortsetzung ueber die Id der letzten Zeile). */
export interface PageArgs {
  take: number;
  cursor?: { id: string };
  skip?: number;
}

/** Liest seitenweise ueber die Id: der Speicher bleibt unabhaengig von der Zahl der Zeilen flach. Die Abfrage sortiert am Ende nach `id`. */
export async function* paged<R extends { id: string }>(load: (page: PageArgs) => Promise<R[]>, take: number = TABLE_PAGE): AsyncGenerator<R[]> {
  let last: string | undefined;
  for (;;) {
    const page = await load({ take, ...(last === undefined ? {} : { cursor: { id: last }, skip: 1 }) });
    if (page.length === 0) return;
    yield page;
    if (page.length < take) return;
    last = page[page.length - 1].id;
  }
}

/** Wie `paged`, fuer Tabellen mit fortlaufender Nummer als Id. */
export async function* pagedByNumber<R extends { id: number }>(load: (after: number, take: number) => Promise<R[]>, take: number = TABLE_PAGE): AsyncGenerator<R[]> {
  for (let after = 0; ; ) {
    const page = await load(after, take);
    if (page.length > 0) yield page;
    if (page.length < take) return;
    after = page[page.length - 1].id;
  }
}
