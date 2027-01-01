/**
 * Shopify ueber die Admin-API (GraphQL, nur lesend) mit einer eigenen App: Client-ID und Client-Secret ergeben ein Token fuer 24 Stunden.
 * https://shopify.dev/docs/apps/build/dev-dashboard/get-api-access-tokens , alte Token (`shpat_…`) gelten weiter.
 *
 * Betraege in der Waehrung des Shops (`shopMoney`). Zeilenbetrag = Einzelpreis mal Menge minus zugeordnete Rabatte; ob er die Steuer
 * enthaelt, sagt `taxesIncluded`. Eine Seite ist klein, weil Shopify nach Groesse der Abfrage begrenzt.
 */
import { z } from "zod";
import { countryOf, cut, rateFromAmounts, toCents, toIso } from "./amounts";
import { shopPaymentMethod } from "./payment-method";
import { shopJson } from "./transport";
import { ShopError, type ShopAccess, type ShopAdapter, type ShopAddress, type ShopFlag, type ShopLine, type ShopOrderData, type ShopProduct, type ShopRefundData } from "./types";

/** Stabil bis 16. Oktober 2027: https://shopify.dev/docs/api/usage/versioning */
export const SHOPIFY_API_VERSION = "2026-10";
const PAGE = 5;
const LINES = 50;

const MONEY = "{ shopMoney { amount } }";
const TAX = `taxLines { ratePercentage channelLiable priceSet ${MONEY} }`;
const ADDRESS = "{ company name address1 address2 zip city countryCodeV2 }";
const LINE = `id title variantTitle sku quantity isGiftCard originalUnitPriceSet ${MONEY} discountAllocations { allocatedAmountSet ${MONEY} } ${TAX}`;
const ORDER = `
  id name createdAt updatedAt cancelledAt test taxesIncluded currencyCode displayFinancialStatus displayFulfillmentStatus sourceName email
  customAttributes { key value }
  billingAddress ${ADDRESS} shippingAddress ${ADDRESS}
  totalPriceSet ${MONEY} totalTaxSet ${MONEY} paymentGatewayNames
  lineItems(first: ${LINES}) { nodes { ${LINE} } pageInfo { hasNextPage endCursor } }
  shippingLines(first: 5) { nodes { id title isRemoved discountedPriceSet ${MONEY} ${TAX} } }
  refunds(first: 20) { id }
  transactions(first: 10) { kind status gateway formattedGateway paymentId processedAt fees { amount { amount } taxAmount { amount } } }`;
const REFUND = `query($id: ID!) { refund(id: $id) { id createdAt totalRefundedSet ${MONEY}
  refundLineItems(first: 100) { nodes { quantity subtotalSet ${MONEY} totalTaxSet ${MONEY} lineItem { id ${TAX} } } pageInfo { hasNextPage } }
  refundShippingLines(first: 10) { nodes { subtotalAmountSet ${MONEY} taxAmountSet ${MONEY} shippingLine { ${TAX} } } } } }`;

