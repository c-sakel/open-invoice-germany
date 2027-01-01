/**
 * WooCommerce ueber die REST-API v3 (nur lesend, Anmeldung mit Kundenschluessel per HTTPS Basic).
 * https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/
 *
 * Zeilen stehen dort schon nach Rabatt: `total` netto, `total_tax` Steuer. Der Satz kommt aus `tax_lines.rate_percent`, sonst aus den
 * Summen je `rate_id`. Erstattungen stehen in der Bestellung nur mit Summe; die Aufteilung liefert ein zweiter Abruf.
 */
import { z } from "zod";
import { countryOf, cut, rateFromAmounts, toCents, toIso } from "./amounts";
import { shopPaymentMethod } from "./payment-method";
import { shopJson } from "./transport";
import { ShopError, type ShopAccess, type ShopAdapter, type ShopAddress, type ShopFlag, type ShopLine, type ShopOrderData, type ShopProduct, type ShopRefundData } from "./types";

const PAGE = 50;
const amount = z.union([z.string(), z.number()]).nullish();
const str = z.string().nullish();
const taxes = z.array(z.object({ id: z.union([z.string(), z.number()]), total: amount })).catch([]);

const address = z.object({ first_name: str, last_name: str, company: str, address_1: str, address_2: str, city: str, postcode: str, country: str, email: str }).partial().nullish();
const meta = z.array(z.object({ key: z.string(), value: z.unknown() }).loose()).catch([]);
const line = z.object({ id: z.number(), meta_data: meta, name: str, quantity: z.number().nullish(), sku: str, total: amount, total_tax: amount, taxes }).loose();
const other = z.object({ id: z.number(), name: str, method_title: str, total: amount, total_tax: amount, taxes }).loose();
const refundRow = z.object({ id: z.number(), total: amount }).loose();
const orderRow = z
  .object({
    id: z.number(), number: z.union([z.string(), z.number()]).nullish(), status: z.string(), currency: z.string(), date_created_gmt: str, date_modified_gmt: str, date_paid_gmt: str,
    total: amount, total_tax: amount, billing: address, shipping: address, payment_method: str, payment_method_title: str, transaction_id: str,
    meta_data: meta,
    line_items: z.array(line), shipping_lines: z.array(other).catch([]), fee_lines: z.array(other).catch([]),
    tax_lines: z.array(z.object({ rate_id: z.union([z.string(), z.number()]), rate_percent: z.number().nullish() }).loose()).catch([]),
    refunds: z.array(refundRow).catch([]),
  })
  .loose();
type OrderRow = z.infer<typeof orderRow>;

const refundDetail = z
  .object({
    id: z.number(), date_created_gmt: str, amount, line_items: z.array(line).catch([]), shipping_lines: z.array(other).catch([]), fee_lines: z.array(other).catch([]),
    meta_data: meta,
  })
  .loose();
type RefundDetail = z.infer<typeof refundDetail>;

/** USt-IdNr. ist kein Kernfeld; diese Namen benutzen gaengige Erweiterungen. */
const VAT_KEYS = ["_billing_vat_number", "_vat_number", "_billing_vat_id", "billing_vat_id", "_billing_vat", "billing_vat", "_billing_eu_vat_number", "vat_number"];
/** Gebuehr des Zahlungsdienstes, soweit die Erweiterung sie als Zahl ablegt. */
const FEE_KEYS = ["_stripe_fee", "_paypal_transaction_fee", "PayPal Transaction Fee"];

function metaText(meta: readonly { key: string; value?: unknown }[], keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = meta.find((m) => m.key === k)?.value;
    const t = typeof v === "number" ? String(v) : cut(v, 60);
    if (t !== null && t !== "") return t;
  }
  return null;
}

function addressOf(a: z.infer<typeof address>): ShopAddress {
  return {
    company: cut(a?.company, 200), name: cut([a?.first_name, a?.last_name].filter(Boolean).join(" "), 200), line1: cut(a?.address_1, 200), line2: cut(a?.address_2, 200),
    postalCode: cut(a?.postcode, 30), city: cut(a?.city, 120), country: countryOf(a?.country),
  };
}

type Rates = ReadonlyMap<string, number>;

/** Satz je `rate_id`: aus der Angabe des Shops, sonst aus der Summe aller Zeilen mit genau diesem Satz. */
function ratesOf(o: OrderRow): Rates {
  const sums = new Map<string, { net: number; tax: number }>();
  for (const l of [...o.line_items, ...o.shipping_lines, ...o.fee_lines]) {
    const used = l.taxes.filter((t) => toCents(t.total) !== 0);
    if (used.length !== 1) continue;
    const id = String(used[0]!.id);
    const s = sums.get(id) ?? { net: 0, tax: 0 };
    sums.set(id, { net: s.net + toCents(l.total), tax: s.tax + toCents(used[0]!.total) });
  }
  const out = new Map<string, number>();
  for (const t of o.tax_lines) if (t.rate_percent != null && t.rate_percent > 0) out.set(String(t.rate_id), t.rate_percent);
  for (const [id, s] of sums) {
    const rate = out.has(id) ? null : rateFromAmounts(s.net, s.tax);
    if (rate !== null) out.set(id, rate);
  }
  return out;
}

