/** Attrappen der Shops: antworten wie in der Dokumentation der Anbieter beschrieben. Alle Namen und Adressen sind erfunden. */
import type { ShopHttpRequest, ShopHttpResponse, ShopTransport } from "@/lib/shop/types";

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): ShopHttpResponse => ({ status, headers, body: JSON.stringify(data) });
const gmt = (iso: string): string => iso.slice(0, 19);

export interface WooItem {
  id?: number;
  sku?: string;
  name?: string;
  quantity?: number;
  net: string;
  tax: string;
  rateId?: number;
}
export interface WooInput {
  id: number;
  day: string;
  status?: string;
  items?: WooItem[];
  shipping?: { net: string; tax: string; rateId?: number };
  rates?: Record<number, number>;
  total: string;
  tax: string;
  method?: string;
  methodTitle?: string;
  paid?: boolean;
  country?: string;
  postcode?: string;
  company?: string;
  vatId?: string;
  currency?: string;
  modified?: string;
  refunds?: { id: number; day: string; amount: string; items?: WooItem[] }[];
}

const taxesOf = (i: { tax: string; rateId?: number }) => (Number(i.tax) === 0 ? [] : [{ id: i.rateId ?? 1, total: i.tax }]);

export function wooRaw(o: WooInput): Record<string, unknown> {
  const items = o.items ?? [{ net: String(Number(o.total) - Number(o.tax)), tax: o.tax }];
  const who = { first_name: "Mara", last_name: `Beispiel${o.id}`, company: o.company ?? "", address_1: "Musterweg 1", address_2: "", city: "Musterstadt", postcode: o.postcode ?? "12345", country: o.country ?? "DE" };
  return {
    id: o.id, number: String(o.id), status: o.status ?? "processing", currency: o.currency ?? "EUR", prices_include_tax: true, date_created_gmt: gmt(o.day), date_modified_gmt: gmt(o.modified ?? o.day), date_paid_gmt: o.paid === false ? null : gmt(o.day),
    total: o.total, total_tax: o.tax, billing: { ...who, email: `kunde${o.id}@example.com` }, shipping: who, payment_method: o.method ?? "ppcp-gateway", payment_method_title: o.methodTitle ?? "PayPal", transaction_id: `TX${o.id}`,
    meta_data: o.vatId ? [{ id: 1, key: "_billing_vat_number", value: o.vatId }] : [],
    line_items: items.map((i, n) => ({ id: i.id ?? o.id * 100 + n, name: i.name ?? "Tasse", quantity: i.quantity ?? 1, sku: i.sku ?? "", total: i.net, total_tax: i.tax, taxes: taxesOf(i), meta_data: [] })),
    shipping_lines: o.shipping ? [{ id: o.id * 100 + 90, method_title: "DHL", total: o.shipping.net, total_tax: o.shipping.tax, taxes: taxesOf(o.shipping), meta_data: [] }] : [], fee_lines: [],
    tax_lines: Object.entries(o.rates ?? { 1: 19 }).map(([rate_id, rate_percent]) => ({ rate_id: Number(rate_id), rate_percent })),
    refunds: (o.refunds ?? []).map((r) => ({ id: r.id, total: `-${r.amount}` })),
  };
}

export const wooRefundsRaw = (o: WooInput): unknown[] =>
  (o.refunds ?? []).map((r) => ({
    id: r.id, date_created_gmt: gmt(r.day), amount: r.amount, meta_data: [], shipping_lines: [], fee_lines: [],
    line_items: (r.items ?? []).map((i, n) => ({ id: r.id * 10 + n, name: i.name ?? "Tasse", quantity: -(i.quantity ?? 1), sku: i.sku ?? "", total: `-${i.net}`, total_tax: `-${i.tax}`, taxes: taxesOf({ tax: `-${i.tax}`, rateId: i.rateId }), meta_data: [{ key: "_refunded_item_id", value: i.id ?? 0 }] })),
  }));

/** WooCommerce-Shop im Speicher. `orders` laesst sich zwischen zwei Laeufen aendern. */
export class FakeWoo {
  orders: WooInput[] = [];
  products: Record<string, unknown>[] = [];
  requests: ShopHttpRequest[] = [];
  /** Gesetzt: Jede Antwort hat diesen Status. */
  broken: number | null = null;
  /** Ab dieser Seite bricht der Abruf ab. */
  breakAtPage: number | null = null;
  pageSize = 50;