const str = z.string().nullish();
const money = z.object({ shopMoney: z.object({ amount: z.union([z.string(), z.number()]) }) }).nullish();
const taxLines = z.array(z.object({ ratePercentage: z.number().nullish(), channelLiable: z.boolean().nullish(), priceSet: money })).nullish();
const address = z.object({ company: str, name: str, address1: str, address2: str, zip: str, city: str, countryCodeV2: str }).nullish();
const lineRow = z.object({
  id: z.string(), title: str, variantTitle: str, sku: str, quantity: z.number().int(), isGiftCard: z.boolean().nullish(), originalUnitPriceSet: money,
  discountAllocations: z.array(z.object({ allocatedAmountSet: money })).nullish(), taxLines,
});
const moneyAmount = z.object({ amount: z.union([z.string(), z.number()]) }).nullish();
const orderRow = z.object({
  id: z.string(), name: z.string(), createdAt: str, updatedAt: str, cancelledAt: str, test: z.boolean().nullish(), taxesIncluded: z.boolean(), currencyCode: z.string(),
  displayFinancialStatus: str, displayFulfillmentStatus: str, sourceName: str, email: str, customAttributes: z.array(z.object({ key: z.string(), value: str })).nullish(),
  billingAddress: address, shippingAddress: address, totalPriceSet: money, totalTaxSet: money, paymentGatewayNames: z.array(z.string()).nullish(),
  lineItems: z.object({ nodes: z.array(lineRow), pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: str }) }),
  shippingLines: z.object({ nodes: z.array(z.object({ id: str, title: str, isRemoved: z.boolean().nullish(), discountedPriceSet: money, taxLines })) }).nullish(),
  refunds: z.array(z.object({ id: z.string() })).nullish(),
  transactions: z.array(z.object({ kind: str, status: str, gateway: str, formattedGateway: str, paymentId: str, processedAt: str, fees: z.array(z.object({ amount: moneyAmount, taxAmount: moneyAmount })).nullish() })).nullish(),
});
type OrderRow = z.infer<typeof orderRow>;
type LineRow = z.infer<typeof lineRow>;
const refundRow = z.object({
  id: z.string(), createdAt: str, totalRefundedSet: money,
  refundLineItems: z.object({ nodes: z.array(z.object({ quantity: z.number().int(), subtotalSet: money, totalTaxSet: money, lineItem: z.object({ id: z.string(), taxLines }).nullish() })), pageInfo: z.object({ hasNextPage: z.boolean() }) }),
  refundShippingLines: z.object({ nodes: z.array(z.object({ subtotalAmountSet: money, taxAmountSet: money, shippingLine: z.object({ taxLines }).nullish() })) }).nullish(),
});

const shopCents = (m: z.infer<typeof money>): number => toCents(m?.shopMoney.amount ?? 0);
const gid = (id: string): string => id.split("/").pop() ?? id;

function addressOf(a: z.infer<typeof address>): ShopAddress {
  return { company: cut(a?.company, 200), name: cut(a?.name, 200), line1: cut(a?.address1, 200), line2: cut(a?.address2, 200), postalCode: cut(a?.zip, 30), city: cut(a?.city, 120), country: countryOf(a?.countryCodeV2) };
}

/** Steuer und Satz einer Zeile; zwei Steuerzeilen mit Betrag sind nicht eindeutig. */
function taxOfLine(list: z.infer<typeof taxLines>, amountCents: number, included: boolean): { netCents: number; taxCents: number; taxRate: number | null; liable: boolean } {
  const used = (list ?? []).filter((t) => shopCents(t.priceSet) !== 0);
  const taxCents = used.reduce((s, t) => s + shopCents(t.priceSet), 0);
  const netCents = included ? amountCents - taxCents : amountCents;
  const taxRate = used.length === 0 ? 0 : used.length > 1 ? null : (used[0]!.ratePercentage ?? rateFromAmounts(netCents, taxCents));
  return { netCents, taxCents, taxRate, liable: used.some((t) => t.channelLiable === true) };
}

