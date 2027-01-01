/**
 * Shopware 6 ueber die Admin-API (nur lesend) mit einer Integration: Zugangs-ID und Sicherheitsschluessel ergeben ein kurzes Token.
 * https://docs.shopware.com/en/shopware-6-en/settings/system/integrationen , Felder aus den Definitionen von github.com/shopware/shopware.
 *
 * `price.taxStatus`: gross = Betraege enthalten die Steuer, net = nicht, tax-free = ohne Steuer. Eine Zeile mit mehreren Saetzen (Gutschein
 * ueber gemischte Artikel) wird je Satz geteilt. Aendert sich nur die Zahlung, bleibt das Datum der Bestellung stehen: deshalb fragt der
 * Abruf auch nach geaenderten Zahlungen.
 */
import { z } from "zod";
import { countryOf, cut, toCents, toIso } from "./amounts";
import { shopPaymentMethod } from "./payment-method";
import { shopJson } from "./transport";
import { ShopError, type ShopAccess, type ShopAdapter, type ShopAddress, type ShopFlag, type ShopLine, type ShopOrderData, type ShopProduct, type ShopRefundData } from "./types";

const PAGE = 50;
const str = z.string().nullish();
const num = z.union([z.number(), z.string()]);
const taxRow = z.object({ tax: num, taxRate: z.number(), price: num }).loose();
const taxList = z.union([z.array(taxRow), z.record(z.string(), taxRow).transform((r) => Object.values(r))]).nullish();
const price = z.object({ totalPrice: num, calculatedTaxes: taxList }).loose();
const state = z.object({ technicalName: z.string() }).loose().nullish();
const address = z.object({ id: str, firstName: str, lastName: str, company: str, street: str, additionalAddressLine1: str, zipcode: str, city: str, vatId: str, country: z.object({ iso: str }).loose().nullish() }).loose().nullish();
const lineRow = z.object({ id: z.string(), parentId: str, type: str, label: str, quantity: z.number(), price: price.nullish(), payload: z.union([z.object({ productNumber: str }).loose(), z.array(z.unknown())]).nullish() }).loose();
const refundEntity = z.object({ id: z.string(), createdAt: str, updatedAt: str, amount: price, stateMachineState: state }).loose();
const transaction = z
  .object({
    id: z.string(), createdAt: str, updatedAt: str, stateMachineState: state, customFields: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).nullish(),
    paymentMethod: z.object({ name: str, distinguishableName: str, technicalName: str, handlerIdentifier: str }).loose().nullish(),
    captures: z.array(z.object({ externalReference: str, refunds: z.array(refundEntity).nullish() }).loose()).nullish(),
  })
  .loose();
const orderRow = z
  .object({
    id: z.string(), orderNumber: str, orderDateTime: str, createdAt: str, updatedAt: str, amountTotal: num, billingAddressId: str,
    price: z.object({ calculatedTaxes: taxList, taxStatus: z.string() }).loose(), shippingCosts: price.nullish(),
    stateMachineState: state, currency: z.object({ isoCode: z.string() }).loose(),
    orderCustomer: z.object({ email: str, firstName: str, lastName: str, company: str, vatIds: z.array(z.string()).nullish() }).loose().nullish(),
    billingAddress: address, addresses: z.array(address).nullish(),
    deliveries: z.array(z.object({ stateMachineState: state, shippingOrderAddress: address }).loose()).nullish(),
    lineItems: z.array(lineRow).nullish(), transactions: z.array(transaction).nullish(),
  })
  .loose();
type Transaction = z.infer<typeof transaction>;

function addressOf(a: z.infer<typeof address>): ShopAddress {
  return {
    company: cut(a?.company, 200), name: cut([a?.firstName, a?.lastName].filter(Boolean).join(" "), 200), line1: cut(a?.street, 200), line2: cut(a?.additionalAddressLine1, 200),
    postalCode: cut(a?.zipcode, 30), city: cut(a?.city, 120), country: countryOf(a?.country?.iso),
  };
}

interface Part {
  taxRate: number;
  netCents: number;
  taxCents: number;
}