  http = (host: string): ShopTransport => async (req) => {
    this.requests.push(req);
    const u = new URL(req.url);
    if (u.hostname !== host || req.headers?.Authorization !== `Basic ${Buffer.from("ck_test:cs_test").toString("base64")}`) return json({ code: "woocommerce_rest_cannot_view" }, 401);
    if (this.broken !== null) return json({}, this.broken);
    const path = u.pathname.replace("/wp-json/wc/v3/", "");
    const refunds = /^orders\/(\d+)\/refunds$/.exec(path);
    if (refunds) return json(wooRefundsRaw(this.orders.find((o) => o.id === Number(refunds[1]))!));
    if (path === "products") return json(this.products);
    const page = Number(u.searchParams.get("page") ?? 1);
    if (this.breakAtPage !== null && page >= this.breakAtPage) return json({}, 503);
    const size = Math.min(this.pageSize, Number(u.searchParams.get("per_page") ?? 10));
    const after = u.searchParams.get("modified_after");
    const key = (o: WooInput): string => o.modified ?? o.day;
    const list = this.orders.filter((o) => after === null || gmt(key(o)) > after).sort((a, b) => (key(a) < key(b) ? -1 : 1));
    if (u.searchParams.get("order") === "desc") list.reverse();
    return json(list.slice((page - 1) * size, page * size).map(wooRaw), 200, { "x-wp-totalpages": String(Math.ceil(list.length / size)) });
  };
}

const money = (amount: string) => ({ shopMoney: { amount } });

export interface ShopifyLine {
  title?: string;
  sku?: string;
  quantity?: number;
  unit: string;
  discount?: string;
  tax: string;
  rate: number;
  giftCard?: boolean;
}
export interface ShopifyInput {
  id: number;
  day: string;
  lines: ShopifyLine[];
  shipping?: { amount: string; tax: string; rate: number };
  total: string;
  tax: string;
  status?: string;
  country?: string;
  included?: boolean;
  liable?: boolean;
  test?: boolean;
  vatId?: string;
  fee?: string;
  refunds?: { id: number; day: string; total: string; subtotal: string; tax: string; rate: number }[];
}

export function shopifyRaw(o: ShopifyInput): Record<string, unknown> {
  const who = { company: null, name: `Kim Muster${o.id}`, address1: "Probeallee 2", address2: null, zip: "10115", city: "Berlin", countryCodeV2: o.country ?? "DE" };
  const tax = (amount: string, rate: number) => (Number(amount) === 0 ? [] : [{ ratePercentage: rate, channelLiable: o.liable ?? false, priceSet: money(amount) }]);
  return {
    id: `gid://shopify/Order/${o.id}`, name: `#${o.id}`, createdAt: o.day, updatedAt: o.day, cancelledAt: null, test: o.test ?? false, taxesIncluded: o.included ?? true, currencyCode: "EUR", displayFinancialStatus: o.status ?? "PAID", displayFulfillmentStatus: "UNFULFILLED", sourceName: "web",
    email: `kim${o.id}@example.com`, customAttributes: o.vatId ? [{ key: "VAT number", value: o.vatId }] : [], billingAddress: who, shippingAddress: who, totalPriceSet: money(o.total), totalTaxSet: money(o.tax), paymentGatewayNames: ["shopify_payments"],
    lineItems: {
      nodes: o.lines.map((l, n) => ({
        id: `gid://shopify/LineItem/${o.id}${n}`, title: l.title ?? "Poster", variantTitle: "Default Title", sku: l.sku ?? null, quantity: l.quantity ?? 1, isGiftCard: l.giftCard ?? false, originalUnitPriceSet: money(l.unit),
        discountAllocations: l.discount ? [{ allocatedAmountSet: money(l.discount) }] : [], taxLines: tax(l.tax, l.rate),
      })),
      pageInfo: { hasNextPage: false, endCursor: null },
    },
    shippingLines: { nodes: o.shipping ? [{ id: `gid://shopify/ShippingLine/${o.id}9`, title: "Standard", isRemoved: false, discountedPriceSet: money(o.shipping.amount), taxLines: tax(o.shipping.tax, o.shipping.rate) }] : [] },
    refunds: (o.refunds ?? []).map((r) => ({ id: `gid://shopify/Refund/${r.id}` })),
    transactions: [{ kind: "SALE", status: "SUCCESS", gateway: "shopify_payments", formattedGateway: "Shopify Payments", paymentId: `PAY${o.id}`, processedAt: o.day, fees: o.fee ? [{ amount: { amount: o.fee }, taxAmount: { amount: "0.00" } }] : [] }],
  };
}

