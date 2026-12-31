/**
 * Umsatz je Kunde und Produkt, Ausgaben je Lieferant und Kategorie für einen Zeitraum, mit dem Vorjahreszeitraum. Rein
 * lesend. Beträge netto, je Währung getrennt.
 *
 * - Umsatz: gleiche Regel wie die Umsatzreihe (`topCustomers`, `topProducts`), nach Rechnungsdatum.
 * - Lieferanten: alle Belege nach Belegdatum, gebucht oder nicht (ohne Beleg gibt es keinen Lieferanten).
 * - Kategorien: Buchungen und noch nicht gebuchte Belege (`actuals.ts`).
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { isIsoDay } from "@/lib/iso-day";
import { listHref } from "@/lib/list-query";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { col, csvTable } from "@/domain/export/csv-writer";
import { WITHOUT_CATEGORY } from "@/domain/incoming/report-filter";
import { loadExpenses, rangeWhere } from "./actuals";
import { topCustomers } from "./customers";
import { byCurrency } from "./open-items";
import { PERIOD_KINDS, reportPeriod, type ReportPeriod } from "./period";
import { loadReceipts, receiptNetCents, supplierResolver, type ReceiptRange } from "./receipts";
import { topProducts } from "./top-products";

export const BREAKDOWNS = ["customers", "products", "suppliers", "categories"] as const;
export type BreakdownBy = (typeof BREAKDOWNS)[number];
export const BREAKDOWN_SORTS = ["amount", "change", "name"] as const;
export const BREAKDOWN_PAGE_SIZE = 50;

export const breakdownQuerySchema = z.object({
  by: z.enum(BREAKDOWNS).default("customers"),
  period: z.enum(PERIOD_KINDS).default("year"),
  from: z.string().refine(isIsoDay, "Kein gültiges Datum").optional(),
  to: z.string().refine(isIsoDay, "Kein gültiges Datum").optional(),
  q: z.string().trim().max(100).default(""),
  sort: z.enum(BREAKDOWN_SORTS).default("amount"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(BREAKDOWN_PAGE_SIZE),
});
export type BreakdownQuery = Partial<z.infer<typeof breakdownQuerySchema>>;

export interface BreakdownRow {
  key: string;
  name: string;
  currency: string;
  cents: number;
  previousCents: number;
  /** Rechnungen, Belege bzw. Buchungszeilen im Zeitraum; bei Produkten null. */
  count: number | null;
  /** Verkaufte Menge in Tausendsteln, nur bei Produkten. */
  quantityMilli: number | null;
  /** Gefilterte Liste zu dieser Zeile. */
  href: string | null;
}

export interface BreakdownTotals {
  currency: string;
  cents: number;
  previousCents: number;
}

export interface Breakdown {
  by: BreakdownBy;
  period: ReportPeriod;
  rows: BreakdownRow[];
  totals: BreakdownTotals[];
  rowCount: number;
  /** Eingangsbelege ohne Datum oder Betrag: fehlen hier. */
  withoutData: number;
  /** Kategorien: ein Teil der Ausgaben kommt aus Buchungen. */
  fromLedger: boolean;
}

interface Part {
  key: string;
  name: string;
  currency: string;
  cents: number;
  count: number | null;
  quantityMilli: number | null;
}

/** Ein Zeitraum, noch ohne Vergleich. */
interface Loaded {
  parts: Part[];
  withoutData: number;
  fromLedger: boolean;
}

async function loadCustomers(orgId: string, range: ReceiptRange): Promise<Loaded> {
  const rows = await topCustomers(orgId, { range: rangeWhere(range), limit: Infinity });
  return { parts: rows.map((r) => ({ key: r.customerId, name: r.name, currency: r.currency, cents: r.netCents, count: r.invoiceCount, quantityMilli: null })), withoutData: 0, fromLedger: false };
}

async function loadProducts(orgId: string, range: ReceiptRange): Promise<Loaded> {
  const rows = await topProducts(orgId, { range: rangeWhere(range), limit: Infinity, withoutProduct: true });
  return {
    parts: rows.map((r) => ({ key: r.productId, name: r.productId === "" ? "Ohne Artikel" : r.name, currency: r.currency, cents: r.netCents, count: null, quantityMilli: r.productId === "" ? null : r.quantityMilli })),
    withoutData: 0,
    fromLedger: false,
  };
}

/** Zeilen mit gleichem Schlüssel und gleicher Währung zusammenfassen. */
function collect(parts: Iterable<Part>): Part[] {
  const map = new Map<string, Part>();
  for (const p of parts) {
    const id = `${p.currency}\u0000${p.key}`;
    const cur = map.get(id);
    if (cur === undefined) map.set(id, { ...p });
    else {
      cur.cents += p.cents;
      cur.count = (cur.count ?? 0) + (p.count ?? 0);
    }
  }
  return [...map.values()];
}

async function loadSuppliers(orgId: string, range: ReceiptRange): Promise<Loaded> {
  const [org, { receipts, withoutData }] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    loadReceipts(orgId, range),
  ]);
  const refOf = await supplierResolver(orgId, receipts.map((r) => r.row.supplierContactId));
  const parts = receipts.map((r): Part => {
    const ref = refOf(r.row.supplierContactId, r.supplier);
    return { key: ref.key, name: ref.name, currency: r.currency!, cents: receiptNetCents(r, org?.smallBusiness ?? false), count: 1, quantityMilli: null };
  });
  return { parts: collect(parts), withoutData, fromLedger: false };
}

