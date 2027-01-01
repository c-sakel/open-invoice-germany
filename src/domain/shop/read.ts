/** Onlineshops lesen: Karten, Bestellungen, Erstattungen, Protokoll, Gebuehren und die Vorschau vor dem Einschalten. */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ciContains, dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { parseDecimalInput } from "@/lib/money";
import { NotFoundError } from "@/domain/errors";
import { ShopError } from "@/lib/shop/types";
import { SHOP_ORDER_FILTERS, SHOP_ORDER_PAGE_SIZE, type ShopOrderFilter } from "@/schemas/shop";
import { classifyShopOrder } from "./classify";
import { loadWork } from "./context";
import { findShop, previewOrders, providerOf, type ShopDeps, type ShopRow } from "./store";
import { SHOP_DRAFT_POSSIBLE, SHOP_REASON_LINK, shopErrorText, shopReasonText, type ShopOrderState, type ShopReason } from "./texts";

/** Was der Nutzer sehen darf; nie Zugangsdaten. */
export interface ShopView {
  id: string;
  name: string;
  provider: ReturnType<typeof providerOf>;
  host: string | null;
  status: string;
  mode: "INVOICE" | "INCOME" | null;
  invoiceAction: "DRAFT" | "FINAL";
  sendMail: boolean;
  incomeGrouping: "SINGLE" | "DAILY";
  autoBook: boolean;
  recordPayments: boolean;
  goodsKind: "GOODS" | "SERVICE";
  syncProducts: boolean;
  deductStock: boolean;
  importFrom: string | null;
  lastRunAt: Date | null;
  lastRunOk: boolean | null;
  lastRunError: string | null;
}

export function shopView(s: ShopRow): ShopView {
  return {
    id: s.id, name: s.name, provider: providerOf(s), host: s.host, status: s.status, mode: s.mode === "INVOICE" || s.mode === "INCOME" ? s.mode : null, invoiceAction: s.invoiceAction === "FINAL" ? "FINAL" : "DRAFT", sendMail: s.sendMail,
    incomeGrouping: s.incomeGrouping === "DAILY" ? "DAILY" : "SINGLE", autoBook: s.autoBook, recordPayments: s.recordPayments, goodsKind: s.goodsKind === "SERVICE" ? "SERVICE" : "GOODS", syncProducts: s.syncProducts, deductStock: s.deductStock,
    importFrom: s.importFrom === null ? null : berlinDateKey(s.importFrom), lastRunAt: s.lastRunAt, lastRunOk: s.lastRunOk, lastRunError: s.lastRunError === null ? null : shopErrorText(s.lastRunError),
  };
}

const REVIEW: Prisma.ShopOrderWhereInput = { OR: [{ state: { in: ["REVIEW", "FAILED"] } }, { refunds: { some: { state: { in: ["REVIEW", "FAILED"] } } } }] };

export interface ShopCard extends ShopView {
  orders: number;
  review: number;
}

export async function listShops(orgId: string): Promise<ShopCard[]> {
  const rows = await dbInternal.shopConnection.findMany({ where: { orgId, status: { not: "REMOVED" } }, orderBy: { createdAt: "asc" } });
  return Promise.all(
    rows.map(async (r) => {
      const [orders, review] = await Promise.all([dbInternal.shopOrder.count({ where: { connectionId: r.id } }), dbInternal.shopOrder.count({ where: { connectionId: r.id, ...REVIEW } })]);
      return { ...shopView(r), orders, review };
    }),
  );
}