export const shopifyRefundRaw = (r: NonNullable<ShopifyInput["refunds"]>[number]): Record<string, unknown> => ({
  id: `gid://shopify/Refund/${r.id}`, createdAt: r.day, totalRefundedSet: money(r.total),
  refundLineItems: { nodes: [{ quantity: 1, subtotalSet: money(r.subtotal), totalTaxSet: money(r.tax), lineItem: { id: "gid://shopify/LineItem/1", taxLines: [{ ratePercentage: r.rate, channelLiable: false, priceSet: money(r.tax) }] } }], pageInfo: { hasNextPage: false } },
  refundShippingLines: { nodes: [] },
});

export class FakeShopify {
  orders: ShopifyInput[] = [];
  requests: ShopHttpRequest[] = [];
  /** So oft antwortet der Shop zuerst mit „zu viel auf einmal“. */
  throttled = 0;
  errors: unknown[] | null = null;
  tokens = 0;

  http = (host: string): ShopTransport => async (req) => {
    this.requests.push(req);
    const u = new URL(req.url);
    if (u.hostname !== host) return json({}, 404);
    if (u.pathname === "/admin/oauth/access_token") {
      const p = new URLSearchParams(req.body);
      if (p.get("client_secret") !== "geheim") return json({ error: "invalid_client" }, 400);
      this.tokens += 1;
      return json({ access_token: `tok-${this.tokens}`, scope: "read_orders", expires_in: 86_399 });
    }
    if (!/^tok-|^shpat_/.test(req.headers?.["X-Shopify-Access-Token"] ?? "")) return json({}, 401);
    if (this.throttled > 0) {
      this.throttled -= 1;
      return json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] });
    }
    if (this.errors) return json({ data: null, errors: this.errors });
    const { query, variables } = JSON.parse(req.body ?? "{}") as { query: string; variables: Record<string, unknown> };
    if (query.includes("refund(id:")) return json({ data: { refund: shopifyRefundRaw(this.orders.flatMap((o) => o.refunds ?? []).find((r) => `gid://shopify/Refund/${r.id}` === variables.id)!) } });
    if (query.includes("products(")) return json({ data: { shop: { taxesIncluded: true }, products: { nodes: [{ title: "Poster", variants: { nodes: [{ title: "A3", sku: "P-A3", price: "19.90", barcode: null }] } }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    const first = Number(variables.first ?? 1);
    const start = variables.after ? Number(variables.after) : 0;
    const list = query.includes("reverse: true") ? [...this.orders].reverse() : this.orders;
    return json({ data: { shop: { name: "Posterladen" }, orders: { nodes: list.slice(start, start + first).map(shopifyRaw), pageInfo: { hasNextPage: start + first < list.length, endCursor: String(start + first) } } } });
  };
}

export interface ShopwareInput {
  id: string;
  number: string;
  day: string;
  items: { label?: string; sku?: string; quantity?: number; total: number; taxes: { tax: number; taxRate: number; price: number }[]; type?: string }[];
  shipping?: { total: number; taxes: { tax: number; taxRate: number; price: number }[] };
  total: number;
  taxStatus?: string;
  taxes: { tax: number; taxRate: number; price: number }[];
  state?: string;
  payment?: string;
  method?: string;
  country?: string;
  vatIds?: string[];
  company?: string;
}

export function shopwareRaw(o: ShopwareInput): Record<string, unknown> {
  const address = { id: "a1", firstName: "Lou", lastName: "Probe", company: o.company ?? null, street: "Teststr. 3", zipcode: "50667", city: "Köln", country: { iso: o.country ?? "DE" } };
  return {
    id: o.id, orderNumber: o.number, orderDateTime: o.day, createdAt: o.day, updatedAt: null, amountTotal: o.total, billingAddressId: "a1", price: { calculatedTaxes: o.taxes, taxStatus: o.taxStatus ?? "gross" },
    shippingCosts: { totalPrice: o.shipping?.total ?? 0, calculatedTaxes: o.shipping?.taxes ?? [] }, stateMachineState: { technicalName: o.state ?? "open" }, currency: { isoCode: "EUR" },
    orderCustomer: { email: "lou@example.com", firstName: "Lou", lastName: "Probe", company: o.company ?? null, vatIds: o.vatIds ?? null }, billingAddress: address, addresses: [address],
    deliveries: [{ stateMachineState: { technicalName: "open" }, shippingOrderAddress: address }],
    lineItems: o.items.map((i, n) => ({ id: `${o.id}-${n}`, parentId: null, type: i.type ?? "product", label: i.label ?? "Lampe", quantity: i.quantity ?? 1, price: { totalPrice: i.total, calculatedTaxes: i.taxes }, payload: { productNumber: i.sku ?? "SW1" } })),
    transactions: [{ id: `${o.id}-t`, createdAt: o.day, updatedAt: o.day, stateMachineState: { technicalName: o.payment ?? "paid" }, customFields: null, paymentMethod: { name: o.method ?? "Kreditkarte", technicalName: null, handlerIdentifier: null, distinguishableName: null }, captures: [] }],
  };
}

export class FakeShopware {
  orders: ShopwareInput[] = [];
  requests: ShopHttpRequest[] = [];
  /** Naechste Anfrage mit diesem Token wird abgewiesen (abgelaufen). */
  expireOnce = false;
  tokens = 0;

  http = (host: string): ShopTransport => async (req) => {
    this.requests.push(req);
    const u = new URL(req.url);
    if (u.hostname !== host) return json({}, 404);
    const body = JSON.parse(req.body ?? "{}") as Record<string, unknown>;
    if (u.pathname.endsWith("/api/oauth/token")) {
      if (body.client_secret !== "geheim") return json({ errors: [] }, 401);
      this.tokens += 1;
      return json({ token_type: "Bearer", expires_in: 600, access_token: `sw-${this.tokens}` });
    }
    if (this.expireOnce) {
      this.expireOnce = false;
      return json({}, 401);
    }
    if (u.pathname.endsWith("/search/product")) return json({ total: 1, data: [{ productNumber: "SW1", name: "Lampe", ean: null, tax: { taxRate: 19 }, price: [{ gross: 49.9 }] }] });
    const limit = Number(body.limit);
    const page = Number(body.page ?? 1);
    return json({ total: this.orders.length, data: this.orders.slice((page - 1) * limit, page * limit).map(shopwareRaw) });
  };
}

const AMAZON_COLUMNS = [
  "TRANSACTION_TYPE", "TRANSACTION_EVENT_ID", "ACTIVITY_TRANSACTION_ID", "TAX_CALCULATION_DATE", "TRANSACTION_COMPLETE_DATE", "SELLER_SKU", "ITEM_DESCRIPTION", "QTY", "PRICE_OF_ITEMS_VAT_RATE_PERCENT", "TOTAL_ACTIVITY_VALUE_AMT_VAT_EXCL", "TOTAL_ACTIVITY_VALUE_VAT_AMT",
  "TOTAL_ACTIVITY_VALUE_AMT_VAT_INCL", "TRANSACTION_CURRENCY_CODE", "SALE_DEPART_COUNTRY", "SALE_ARRIVAL_COUNTRY", "ARRIVAL_POST_CODE", "ARRIVAL_CITY", "BUYER_VAT_NUMBER", "BUYER_NAME", "TAX_COLLECTION_RESPONSIBILITY",
] as const;

/** Zeilen des Umsatzsteuer-Transaktionsberichts; fehlende Spalten sind leer. */
export function amazonFile(rows: Partial<Record<(typeof AMAZON_COLUMNS)[number], string>>[]): Uint8Array {
  const base: Partial<Record<(typeof AMAZON_COLUMNS)[number], string>> = { TRANSACTION_TYPE: "SALE", ACTIVITY_TRANSACTION_ID: "S1", QTY: "1", TRANSACTION_CURRENCY_CODE: "EUR", SALE_DEPART_COUNTRY: "DE", SALE_ARRIVAL_COUNTRY: "DE", TAX_COLLECTION_RESPONSIBILITY: "SELLER", SELLER_SKU: "AZ1", ITEM_DESCRIPTION: "Kerze" };
  return new TextEncoder().encode([AMAZON_COLUMNS.join("\t"), ...rows.map((r) => AMAZON_COLUMNS.map((c) => r[c] ?? base[c] ?? "").join("\t"))].join("\r\n"));
}
