/**
 * Aus gemerkten Bestellungen werden Belege. Laeuft immer unter der Sperre `shops`. Jede Bestellung fuer sich: Ein Fehler haelt die
 * anderen nicht auf und steht danach sichtbar an der Bestellung.
 */
import type { Prisma, ShopOrder } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { linkRecordedPayments } from "@/domain/bank/recorded";
import { ShopStop, failureOf, MAX_ATTEMPTS, orderData, type ShopWork } from "./context";
import { classifyShopOrder, type ShopTaxResult } from "./classify";
import { dailyIncomes, incomeForOrder, isGroupable, settleIncomes } from "./income";
import { invoiceForOrder, settleInvoices } from "./invoice";
import { processRefund } from "./refund";

export interface ProcessResult {
  done: number;
  review: number;
  failed: number;
}

/** Je Lauf hoechstens so viele Bestellungen; der naechste Lauf macht weiter. */
const MAX_ORDERS = 300;
const MAX_ORDERS_DAILY = 3_000;

/** Ganz erstattet, bevor hier etwas entstand: kein Umsatz. */
async function refundedBefore(w: ShopWork, row: ShopOrder): Promise<boolean> {
  if (row.invoiceId !== null || row.incomeId !== null) return false;
  const sum = await dbInternal.shopRefund.aggregate({ where: { orderId: row.id }, _sum: { grossCents: true } });
  if (row.grossCents <= 0 || (sum._sum.grossCents ?? 0) < row.grossCents) return false;
  await dbInternal.$transaction([
    dbInternal.shopOrder.updateMany({ where: { id: row.id, invoiceId: null, incomeId: null }, data: { state: "IGNORED", reasonCode: "REFUNDED_BEFORE", reasonText: null, processedAt: w.now } }),
    dbInternal.shopRefund.updateMany({ where: { orderId: row.id, state: { in: ["OPEN", "FAILED", "REVIEW"] } }, data: { state: "IGNORED", reasonCode: "REFUNDED_BEFORE", reasonText: null, processedAt: w.now } }),
  ]);
  return true;
}

async function orderFailed(row: ShopOrder, e: unknown): Promise<"REVIEW" | "FAILED" | "IGNORED"> {
  const f = failureOf(e);
  await dbInternal.shopOrder.updateMany({ where: { id: row.id, invoiceId: null, state: { in: ["OPEN", "FAILED"] } }, data: { ...f, attempts: { increment: 1 } } });
  return f.state;
}

/** Ein Tag ist abgeschlossen, wenn er vorbei ist und der Shop danach noch einmal gelesen wurde. */
const dayLimit = (w: ShopWork): string => {
  const today = berlinDateKey(w.now);
  if (w.shop.provider === "AMAZON") return today;
  const read = w.shop.syncedUntil === null ? "" : berlinDateKey(w.shop.syncedUntil);
  return read < today ? read : today;
};

/** `only`: nur diese eine Bestellung (Klick des Nutzers). */
export async function processShop(w: ShopWork, only?: string): Promise<ProcessResult> {
  const result: ProcessResult = { done: 0, review: 0, failed: 0 };
  const count = (state: "REVIEW" | "FAILED" | "IGNORED"): void => {
    if (state === "REVIEW") result.review += 1;
    else if (state === "FAILED") result.failed += 1;
  };
  const daily = w.shop.mode === "INCOME" && w.shop.incomeGrouping === "DAILY";
  const where: Prisma.ShopOrderWhereInput = { connectionId: w.shop.id, ...(only ? { id: only } : {}), OR: [{ state: "OPEN" }, { state: "FAILED", attempts: { lt: MAX_ATTEMPTS } }] };
  const rows = await dbInternal.shopOrder.findMany({ where, orderBy: [{ orderedAt: "asc" }, { id: "asc" }], take: daily ? MAX_ORDERS_DAILY : MAX_ORDERS });
  const grouped: { row: ShopOrder; tax: ShopTaxResult }[] = [];
  for (const row of rows) {
    try {
      if (await refundedBefore(w, row)) continue;
      if (w.shop.mode === "INVOICE") await invoiceForOrder(w, row);
      else {
        if (row.incomeId === null) {
          const o = orderData(row);
          const verdict = classifyShopOrder(o, w.tax);
          if (!verdict.ok) throw new ShopStop(verdict.reason, verdict.ignore);
          if (isGroupable(w, o, verdict.tax)) {
            grouped.push({ row, tax: verdict.tax });
            continue;
          }
        }
        await incomeForOrder(w, row);
      }
      result.done += 1;
    } catch (e) {
      count(await orderFailed(row, e));
    }
  }
  if (grouped.length > 0) {
    const r = await dailyIncomes(w, grouped, dayLimit(w));
    result.done += r.orders;
    result.failed += r.failed;
  }
  await settleInvoices(w);
  await settleIncomes(w);
  // Ist PayPal als Konto verbunden: dieselben Zahlungen dort als schon eingetragen verbinden.
  await linkRecordedPayments(w.shop.orgId, { now: w.now });

  const refunds = await dbInternal.shopRefund.findMany({ where: { state: { in: ["OPEN", "FAILED"] }, order: { connectionId: w.shop.id, ...(only ? { id: only } : {}) } }, include: { order: true }, orderBy: { refundedAt: "asc" }, take: MAX_ORDERS_DAILY });
  for (const r of refunds) {
    try {
      await processRefund(w, r);
    } catch (e) {
      count(await refundFailed(r.id, e));
    }
  }
  return result;
}

export async function refundFailed(id: string, e: unknown): Promise<"REVIEW" | "FAILED" | "IGNORED"> {
  const f = failureOf(e);
  await dbInternal.shopRefund.updateMany({ where: { id, state: { in: ["OPEN", "FAILED", "REVIEW"] } }, data: f });
  return f.state;
}