function rateOf(l: { taxes: z.infer<typeof taxes>; total?: unknown; total_tax?: unknown }, rates: Rates): number | null {
  const tax = toCents(l.total_tax);
  if (tax === 0) return 0;
  const used = l.taxes.filter((t) => toCents(t.total) !== 0);
  if (used.length === 1) return rates.get(String(used[0]!.id)) ?? rateFromAmounts(toCents(l.total), tax);
  return used.length === 0 ? rateFromAmounts(toCents(l.total), tax) : null;
}

const PHASE: Readonly<Record<string, ShopOrderData["phase"]>> = { processing: "READY", completed: "READY", refunded: "READY", cancelled: "CANCELLED", failed: "CANCELLED", trash: "CANCELLED" };

function linesOf(o: OrderRow, rates: Rates): ShopLine[] {
  const out: ShopLine[] = o.line_items.map((l) => ({
    kind: toCents(l.total) < 0 ? "DISCOUNT" : "ITEM", ref: String(l.id), sku: cut(l.sku, 100), title: cut(l.name, 500) ?? "Artikel", quantityMilli: Math.max(1, Math.round((l.quantity ?? 1) * 1000)),
    netCents: toCents(l.total), taxCents: toCents(l.total_tax), taxRate: rateOf(l, rates),
  }));
  for (const l of o.shipping_lines) {
    if (toCents(l.total) === 0 && toCents(l.total_tax) === 0) continue;
    out.push({ kind: "SHIPPING", ref: String(l.id), sku: null, title: `Versand${cut(l.method_title, 200) ? ` (${cut(l.method_title, 200)})` : ""}`, quantityMilli: 1000, netCents: toCents(l.total), taxCents: toCents(l.total_tax), taxRate: rateOf(l, rates) });
  }
  for (const l of o.fee_lines) {
    const net = toCents(l.total);
    if (net === 0) continue;
    out.push({ kind: net < 0 ? "DISCOUNT" : "FEE", ref: String(l.id), sku: null, title: cut(l.name, 500) ?? (net < 0 ? "Rabatt" : "Gebühr"), quantityMilli: 1000, netCents: net, taxCents: toCents(l.total_tax), taxRate: rateOf(l, rates) });
  }
  return out;
}

function refundOf(r: RefundDetail, rates: Rates): ShopRefundData {
  const parts = new Map<number, { taxRate: number; netCents: number; taxCents: number }>();
  let unclear = false;
  for (const l of [...r.line_items, ...r.shipping_lines, ...r.fee_lines]) {
    const netCents = Math.abs(toCents(l.total));
    const taxCents = Math.abs(toCents(l.total_tax));
    if (netCents === 0 && taxCents === 0) continue;
    const rate = rateOf(l, rates);
    if (rate === null) {
      unclear = true;
      continue;
    }
    const p = parts.get(rate) ?? { taxRate: rate, netCents: 0, taxCents: 0 };
    parts.set(rate, { taxRate: rate, netCents: p.netCents + netCents, taxCents: p.taxCents + taxCents });
  }
  const grossCents = Math.abs(toCents(r.amount));
  const list = [...parts.values()];
  // Nur ein Betrag ohne Positionen: Die Aufteilung nach Steuersatz steht dann nirgends.
  const sum = list.reduce((s, p) => s + p.netCents + p.taxCents, 0);
  return {
    externalId: String(r.id), refundedAt: toIso(r.date_created_gmt) ?? new Date(0).toISOString(), grossCents, parts: sum === grossCents && !unclear ? list : [],
    items: r.line_items.flatMap((l) => {
      const ref = metaText(l.meta_data, ["_refunded_item_id"]);
      const quantityMilli = Math.abs(Math.round((l.quantity ?? 0) * 1000));
      return ref !== null && quantityMilli > 0 ? [{ ref, quantityMilli }] : [];
    }),
    flags: [],
  };
}