/** Teile je Steuersatz; ohne Steuerangabe ein Teil ohne Steuer. */
function partsOf(p: z.infer<typeof price>, taxStatus: string): Part[] {
  const total = toCents(p.totalPrice);
  const taxes = taxStatus === "tax-free" ? [] : (p.calculatedTaxes ?? []).filter((t) => toCents(t.price) !== 0 || toCents(t.tax) !== 0);
  if (taxes.length === 0) return [{ taxRate: 0, netCents: total, taxCents: 0 }];
  return taxes.map((t) => {
    const taxCents = toCents(t.tax);
    const amount = taxes.length === 1 ? total : toCents(t.price);
    return { taxRate: taxCents === 0 ? 0 : t.taxRate, netCents: taxStatus === "gross" ? amount - taxCents : amount, taxCents };
  });
}

const PAID = new Set(["paid", "paid_partially", "refunded", "refunded_partially", "chargeback"]);
const stateOf = (v: { stateMachineState?: z.infer<typeof state> } | null | undefined): string => v?.stateMachineState?.technicalName ?? "";

/** Massgebliche Zahlung: die juengste erfolgreiche, sonst die juengste. */
function mainTransaction(list: readonly Transaction[]): Transaction | null {
  const sorted = [...list].sort((a, b) => ((a.createdAt ?? "") < (b.createdAt ?? "") ? 1 : -1));
  return sorted.find((t) => PAID.has(stateOf(t))) ?? sorted[0] ?? null;
}

function referenceOf(t: Transaction | null): string | null {
  const capture = t?.captures?.find((c) => c.externalReference)?.externalReference;
  if (capture) return cut(capture, 200);
  const fields = t?.customFields && !Array.isArray(t.customFields) ? Object.entries(t.customFields) : [];
  const hit = fields.find(([k, v]) => typeof v === "string" && /resource_id|transaction_?id|payment_?id|paypal_order_id/i.test(k));
  return cut(hit?.[1], 200);
}

function refundsOf(t: Transaction | null, taxStatus: string, orderParts: readonly Part[], grossCents: number, fallback: string): { refunds: ShopRefundData[]; flags: ShopFlag[] } {
  if (t === null) return { refunds: [], flags: [] };
  const status = stateOf(t);
  const entities = (t.captures ?? []).flatMap((c) => c.refunds ?? []).filter((r) => stateOf(r) === "completed");
  const at = toIso(t.updatedAt) ?? fallback;
  if (entities.length > 0) {
    return {
      flags: [],
      refunds: entities.map((r) => {
        const gross = Math.abs(toCents(r.amount.totalPrice));
        const abs = partsOf(r.amount, taxStatus).map((p) => ({ taxRate: p.taxRate, netCents: Math.abs(p.netCents), taxCents: Math.abs(p.taxCents) }));
        const known = (r.amount.calculatedTaxes ?? []).length > 0 || orderParts.every((p) => p.taxRate === 0);
        return { externalId: r.id, refundedAt: toIso(r.createdAt) ?? at, grossCents: gross, parts: gross === grossCents ? [...orderParts] : known ? abs : [], items: [], flags: [] };
      }),
    };
  }
  if (status === "refunded") return { flags: [], refunds: [{ externalId: `${t.id}-full`, refundedAt: at, grossCents, parts: [...orderParts], items: [], flags: [] }] };
  // Der Shop kennt nur den Zustand, nicht den Betrag.
  if (status === "refunded_partially" || status === "chargeback") return { flags: [], refunds: [{ externalId: `${t.id}-${status}`, refundedAt: at, grossCents: 0, parts: [], items: [], flags: ["REFUND_UNCLEAR"] }] };
  return { refunds: [], flags: [] };
}