function phaseOf(o: OrderRow): ShopOrderData["phase"] {
  if (o.cancelledAt || o.displayFinancialStatus === "VOIDED") return "CANCELLED";
  if (["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(o.displayFinancialStatus ?? "")) return "READY";
  // Kauf auf Rechnung: verschickt, aber noch nicht bezahlt.
  return o.displayFulfillmentStatus === "FULFILLED" ? "READY" : "WAITING";
}

export function shopifyRefund(raw: unknown, included: boolean): ShopRefundData {
  const parsed = refundRow.safeParse(raw);
  if (!parsed.success) throw new ShopError("ANSWER_INVALID");
  const r = parsed.data;
  const grossCents = shopCents(r.totalRefundedSet);
  const rows = [
    ...r.refundLineItems.nodes.map((l) => ({ amount: shopCents(l.subtotalSet), tax: shopCents(l.totalTaxSet), taxLines: l.lineItem?.taxLines })),
    ...(r.refundShippingLines?.nodes ?? []).map((l) => ({ amount: shopCents(l.subtotalAmountSet), tax: shopCents(l.taxAmountSet), taxLines: l.shippingLine?.taxLines })),
  ].filter((x) => x.amount !== 0);
  const amount = rows.reduce((s, x) => s + x.amount, 0);
  const tax = rows.reduce((s, x) => s + x.tax, 0);
  // Ob der Betrag die Steuer enthaelt, steht nicht in der Doku: Es gilt die Lesart, die den erstatteten Betrag ergibt.
  const gross = included && amount === grossCents ? true : amount + tax === grossCents ? false : null;
  const parts = new Map<number, { taxRate: number; netCents: number; taxCents: number }>();
  let clear = gross !== null && !r.refundLineItems.pageInfo.hasNextPage;
  for (const x of rows) {
    const netCents = gross === true ? x.amount - x.tax : x.amount;
    const used = (x.taxLines ?? []).filter((t) => shopCents(t.priceSet) !== 0);
    const rate = x.tax === 0 ? 0 : used.length === 1 ? (used[0]!.ratePercentage ?? rateFromAmounts(netCents, x.tax)) : rateFromAmounts(netCents, x.tax);
    if (rate === null || netCents < 0) {
      clear = false;
      continue;
    }
    const p = parts.get(rate) ?? { taxRate: rate, netCents: 0, taxCents: 0 };
    parts.set(rate, { taxRate: rate, netCents: p.netCents + netCents, taxCents: p.taxCents + x.tax });
  }
  return {
    externalId: gid(r.id), refundedAt: toIso(r.createdAt) ?? new Date(0).toISOString(), grossCents, parts: clear ? [...parts.values()] : [],
    items: r.refundLineItems.nodes.flatMap((l) => (l.lineItem && l.quantity > 0 ? [{ ref: gid(l.lineItem.id), quantityMilli: l.quantity * 1000 }] : [])), flags: [],
  };
}

export function shopifyOrder(raw: unknown, moreLines: readonly unknown[] = [], refunds: readonly unknown[] = []): ShopOrderData {
  const parsed = orderRow.safeParse(raw);
  const extra = z.array(lineRow).safeParse(moreLines);
  if (!parsed.success || !extra.success) throw new ShopError("ANSWER_INVALID");
  const o = parsed.data;
  const flags = new Set<ShopFlag>();
  let liable = false;
  const lines: ShopLine[] = [];
  const add = (l: Omit<ShopLine, "netCents" | "taxCents" | "taxRate">, amount: number, tl: z.infer<typeof taxLines>): void => {
    const t = taxOfLine(tl, amount, o.taxesIncluded);
    if (t.taxRate === null) flags.add("TAX_UNCLEAR");
    liable ||= t.liable;
    lines.push({ ...l, netCents: t.netCents, taxCents: t.taxCents, taxRate: t.taxRate });
  };
  for (const l of [...o.lineItems.nodes, ...extra.data] as LineRow[]) {
    if (l.quantity < 1) continue;
    if (l.isGiftCard) flags.add("GIFT_CARD");
    const amount = shopCents(l.originalUnitPriceSet) * l.quantity - (l.discountAllocations ?? []).reduce((s, d) => s + shopCents(d.allocatedAmountSet), 0);
    add({ kind: "ITEM", ref: gid(l.id), sku: cut(l.sku, 100), title: cut([l.title, l.variantTitle].filter((x) => x && x !== "Default Title").join(", "), 500) ?? "Artikel", quantityMilli: l.quantity * 1000 }, amount, l.taxLines);
  }
  for (const s of o.shippingLines?.nodes ?? []) {
    const amount = shopCents(s.discountedPriceSet);
    if (s.isRemoved || amount === 0) continue;
    add({ kind: "SHIPPING", ref: s.id ? gid(s.id) : null, sku: null, title: cut(s.title, 200) ? `Versand (${cut(s.title, 200)})` : "Versand", quantityMilli: 1000 }, amount, s.taxLines);
  }
  if (o.test) flags.add("TEST_ORDER");
  const paid = (o.transactions ?? []).filter((t) => t.status === "SUCCESS" && (t.kind === "SALE" || t.kind === "CAPTURE"));
  const first = paid[0];
  const fees = paid.flatMap((t) => t.fees ?? []);
  const pay = shopPaymentMethod(first?.gateway, first?.formattedGateway, ...(o.paymentGatewayNames ?? []));
  const grossCents = shopCents(o.totalPriceSet);
  const taxCents = shopCents(o.totalTaxSet);
  const vat = (o.customAttributes ?? []).find((a) => /\bvat\b|ust-?id|umsatzsteuer-?id|vat.?(number|id)/i.test(a.key))?.value;
  const shipping = addressOf(o.shippingAddress);
  const billing = addressOf(o.billingAddress);
  return {
    externalId: gid(o.id), number: cut(o.name, 100) ?? gid(o.id), orderedAt: toIso(o.createdAt) ?? new Date(0).toISOString(), updatedAt: toIso(o.updatedAt),
    paidAt: toIso(first?.processedAt) ?? null, phase: phaseOf(o), status: (o.displayFinancialStatus ?? "").slice(0, 60), currency: o.currencyCode.toUpperCase(),
    buyer: { email: cut(o.email, 254), vatId: cut(vat, 60)?.replace(/\s+/g, "").slice(0, 30) ?? null, billing: billing.country === null && shipping.country !== null ? shipping : billing, shipping: shipping.country === null ? null : shipping },
    lines, netCents: grossCents - taxCents, taxCents, grossCents,
    payment: {
      label: cut(first?.formattedGateway, 100) ?? cut(o.paymentGatewayNames?.[0], 100), method: pay.method, transactionId: cut(first?.paymentId, 200),
      feeCents: fees.length === 0 ? null : fees.reduce((s, f) => s + toCents(f.amount?.amount ?? 0) + toCents(f.taxAmount?.amount ?? 0), 0),
    },
    marketplace: liable ? { name: cut(o.sourceName, 60) ?? "Marktplatz", collectsTax: true } : null,
    refunds: refunds.map((r) => shopifyRefund(r, o.taxesIncluded)).filter((r) => r.grossCents > 0), flags: [...flags],
  };
}

const tokenAnswer = z.object({ access_token: z.string().min(1).max(500), expires_in: z.number().int().positive().max(1_000_000).optional() }).loose();

async function tokenOf(a: ShopAccess): Promise<string> {
  // Token einer frueher im Shop angelegten App: gilt ohne Ablauf.
  if (a.secrets.token) return a.secrets.token;
  if (a.token && a.token.expiresAt > a.now.getTime() + 5 * 60_000) return a.token.value;
  const res = await a.http({
    url: `https://${a.host}/admin/oauth/access_token`, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: a.secrets.clientId ?? "", client_secret: a.secrets.clientSecret ?? "" }).toString(),
  });
  if (res.status === 404) throw new ShopError("NOT_A_SHOP");
  if (res.status >= 500) throw new ShopError("SHOP_DOWN");
  if (res.status === 429) throw new ShopError("RATE_LIMIT");
  if (res.status !== 200) throw new ShopError(res.body.includes("shop_not_permitted") ? "NOT_SAME_ORGANIZATION" : "LOGIN_FAILED");
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new ShopError("ANSWER_INVALID");
  }
  const t = tokenAnswer.safeParse(data);
  if (!t.success) throw new ShopError("ANSWER_INVALID");
  const token = { value: t.data.access_token, expiresAt: a.now.getTime() + (t.data.expires_in ?? 86_399) * 1000 };
  a.token = token;
  await a.saveToken(token);
  return token.value;
}