export const shopOrderQuerySchema = z
  .object({
    status: z.enum(SHOP_ORDER_FILTERS, "Status: ungültig.").default("all"),
    q: z.string().trim().max(100).default(""),
    shopId: z.string().max(64).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(SHOP_ORDER_PAGE_SIZE),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export type ShopOrderQuery = z.input<typeof shopOrderQuerySchema>;

const filterWhere = (f: ShopOrderFilter): Prisma.ShopOrderWhereInput =>
  f === "review" ? REVIEW : f === "open" ? { state: { in: ["OPEN", "WAITING"] } } : f === "done" ? { state: "DONE" } : f === "ignored" ? { state: "IGNORED" } : {};

function searchWhere(q: string): Prisma.ShopOrderWhereInput {
  if (q === "") return {};
  const cents = parseDecimalInput(q, 2);
  return { OR: [{ number: ciContains(q) }, { buyerName: ciContains(q) }, { transactionId: q }, ...(cents !== null ? [{ grossCents: cents }] : [])] };
}

const ORDER_SELECT = {
  id: true, connectionId: true, number: true, externalId: true, orderedAt: true, paidAt: true, externalStatus: true, currency: true, netCents: true, taxCents: true, grossCents: true, buyerName: true, buyerCountry: true, paymentLabel: true, paymentMethod: true, transactionId: true,
  feeCents: true, state: true, reasonCode: true, reasonText: true, updatedAt: true, connection: { select: { name: true, provider: true } },
  invoice: { select: { id: true, number: true, status: true } }, income: { select: { id: true, status: true, _count: { select: { shopOrders: true } } } },
  refunds: { orderBy: { refundedAt: "asc" as const }, select: { id: true, refundedAt: true, grossCents: true, state: true, reasonCode: true, reasonText: true, creditInvoice: { select: { id: true, number: true } }, income: { select: { id: true, kind: true } } } },
} as const satisfies Prisma.ShopOrderSelect;
type OrderRow = Prisma.ShopOrderGetPayload<{ select: typeof ORDER_SELECT }>;

export interface ShopProblem {
  code: string;
  text: string;
  link: { href: string; label: string } | null;
}

export interface ShopRefundItem {
  id: string;
  refundedAt: Date;
  grossCents: number;
  state: string;
  problem: ShopProblem | null;
  creditInvoice: { id: string; number: string | null } | null;
  income: { id: string } | null;
  /** „Gutschrift schreiben“ ist moeglich. */
  canCredit: boolean;
}

export interface ShopOrderItem {
  id: string;
  shopId: string;
  shopName: string;
  provider: string;
  externalId: string;
  number: string;
  orderedAt: Date;
  paidAt: Date | null;
  shopStatus: string;
  currency: string;
  netCents: number;
  taxCents: number;
  grossCents: number;
  buyerName: string | null;
  buyerCountry: string | null;
  payment: string | null;
  transactionId: string | null;
  feeCents: number | null;
  state: ShopOrderState;
  problem: ShopProblem | null;
  /** Die Bestellung oder eine ihrer Erstattungen wartet auf den Nutzer. */
  needsUser: boolean;
  canDraft: boolean;
  canRetry: boolean;
  invoice: { id: string; number: string | null; status: string } | null;
  income: { id: string; status: string; orders: number } | null;
  refunds: ShopRefundItem[];
}

const WAITS = new Set(["REVIEW", "FAILED"]);

function problemOf(r: { state: string; reasonCode: string | null; reasonText: string | null }): ShopProblem | null {
  if (r.reasonCode === null) return null;
  // Eigene Meldungen nennen den genauen Grund, zum Beispiel eine fehlende Steuernummer.
  return { code: r.reasonCode, text: r.reasonText ?? shopReasonText(r.reasonCode), link: WAITS.has(r.state) ? (SHOP_REASON_LINK[r.reasonCode as ShopReason] ?? null) : null };
}

function itemOf(r: OrderRow): ShopOrderItem {
  const booked = r.invoice !== null || r.income !== null;
  const after = r.reasonCode === "CHANGED_AFTER" || r.reasonCode === "CANCELLED_AFTER";
  return {
    id: r.id, shopId: r.connectionId, shopName: r.connection.name, provider: r.connection.provider, externalId: r.externalId, number: r.number, orderedAt: r.orderedAt, paidAt: r.paidAt, shopStatus: r.externalStatus, currency: r.currency, netCents: r.netCents, taxCents: r.taxCents, grossCents: r.grossCents,
    buyerName: r.buyerName, buyerCountry: r.buyerCountry, payment: r.paymentLabel, transactionId: r.transactionId, feeCents: r.feeCents, state: r.state as ShopOrderState, problem: problemOf(r),
    needsUser: WAITS.has(r.state) || r.refunds.some((x) => WAITS.has(x.state)),
    canDraft: r.state === "REVIEW" && !booked && SHOP_DRAFT_POSSIBLE.has(r.reasonCode as ShopReason),
    canRetry: (WAITS.has(r.state) && !after) || (r.state === "IGNORED" && r.reasonCode === "BY_USER") || r.refunds.some((x) => WAITS.has(x.state) && x.reasonCode !== "REFUND_ORDER_UNKNOWN"),
    invoice: r.invoice, income: r.income === null ? null : { id: r.income.id, status: r.income.status, orders: r.income._count.shopOrders },
    refunds: r.refunds.map((x) => ({
      id: x.id, refundedAt: x.refundedAt, grossCents: x.grossCents, state: x.state, problem: problemOf(x), creditInvoice: x.creditInvoice, income: x.income === null ? null : { id: x.income.id },
      canCredit: WAITS.has(x.state) && r.invoice !== null && r.invoice.status !== "DRAFT",
    })),
  };
}

export async function listShopOrders(orgId: string, raw: ShopOrderQuery): Promise<{ rows: ShopOrderItem[]; total: number; limit: number; offset: number }> {
  const q = shopOrderQuerySchema.parse(raw);
  const where: Prisma.ShopOrderWhereInput = { orgId, ...(q.shopId ? { connectionId: q.shopId } : {}), AND: [filterWhere(q.status), searchWhere(q.q)] };
  const [rows, total] = await Promise.all([dbInternal.shopOrder.findMany({ where, select: ORDER_SELECT, orderBy: [{ orderedAt: "desc" }, { id: "desc" }], take: q.limit, skip: q.offset }), dbInternal.shopOrder.count({ where })]);
  return { rows: rows.map(itemOf), total, limit: q.limit, offset: q.offset };
}

export async function getShopOrder(orgId: string, id: string): Promise<ShopOrderItem> {
  const row = await dbInternal.shopOrder.findFirst({ where: { id, orgId }, select: ORDER_SELECT });
  if (!row) throw new NotFoundError("Bestellung nicht gefunden.");
  return itemOf(row);
}

export async function shopCounts(shopId: string): Promise<{ review: number; open: number }> {
  const [review, open] = await Promise.all([dbInternal.shopOrder.count({ where: { connectionId: shopId, ...REVIEW } }), dbInternal.shopOrder.count({ where: { connectionId: shopId, ...filterWhere("open") } })]);
  return { review, open };
}

export const shopRuns = (shopId: string, take = 10) =>
  dbInternal.shopRun.findMany({ where: { connectionId: shopId }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], take, select: { id: true, trigger: true, startedAt: true, finishedAt: true, errorCode: true, ordersRead: true, ordersNew: true, done: true, review: true, failed: true } });

export interface ShopFeeMonth {
  month: string;
  label: string;
  feeCents: number;
  orders: number;
}

/** Gebuehren, die der Shop je Bestellung nennt, je Monat und Zahlungsart. Ein Vorschlag: gebucht wird der Beleg des Zahlungsdienstes. */
export async function shopFees(shopId: string, months = 6, now: Date = new Date()): Promise<ShopFeeMonth[]> {
  const from = new Date(now.getTime() - months * 31 * 86_400_000);
  const rows = await dbInternal.shopOrder.findMany({ where: { connectionId: shopId, feeCents: { gt: 0 }, paidAt: { gte: from }, state: { not: "IGNORED" } }, select: { paidAt: true, paymentLabel: true, feeCents: true } });
  const sums = new Map<string, ShopFeeMonth>();
  for (const r of rows) {
    const month = berlinDateKey(r.paidAt!).slice(0, 7);
    const label = r.paymentLabel ?? "Zahlungsdienst";
    const s = sums.get(`${month}|${label}`) ?? { month, label, feeCents: 0, orders: 0 };
    sums.set(`${month}|${label}`, { ...s, feeCents: s.feeCents + (r.feeCents ?? 0), orders: s.orders + 1 });
  }
  return [...sums.values()].sort((a, b) => (a.month === b.month ? a.label.localeCompare(b.label, "de") : a.month < b.month ? 1 : -1));
}

export type PreviewKey = `${"INVOICE" | "INCOME"}:${"GOODS" | "SERVICE"}`;
export interface ShopPreviewRow {
  number: string;
  orderedAt: string;
  buyerName: string | null;
  grossCents: number;
  currency: string;
  /** Je Einstellung: null = geht ohne Rueckfrage, sonst der Grund. */
  problems: Record<PreviewKey, string | null>;
  waiting: boolean;
  cancelled: boolean;
}
export type ShopPreview = { ok: true; rows: ShopPreviewRow[] } | { ok: false; error: string };

/** Die letzten Bestellungen samt Antwort auf „Was wuerde daraus?“. Speichert nichts. */
export async function previewShop(orgId: string, id: string, opts: { now?: Date; deps?: ShopDeps } = {}): Promise<ShopPreview> {
  const now = opts.now ?? new Date();
  try {
    const shop = await findShop(orgId, id);
    const orders = await previewOrders(orgId, id, 5, { now, deps: opts.deps });
    const { tax } = await loadWork(shop, now);
    return {
      ok: true,
      rows: orders.map((o) => {
        const problem = (mode: "INVOICE" | "INCOME", goodsKind: "GOODS" | "SERVICE"): string | null => {
          const v = classifyShopOrder(o, { ...tax, mode, goodsKind });
          return v.ok ? null : shopReasonText(v.reason);
        };
        return {
          number: o.number, orderedAt: o.orderedAt, buyerName: o.buyer.billing.company ?? o.buyer.billing.name, grossCents: o.grossCents, currency: o.currency, waiting: o.phase === "WAITING", cancelled: o.phase === "CANCELLED",
          problems: { "INVOICE:GOODS": problem("INVOICE", "GOODS"), "INVOICE:SERVICE": problem("INVOICE", "SERVICE"), "INCOME:GOODS": problem("INCOME", "GOODS"), "INCOME:SERVICE": problem("INCOME", "SERVICE") },
        };
      }),
    };
  } catch (e) {
    if (e instanceof NotFoundError) throw e;
    if (!(e instanceof ShopError)) console.error("Onlineshop: Vorschau fehlgeschlagen", e instanceof Error ? e.name : "unbekannt");
    return { ok: false, error: shopErrorText(e instanceof ShopError ? e.code : "INTERNAL") };
  }
}