export function shopwareOrder(raw: unknown): ShopOrderData {
  const parsed = orderRow.safeParse(raw);
  if (!parsed.success) throw new ShopError("ANSWER_INVALID");
  const o = parsed.data;
  const taxStatus = o.price.taxStatus;
  const lines: ShopLine[] = [];
  for (const l of o.lineItems ?? []) {
    // Bestandteile eines Pakets stecken schon im Preis des Pakets.
    if (l.parentId || !l.price) continue;
    const parts = partsOf(l.price, taxStatus);
    const whole = parts.length === 1;
    for (const p of parts) {
      if (!whole && p.netCents === 0 && p.taxCents === 0) continue;
      const negative = p.netCents < 0;
      const sku = l.payload && !Array.isArray(l.payload) ? cut(l.payload.productNumber, 100) : null;
      lines.push({
        kind: negative ? "DISCOUNT" : l.type === "product" || l.type === "custom" || l.type === "container" || !l.type ? "ITEM" : "FEE", ref: l.id, sku, title: cut(l.label, 500) ?? "Artikel",
        quantityMilli: whole && !negative ? Math.max(1, Math.round(l.quantity * 1000)) : 1000, ...p,
      });
    }
  }
  if (o.shippingCosts) for (const p of partsOf(o.shippingCosts, taxStatus)) if (p.netCents !== 0 || p.taxCents !== 0) lines.push({ kind: p.netCents < 0 ? "DISCOUNT" : "SHIPPING", ref: null, sku: null, title: "Versand", quantityMilli: 1000, ...p });
  const grossCents = toCents(o.amountTotal);
  const orderParts = (o.price.calculatedTaxes ?? []).length === 0 || taxStatus === "tax-free"
    ? [{ taxRate: 0, netCents: grossCents, taxCents: 0 }]
    : (o.price.calculatedTaxes ?? []).map((t) => ({ taxRate: toCents(t.tax) === 0 ? 0 : t.taxRate, netCents: taxStatus === "gross" ? toCents(t.price) - toCents(t.tax) : toCents(t.price), taxCents: toCents(t.tax) }));
  const taxCents = orderParts.reduce((s, p) => s + p.taxCents, 0);
  const t = mainTransaction(o.transactions ?? []);
  const status = stateOf(t);
  const orderState = stateOf(o);
  const shipped = (o.deliveries ?? []).some((d) => ["shipped", "shipped_partially"].includes(stateOf(d)));
  const paid = PAID.has(status);
  const orderedAt = toIso(o.orderDateTime) ?? toIso(o.createdAt) ?? new Date(0).toISOString();
  const method = shopPaymentMethod(t?.paymentMethod?.technicalName, t?.paymentMethod?.handlerIdentifier, t?.paymentMethod?.name);
  const billing = addressOf(o.billingAddress ?? o.addresses?.find((a) => a?.id === o.billingAddressId));
  const shipping = addressOf(o.deliveries?.[0]?.shippingOrderAddress);
  const buyerName = cut([o.orderCustomer?.firstName, o.orderCustomer?.lastName].filter(Boolean).join(" "), 200);
  const back = refundsOf(t, taxStatus, orderParts.filter((p) => p.netCents >= 0 && p.taxCents >= 0), grossCents, orderedAt);
  const flags: ShopFlag[] = [...back.flags];
  return {
    externalId: o.id, number: cut(o.orderNumber, 100) ?? o.id, orderedAt, updatedAt: toIso(o.updatedAt ?? o.createdAt),
    // Teilweise bezahlt: nichts eintragen, der Betrag fehlt. Shopware nennt keinen Zahltag: der letzte Wechsel der Zahlung, nach einer Erstattung der Tag der Bestellung.
    paidAt: !paid || status === "paid_partially" ? null : status === "paid" ? (toIso(t?.updatedAt) ?? orderedAt) : orderedAt,
    phase: orderState === "cancelled" ? "CANCELLED" : status === "paid" || status.startsWith("refunded") || status === "chargeback" ? "READY" : orderState === "completed" || shipped ? "READY" : "WAITING",
    status: cut([orderState, status].filter(Boolean).join("/"), 60) ?? "", currency: o.currency.isoCode.toUpperCase(),
    buyer: { email: cut(o.orderCustomer?.email, 254), vatId: cut(o.orderCustomer?.vatIds?.[0] ?? o.billingAddress?.vatId, 60)?.replace(/\s+/g, "").slice(0, 30) ?? null, billing: { ...billing, name: billing.name ?? buyerName }, shipping: shipping.country === null ? null : shipping },
    lines, netCents: grossCents - taxCents, taxCents, grossCents,
    payment: { label: cut(t?.paymentMethod?.name ?? t?.paymentMethod?.distinguishableName, 100), method: method.method, transactionId: referenceOf(t), feeCents: null },
    marketplace: null, refunds: back.refunds, flags,
  };
}

const tokenAnswer = z.object({ access_token: z.string().min(1).max(5_000), expires_in: z.number().int().positive() }).loose();