export function wooOrder(raw: unknown, refundsRaw: unknown = []): ShopOrderData {
  const parsed = orderRow.safeParse(raw);
  const refunds = z.array(refundDetail).safeParse(refundsRaw);
  if (!parsed.success || !refunds.success) throw new ShopError("ANSWER_INVALID");
  const o = parsed.data;
  const rates = ratesOf(o);
  const lines = linesOf(o, rates);
  const grossCents = toCents(o.total);
  const taxCents = toCents(o.total_tax);
  const pay = shopPaymentMethod(o.payment_method, o.payment_method_title);
  const paidAt = toIso(o.date_paid_gmt);
  const fee = metaText(o.meta_data, FEE_KEYS);
  const flags: ShopFlag[] = lines.some((l) => l.taxRate === null) ? ["TAX_UNCLEAR"] : [];
  const shipping = addressOf(o.shipping);
  return {
    externalId: String(o.id), number: cut(String(o.number ?? o.id), 100) ?? String(o.id), orderedAt: toIso(o.date_created_gmt) ?? new Date(0).toISOString(), updatedAt: toIso(o.date_modified_gmt),
    // „processing“ heisst bei Rechnung und Nachnahme: bestaetigt, aber noch nicht bezahlt.
    paidAt: pay.direct && pay.method === "CASH" && o.status !== "completed" ? null : paidAt,
    phase: PHASE[o.status] ?? "WAITING", status: o.status.slice(0, 60), currency: o.currency.toUpperCase(),
    buyer: { email: cut(o.billing?.email, 254), vatId: metaText(o.meta_data, VAT_KEYS)?.replace(/\s+/g, "").slice(0, 30) ?? null, billing: addressOf(o.billing), shipping: shipping.country === null ? null : shipping },
    lines, netCents: grossCents - taxCents, taxCents, grossCents,
    payment: { label: cut(o.payment_method_title, 100) ?? cut(o.payment_method, 100), method: pay.method, transactionId: cut(o.transaction_id, 200), feeCents: fee !== null && /^-?\d+(\.\d+)?$/.test(fee) ? Math.abs(toCents(fee)) : null },
    marketplace: null, refunds: refunds.data.map((r) => refundOf(r, rates)), flags,
  };
}

function get(a: ShopAccess, path: string, params: Record<string, string | number>): ReturnType<typeof shopJson> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]));
  const auth = Buffer.from(`${a.secrets.key ?? ""}:${a.secrets.secret ?? ""}`, "utf8").toString("base64");
  return shopJson(a.http, { url: `https://${a.host}${a.basePath}/wp-json/wc/v3/${path}?${q}`, method: "GET", headers: { Authorization: `Basic ${auth}` } });
}

async function withRefunds(a: ShopAccess, rows: unknown): Promise<ShopOrderData[]> {
  const list = z.array(z.object({ id: z.number(), refunds: z.array(refundRow).catch([]) }).loose()).safeParse(rows);
  if (!list.success) throw new ShopError("ANSWER_INVALID");
  const out: ShopOrderData[] = [];
  for (const o of list.data) out.push(wooOrder(o, o.refunds.length === 0 ? [] : (await get(a, `orders/${o.id}/refunds`, { per_page: 100 })).data));
  return out;
}

const productRow = z.object({ sku: str, name: str, price: amount, regular_price: amount, global_unique_id: str, type: str }).loose();

export const woocommerce: ShopAdapter = {
  async test(a) {
    const { data } = await get(a, "orders", { per_page: 1 });
    if (!Array.isArray(data)) throw new ShopError("NOT_A_SHOP");
    return { name: null };
  },
  async latest(a, count) {
    return withRefunds(a, (await get(a, "orders", { per_page: count, orderby: "date", order: "desc" })).data);
  },
  async changed(a, since, cursor) {
    const page = cursor === null ? 1 : Number(cursor);
    const { data, headers } = await get(a, "orders", { per_page: PAGE, page, orderby: "modified", order: "asc", modified_after: since.toISOString().slice(0, 19), dates_are_gmt: "true" });
    const items = await withRefunds(a, data);
    const pages = Number(headers["x-wp-totalpages"]);
    const more = Number.isInteger(pages) ? page < pages : items.length === PAGE;
    return { items, next: more ? String(page + 1) : null };
  },
  async products(a, cursor) {
    const page = cursor === null ? 1 : Number(cursor);
    const { data } = await get(a, "products", { per_page: PAGE, page, status: "publish", orderby: "id", order: "asc" });
    const rows = z.array(productRow).safeParse(data);
    if (!rows.success) throw new ShopError("ANSWER_INVALID");
    const items = rows.data.flatMap((p): ShopProduct[] => {
      const sku = cut(p.sku, 100);
      const title = cut(p.name, 500);
      // Ob Preise brutto gepflegt sind, steht nicht am Artikel; ueblich im deutschen Shop ist brutto.
      return sku === null || title === null ? [] : [{ sku, title, priceCents: toCents(p.regular_price || p.price), priceIncludesTax: true, taxRate: null, gtin: cut(p.global_unique_id, 14) }];
    });
    return { items, next: rows.data.length === PAGE ? String(page + 1) : null };
  },
};