async function loadCategories(orgId: string, range: ReceiptRange): Promise<Loaded> {
  const [{ lines, withoutData }, categories] = await Promise.all([
    loadExpenses(orgId, range),
    dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true } }),
  ]);
  const names = new Map([...SYSTEM_CATEGORIES, ...categories].map((c) => [c.key, c.name]));
  const parts = lines.map((l): Part => {
    const ref =
      l.categoryKey !== null ? { key: l.categoryKey, name: names.get(l.categoryKey) ?? l.categoryKey }
      : l.account !== null ? { key: `konto:${l.account.number}`, name: l.account.name }
      : { key: WITHOUT_CATEGORY, name: "Ohne Kategorie" };
    return { ...ref, currency: l.currency, cents: l.cents, count: 1, quantityMilli: null };
  });
  return { parts: collect(parts), withoutData, fromLedger: lines.some((l) => l.account !== null) };
}

const LOADERS: Readonly<Record<BreakdownBy, (orgId: string, range: ReceiptRange) => Promise<Loaded>>> = {
  customers: loadCustomers, products: loadProducts, suppliers: loadSuppliers, categories: loadCategories,
};

function hrefFor(by: BreakdownBy, r: { key: string; name: string; currency: string }, p: ReportPeriod): string | null {
  switch (by) {
    case "customers":
      return listHref("/rechnungen", { customerId: r.key, from: p.fromDay, to: p.toDay });
    case "products":
      return r.key === "" ? null : listHref("/rechnungen", { productId: r.key, from: p.fromDay, to: p.toDay });
    case "suppliers":
      return r.key === "none" ? null : listHref("/eingang", { ...(r.key.startsWith("name:") ? { q: r.name } : { kontakt: r.key }), von: p.fromDay, bis: p.toDay });
    case "categories":
      return r.key.startsWith("konto:") ? listHref("/buchhaltung/journal", { year: p.fromDay.slice(0, 4) }) : listHref("/eingang", { kategorie: r.key, von: p.fromDay, bis: p.toDay });
  }
}

async function allRows(orgId: string, raw: BreakdownQuery, now: Date): Promise<Omit<Breakdown, "rowCount">> {
  const query = breakdownQuerySchema.parse(raw);
  const period = reportPeriod(query.period, query.from, query.to, berlinDateKey(now));
  const load = LOADERS[query.by];
  const [current, previous] = await Promise.all([load(orgId, period), load(orgId, period.previous)]);
  const map = new Map<string, BreakdownRow>();
  for (const p of current.parts) map.set(`${p.currency}\u0000${p.key}`, { ...p, previousCents: 0, href: hrefFor(query.by, p, period) });
  for (const p of previous.parts) {
    const id = `${p.currency}\u0000${p.key}`;
    const cur = map.get(id);
    // Nur im Vorjahr: bleibt sichtbar, sonst passt die Vergleichssumme nicht.
    if (cur === undefined) map.set(id, { ...p, cents: 0, previousCents: p.cents, count: p.count === null ? null : 0, quantityMilli: p.quantityMilli === null ? null : 0, href: null });
    else cur.previousCents = p.cents;
  }
  const needle = query.q.toLowerCase();
  const rows = [...map.values()].filter((r) => needle === "" || r.name.toLowerCase().includes(needle));
  const change = (r: BreakdownRow): number => Math.abs(r.cents - r.previousCents);
  rows.sort(
    (a, b) =>
      byCurrency(a, b) ||
      (query.sort === "name" ? 0 : query.sort === "change" ? change(b) - change(a) : b.cents - a.cents || b.previousCents - a.previousCents) ||
      a.name.localeCompare(b.name, "de") || a.key.localeCompare(b.key),
  );
  const totals = new Map<string, BreakdownTotals>();
  for (const r of rows) {
    const t = totals.get(r.currency) ?? { currency: r.currency, cents: 0, previousCents: 0 };
    t.cents += r.cents;
    t.previousCents += r.previousCents;
    totals.set(r.currency, t);
  }
  return { by: query.by, period, rows, totals: [...totals.values()], withoutData: current.withoutData, fromLedger: current.fromLedger || previous.fromLedger };
}

export async function breakdown(orgId: string, raw: BreakdownQuery = {}, now: Date = new Date()): Promise<Breakdown> {
  const { offset, limit } = breakdownQuerySchema.parse(raw);
  const all = await allRows(orgId, raw, now);
  return { ...all, rows: all.rows.slice(offset, offset + limit), rowCount: all.rows.length };
}

const NAME_HEADER: Readonly<Record<BreakdownBy, string>> = { customers: "Kunde", products: "Artikel", suppliers: "Lieferant", categories: "Kategorie" };

export async function breakdownCsv(orgId: string, raw: BreakdownQuery, now: Date = new Date()): Promise<{ csv: string; by: BreakdownBy; period: ReportPeriod }> {
  const all = await allRows(orgId, raw, now);
  const products = all.by === "products";
  const csv = csvTable<BreakdownRow>(
    [
      col(NAME_HEADER[all.by], "text", (r) => r.name),
      products ? col("Menge", "milli", (r) => r.quantityMilli) : col("Anzahl", "int", (r) => r.count),
      col("Währung", "text", (r) => r.currency),
      col(`Netto ${all.period.fromDay} bis ${all.period.toDay}`, "cents", (r) => r.cents),
      col(`Netto ${all.period.previous.fromDay} bis ${all.period.previous.toDay}`, "cents", (r) => r.previousCents),
      col("Unterschied", "cents", (r) => r.cents - r.previousCents),
    ],
    all.rows,
  );
  return { csv, by: all.by, period: all.period };
}