const answer = z.object({ data: z.record(z.string(), z.unknown()).nullish(), errors: z.array(z.object({ message: z.string().optional(), extensions: z.object({ code: z.string().optional() }).loose().optional() }).loose()).nullish() }).loose();

async function query(a: ShopAccess, text: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const token = await tokenOf(a);
    let data: unknown;
    try {
      ({ data } = await shopJson(a.http, { url: `https://${a.host}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query: text, variables }) }));
    } catch (e) {
      // Das Token kann im Shop zurueckgezogen sein: einmal neu holen.
      if (e instanceof ShopError && e.code === "LOGIN_FAILED" && !a.secrets.token && attempt === 0) {
        a.token = null;
        continue;
      }
      throw e;
    }
    const p = answer.safeParse(data);
    if (!p.success) throw new ShopError("ANSWER_INVALID");
    const errors = p.data.errors ?? [];
    if (errors.some((e) => e.extensions?.code === "THROTTLED")) {
      if (attempt >= 5) throw new ShopError("RATE_LIMIT");
      await a.wait(2_000 * (attempt + 1));
      continue;
    }
    if (errors.length > 0) {
      const denied = errors.some((e) => e.extensions?.code === "ACCESS_DENIED" || /protected customer data|not approved/i.test(e.message ?? ""));
      if (!denied) throw new ShopError("ANSWER_INVALID");
      throw new ShopError(errors.some((e) => /protected customer data|not approved|personally identifiable/i.test(e.message ?? "")) ? "CUSTOMER_DATA_LOCKED" : "RIGHTS_MISSING");
    }
    return p.data.data ?? {};
  }
}

const connection = z.object({ nodes: z.array(z.unknown()), pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: str }) });

async function complete(a: ShopAccess, raw: unknown): Promise<ShopOrderData> {
  const o = z.object({ id: z.string(), lineItems: connection, refunds: z.array(z.object({ id: z.string() })).nullish() }).loose().safeParse(raw);
  if (!o.success) throw new ShopError("ANSWER_INVALID");
  const more: unknown[] = [];
  let page = o.data.lineItems.pageInfo;
  while (page.hasNextPage && more.length < 1_000) {
    const d = await query(a, `query($id: ID!, $after: String) { order(id: $id) { lineItems(first: 100, after: $after) { nodes { ${LINE} } pageInfo { hasNextPage endCursor } } } }`, { id: o.data.id, after: page.endCursor });
    const next = z.object({ lineItems: connection }).safeParse(d.order);
    if (!next.success || next.data.lineItems.nodes.length === 0) throw new ShopError("ANSWER_INVALID");
    more.push(...next.data.lineItems.nodes);
    page = next.data.lineItems.pageInfo;
  }
  const refunds: unknown[] = [];
  for (const r of o.data.refunds ?? []) refunds.push((await query(a, REFUND, { id: r.id })).refund);
  return shopifyOrder(raw, more, refunds);
}

async function orders(a: ShopAccess, variables: Record<string, unknown>, sort: string): Promise<ShopPageOf> {
  const d = await query(a, `query($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, query: $query, ${sort}) { nodes { ${ORDER} } pageInfo { hasNextPage endCursor } } }`, variables);
  const c = connection.safeParse(d.orders);
  if (!c.success) throw new ShopError("ANSWER_INVALID");
  const items: ShopOrderData[] = [];
  for (const n of c.data.nodes) items.push(await complete(a, n));
  return { items, next: c.data.pageInfo.hasNextPage ? (c.data.pageInfo.endCursor ?? null) : null };
}
type ShopPageOf = { items: ShopOrderData[]; next: string | null };

const productNode = z.object({ title: z.string(), variants: z.object({ nodes: z.array(z.object({ title: str, sku: str, price: z.union([z.string(), z.number()]), barcode: str })) }) });

export const shopify: ShopAdapter = {
  async test(a) {
    // Mit Kundendaten abfragen: nur so zeigt sich, ob der Zugriff darauf freigegeben ist.
    const d = await query(a, `query { shop { name } orders(first: 1) { nodes { id email billingAddress { name address1 } } } }`, {});
    const shop = z.object({ name: str }).safeParse(d.shop);
    return { name: shop.success ? cut(shop.data.name, 100) : null };
  },
  async latest(a, count) {
    return (await orders(a, { first: count }, "sortKey: CREATED_AT, reverse: true")).items;
  },
  changed(a, since, cursor) {
    return orders(a, { first: PAGE, after: cursor, query: `updated_at:>='${since.toISOString()}'` }, "sortKey: UPDATED_AT");
  },
  async products(a, cursor) {
    const d = await query(a, `query($after: String) { shop { taxesIncluded } products(first: 20, after: $after) { nodes { title variants(first: 30) { nodes { title sku price barcode } } } pageInfo { hasNextPage endCursor } } }`, { after: cursor });
    const c = connection.safeParse(d.products);
    const included = z.object({ taxesIncluded: z.boolean() }).safeParse(d.shop);
    if (!c.success) throw new ShopError("ANSWER_INVALID");
    const items = c.data.nodes.flatMap((n): ShopProduct[] => {
      const p = productNode.safeParse(n);
      if (!p.success) return [];
      return p.data.variants.nodes.flatMap((v) => {
        const sku = cut(v.sku, 100);
        const title = cut([p.data.title, v.title].filter((x) => x && x !== "Default Title").join(", "), 500);
        return sku === null || title === null ? [] : [{ sku, title, priceCents: toCents(v.price), priceIncludesTax: included.success ? included.data.taxesIncluded : true, taxRate: null, gtin: cut(v.barcode, 14) }];
      });
    });
    return { items, next: c.data.pageInfo.hasNextPage ? (c.data.pageInfo.endCursor ?? null) : null };
  },
};