async function tokenOf(a: ShopAccess): Promise<string> {
  const now = Math.max(a.now.getTime(), Date.now());
  if (a.token && a.token.expiresAt > now + 30_000) return a.token.value;
  const res = await a.http({
    url: `https://${a.host}${a.basePath}/api/oauth/token`, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: a.secrets.clientId ?? "", client_secret: a.secrets.clientSecret ?? "" }),
  });
  if (res.status === 400 || res.status === 401) throw new ShopError("LOGIN_FAILED");
  if (res.status === 404 || res.status === 405) throw new ShopError("NOT_A_SHOP");
  if (res.status === 429) throw new ShopError("RATE_LIMIT");
  if (res.status >= 500) throw new ShopError("SHOP_DOWN");
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new ShopError("NOT_A_SHOP");
  }
  const t = tokenAnswer.safeParse(data);
  if (!t.success) throw new ShopError("NOT_A_SHOP");
  a.token = { value: t.data.access_token, expiresAt: now + t.data.expires_in * 1000 };
  await a.saveToken(a.token);
  return a.token.value;
}

async function search(a: ShopAccess, entity: string, body: Record<string, unknown>): Promise<unknown[]> {
  for (let attempt = 0; ; attempt++) {
    const token = await tokenOf(a);
    try {
      const { data } = await shopJson(a.http, { url: `https://${a.host}${a.basePath}/api/search/${entity}`, method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const p = z.object({ data: z.array(z.unknown()) }).loose().safeParse(data);
      if (!p.success) throw new ShopError("ANSWER_INVALID");
      return p.data.data;
    } catch (e) {
      if (!(e instanceof ShopError) || e.code !== "LOGIN_FAILED" || attempt > 0) throw e;
      a.token = null;
    }
  }
}

const ASSOCIATIONS = {
  currency: {}, stateMachineState: {}, orderCustomer: {}, lineItems: {}, billingAddress: { associations: { country: {} } }, addresses: { associations: { country: {} } },
  deliveries: { associations: { stateMachineState: {}, shippingOrderAddress: { associations: { country: {} } } } },
  transactions: { associations: { stateMachineState: {}, paymentMethod: {}, captures: { associations: { refunds: { associations: { stateMachineState: {} } } } } } },
};

export const shopware: ShopAdapter = {
  async test(a) {
    await search(a, "order", { limit: 1, page: 1, associations: ASSOCIATIONS });
    return { name: null };
  },
  async latest(a, count) {
    return (await search(a, "order", { limit: count, page: 1, sort: [{ field: "orderDateTime", order: "DESC" }], associations: ASSOCIATIONS })).map(shopwareOrder);
  },
  async changed(a, since, cursor) {
    const page = cursor === null ? 1 : Number(cursor);
    const gte = { gte: since.toISOString() };
    const queries = ["createdAt", "updatedAt", "transactions.createdAt", "transactions.updatedAt"].map((field) => ({ type: "range", field, parameters: gte }));
    const rows = await search(a, "order", { limit: PAGE, page, sort: [{ field: "createdAt", order: "ASC" }, { field: "id", order: "ASC" }], filter: [{ type: "multi", operator: "or", queries }], associations: ASSOCIATIONS });
    return { items: rows.map(shopwareOrder), next: rows.length === PAGE ? String(page + 1) : null };
  },
  async products(a, cursor) {
    const page = cursor === null ? 1 : Number(cursor);
    const rows = await search(a, "product", { limit: PAGE, page, sort: [{ field: "id", order: "ASC" }], filter: [{ type: "equals", field: "parentId", value: null }], associations: { tax: {} } });
    const row = z.object({ productNumber: str, name: str, translated: z.object({ name: str }).loose().nullish(), ean: str, tax: z.object({ taxRate: z.number() }).loose().nullish(), price: z.array(z.object({ gross: num }).loose()).nullish() }).loose();
    const items = rows.flatMap((r): ShopProduct[] => {
      const p = row.safeParse(r);
      const sku = p.success ? cut(p.data.productNumber, 100) : null;
      const title = p.success ? cut(p.data.translated?.name ?? p.data.name, 500) : null;
      if (!p.success || sku === null || title === null || !p.data.price?.[0]) return [];
      return [{ sku, title, priceCents: toCents(p.data.price[0].gross), priceIncludesTax: true, taxRate: p.data.tax?.taxRate ?? null, gtin: cut(p.data.ean, 14) }];
    });
    return { items, next: rows.length === PAGE ? String(page + 1) : null };
  },
};
