/**
 * Serialisierer der Onlineshops (`/api/v1/Shop`, `/api/v1/ShopOrder`, MCP): nur lesend, nie Zugangsdaten. Geld als
 * Integer-Cent, Zeitstempel ISO 8601, Tage als Berliner Kalendertag.
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { iso } from "./common";
import { SHOP_PROVIDERS } from "@/lib/shop/types";
import { SHOP_ORDER_STATES, shopErrorText } from "@/domain/shop/texts";
import { shopFees, shopRuns, shopView, type ShopFeeMonth, type ShopOrderItem, type ShopView } from "@/domain/shop/read";
import { findShop } from "@/domain/shop/store";

const cents = z.number().int();

export const shopSchema = z.object({
  id: z.string(),
  objectName: z.literal("Shop"),
  name: z.string(),
  provider: z.enum(SHOP_PROVIDERS),
  host: z.string().nullable().describe("Adresse des Shops; null bei Amazon (Datei)"),
  status: z.enum(["SETUP", "ACTIVE", "PAUSED"]).describe("SETUP = verbunden, aber noch nicht eingeschaltet"),
  mode: z.enum(["INVOICE", "INCOME"]).nullable().describe("INVOICE = Rechnung wird hier geschrieben, INCOME = der Shop schreibt sie, hier landet der Umsatz als Einnahme"),
  invoiceAction: z.enum(["DRAFT", "FINAL"]),
  sendMail: z.boolean(),
  incomeGrouping: z.enum(["SINGLE", "DAILY"]),
  autoBook: z.boolean(),
  recordPayments: z.boolean(),
  importFrom: z.string().nullable().describe("JJJJ-MM-TT; ältere Bestellungen bleiben weg"),
  lastRunAt: z.string().nullable(),
  lastRunOk: z.boolean().nullable(),
  lastRunError: z.string().nullable().describe("Verständlicher Text, nie die rohe Antwort des Shops"),
});

export function serializeShop(s: ShopView) {
  return {
    id: s.id, objectName: "Shop" as const, name: s.name, provider: s.provider, host: s.host, status: s.status as "SETUP" | "ACTIVE" | "PAUSED", mode: s.mode, invoiceAction: s.invoiceAction, sendMail: s.sendMail, incomeGrouping: s.incomeGrouping, autoBook: s.autoBook,
    recordPayments: s.recordPayments, importFrom: s.importFrom, lastRunAt: iso(s.lastRunAt), lastRunOk: s.lastRunOk, lastRunError: s.lastRunError,
  };
}

export const shopDetailSchema = shopSchema.extend({
  runs: z
    .array(z.object({ id: z.string(), trigger: z.string(), startedAt: z.string(), finishedAt: z.string().nullable(), error: z.string().nullable(), ordersRead: z.number().int(), ordersNew: z.number().int(), done: z.number().int(), review: z.number().int(), failed: z.number().int() }))
    .describe("Die letzten 10 Abrufe, neueste zuerst"),
  fees: z.array(z.object({ month: z.string().describe("JJJJ-MM"), payment: z.string(), feeCents: cents, orders: z.number().int() })).describe("Gebühren laut Shop je Monat und Zahlungsart; nur ein Hinweis, nicht gebucht"),
});

type Run = Awaited<ReturnType<typeof shopRuns>>[number];

export function serializeShopDetail(s: ShopView, runs: Run[], fees: ShopFeeMonth[]) {
  return {
    ...serializeShop(s),
    runs: runs.map((r) => ({ id: r.id, trigger: r.trigger, startedAt: r.startedAt.toISOString(), finishedAt: iso(r.finishedAt), error: r.errorCode === null ? null : shopErrorText(r.errorCode), ordersRead: r.ordersRead, ordersNew: r.ordersNew, done: r.done, review: r.review, failed: r.failed })),
    fees: fees.map((f) => ({ month: f.month, payment: f.label, feeCents: f.feeCents, orders: f.orders })),
  };
}

/** Gemeinsam fuer REST und MCP. */
export async function readShopDetail(orgId: string, id: string) {
  const row = await findShop(orgId, id);
  const [runs, fees] = await Promise.all([shopRuns(row.id), shopFees(row.id)]);
  return serializeShopDetail(shopView(row), runs, fees);
}

const problem = z.object({ code: z.string(), message: z.string() }).nullable().describe("Warum etwas wartet oder nicht übernommen wurde");

export const shopOrderSchema = z.object({
  id: z.string(),
  objectName: z.literal("ShopOrder"),
  shopId: z.string(),
  shopName: z.string(),
  provider: z.enum(SHOP_PROVIDERS),
  externalId: z.string().describe("Id der Bestellung im Shop"),
  number: z.string().describe("Bestellnummer, wie der Käufer sie kennt"),
  orderedAt: z.string(),
  paidAt: z.string().nullable(),
  shopStatus: z.string().describe("Status im Shop, unverändert"),
  state: z.enum(SHOP_ORDER_STATES).describe("WAITING = wartet im Shop auf die Zahlung, OPEN = wird verarbeitet, REVIEW = bitte prüfen, DONE = Beleg angelegt, IGNORED = nicht übernommen, FAILED = Fehler"),
  needsUser: z.boolean().describe("Bestellung oder Erstattung wartet auf eine Entscheidung in der Oberfläche"),
  problem,
  currency: z.string(),
  netCents: cents,
  taxCents: cents,
  grossCents: cents,
  buyerName: z.string().nullable(),
  buyerCountry: z.string().nullable(),
  payment: z.string().nullable().describe("Zahlungsart laut Shop"),
  transactionId: z.string().nullable().describe("Kennung des Zahlungsdienstes"),
  feeCents: cents.nullable().describe("Gebühr laut Shop, falls er sie nennt"),
  invoice: z.object({ id: z.string(), number: z.string().nullable(), status: z.string() }).nullable(),
  income: z.object({ id: z.string(), status: z.string(), orders: z.number().int().describe("Anzahl Bestellungen in dieser Einnahme (Tagessumme)") }).nullable(),
  refunds: z.array(
    z.object({ id: z.string(), refundedAt: z.string(), grossCents: cents, state: z.string().describe("OPEN, REVIEW, DONE, IGNORED oder FAILED"), problem, creditInvoice: z.object({ id: z.string(), number: z.string().nullable() }).nullable(), incomeId: z.string().nullable() }),
  ),
});

const problemOf = (p: { code: string; text: string } | null) => (p === null ? null : { code: p.code, message: p.text });

export function serializeShopOrder(o: ShopOrderItem) {
  return {
    id: o.id, objectName: "ShopOrder" as const, shopId: o.shopId, shopName: o.shopName, provider: o.provider as (typeof SHOP_PROVIDERS)[number], externalId: o.externalId, number: o.number, orderedAt: o.orderedAt.toISOString(), paidAt: iso(o.paidAt), shopStatus: o.shopStatus,
    state: o.state, needsUser: o.needsUser, problem: problemOf(o.problem), currency: o.currency, netCents: o.netCents, taxCents: o.taxCents, grossCents: o.grossCents, buyerName: o.buyerName, buyerCountry: o.buyerCountry, payment: o.payment, transactionId: o.transactionId, feeCents: o.feeCents,
    invoice: o.invoice, income: o.income,
    refunds: o.refunds.map((r) => ({ id: r.id, refundedAt: r.refundedAt.toISOString(), grossCents: r.grossCents, state: r.state, problem: problemOf(r.problem), creditInvoice: r.creditInvoice, incomeId: r.income?.id ?? null })),
  };
}
