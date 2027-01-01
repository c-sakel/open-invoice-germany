/**
 * „Der Shop schreibt die Rechnung“: Der Umsatz wird Einnahme, je Bestellung oder als Tagessumme. Der eigene Nummernkreis bleibt
 * unberuehrt.
 *
 * Ablauf je Einnahme, nach einem Abbruch macht der naechste Lauf an derselben Stelle weiter:
 *   1. Einnahme anlegen und in derselben Transaktion an die Bestellungen binden (Bestellung bleibt „offen“),
 *   2. buchen, falls so eingestellt, 3. Lager abbuchen, 4. Bestellungen fertig melden. Die Zahlung traegt `settleIncomes` ein.
 *
 * Tagessumme: je Tag, Land und Steuerfall eine Einnahme mit einer Zeile je Satz. Nur abgeschlossene Tage. Erstattungen mindern die
 * Verkaeufe des Tages, an dem das Geld zurueckging (§ 17 Abs. 1 Satz 8 UStG). Reicht der Tag nicht, zaehlt der naechste im selben
 * Monat; danach wird es eine Korrektur der urspruenglichen Einnahme (`refund.ts`). Nachzuegler bekommen eine eigene Einnahme fuer ihren Tag.
 * Einzeln bleiben Firmenkunden im EU-Ausland (jede USt-IdNr. gehoert in die Zusammenfassende Meldung) und Zahlungen, die direkt aufs
 * Bankkonto gehen (sie sollen dort einzeln wiedergefunden werden).
 */
import type { ShopOrder } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { countryNameDe } from "@/lib/countries";
import { netForGross } from "@/lib/shop/amounts";
import { isDirectMethod } from "@/lib/shop/payment-method";
import type { ShopOrderData, ShopRefundData } from "@/lib/shop/types";
import { confirmIncome, createIncome } from "@/domain/income/save";
import { ACTIVE_INCOME_PAYMENT, INCOME_OPEN_SELECT, openOf } from "@/domain/income/open";
import { recordIncomePayment } from "@/domain/income/payment";
import { bookStock } from "@/domain/stock/book";
import { ZERO_TAX_SCHEMES } from "@/lib/tax";
import type { IncomeSaveInput } from "@/schemas/income";
import { partsOf, settledLines, type RatePart } from "./build";
import { classifyShopOrder, draftScheme, type ShopTaxResult } from "./classify";
import { claimOrder, failureOf, orderData, refundData, ShopStop, type ShopWork } from "./context";
import { productsBySku } from "./invoice";
import { refundParts } from "./refund-parts";

export const saleDay = (o: Pick<ShopOrderData, "paidAt" | "orderedAt">): string => berlinDateKey(new Date(o.paidAt ?? o.orderedAt));

/** Teile je Satz der Bestellung im gewaehlten Steuerfall. */
export function incomeParts(o: ShopOrderData, tax: ShopTaxResult): RatePart[] {
  const { lines } = settledLines(o, { dropTax: tax.dropTax });
  const parts = partsOf(lines);
  return ZERO_TAX_SCHEMES.has(tax.scheme) ? [{ taxRate: 0, netCents: parts.reduce((s, p) => s + p.netCents, 0), taxCents: 0 }] : parts;
}

const sourceText = (o: ShopOrderData, w: ShopWork): string => `Bestellung ${o.number}, ${w.shop.name}`;

function singleInput(w: ShopWork, o: ShopOrderData, tax: ShopTaxResult): IncomeSaveInput {
  const day = saleDay(o);
  const foreign = tax.scheme === "REGULAR" && !tax.oss && tax.country !== "DE";
  return {
    // Bei Vorkasse und Rechnung steht die Bestellnummer im Verwendungszweck: So findet der Bankabgleich die Zahlung.
    kind: "MARKETPLACE", number: isDirectMethod(o.payment.method) ? o.number : null, issueDate: day, buyerName: o.buyer.billing.company ?? o.buyer.billing.name ?? w.shop.name,
    buyerVatId: tax.scheme === "IG_LIEFERUNG" || tax.scheme === "IG_LEISTUNG" ? tax.vatId : null, buyerCountry: tax.country, ossKind: tax.oss ? w.tax.goodsKind : null, taxScheme: tax.scheme,
    lines: incomeParts(o, tax), description: `${sourceText(o, w)}${foreign ? `, ${countryNameDe(tax.country) ?? tax.country}` : ""}`.slice(0, 500),
  };
}

/** Lager abbuchen; je Bestellung und Zeile hoechstens einmal. Fehlt der Artikel oder fuehrt er keinen Bestand, passiert nichts. */
async function deductStock(w: ShopWork, rows: readonly ShopOrder[]): Promise<void> {
  if (!w.shop.deductStock) return;
  for (const r of rows) {
    const items = orderData(r).lines.filter((l) => l.kind === "ITEM" && l.sku !== null);
    const products = await productsBySku(dbInternal, w.shop.orgId, items.map((l) => l.sku));
    for (const [i, l] of items.entries()) {
      const product = products.get(l.sku!);
      if (!product) continue;
      const tracked = await dbInternal.product.findFirst({ where: { id: product.id, orgId: w.shop.orgId, trackStock: true }, select: { id: true } });
      if (tracked) await bookStock(w.shop.orgId, product.id, { type: "ISSUE", quantityMilli: l.quantityMilli, note: `Bestellung ${r.number}`.slice(0, 200), requestKey: `shop-${r.id}-${i}` }, { actor: w.actor, now: w.now });
    }
  }
}

/** Schritte 2 bis 4 fuer alle Bestellungen einer Einnahme. */
async function finishIncome(w: ShopWork, incomeId: string, book: boolean): Promise<void> {
  const income = await dbInternal.externalIncome.findFirstOrThrow({ where: { id: incomeId, orgId: w.shop.orgId }, select: { status: true } });
  // Jede Bestellung kommt genau einmal: gleiche Betraege sind hier keine Dublette.
  if (book && income.status === "DRAFT") await confirmIncome(w.shop.orgId, incomeId, { acknowledgeDuplicate: true }, w.actor, { now: w.now });
  const rows = await dbInternal.shopOrder.findMany({ where: { connectionId: w.shop.id, incomeId, state: { not: "DONE" } } });
  await deductStock(w, rows);
  await dbInternal.shopOrder.updateMany({ where: { connectionId: w.shop.id, incomeId, state: { not: "DONE" } }, data: { state: "DONE", reasonCode: null, reasonText: null, processedAt: w.now } });
}

export async function incomeForOrder(w: ShopWork, row: ShopOrder, draftOnly = false): Promise<{ incomeId: string }> {
  const book = w.shop.autoBook && !draftOnly;
  if (row.incomeId !== null) {
    await finishIncome(w, row.incomeId, book);
    return { incomeId: row.incomeId };
  }
  const o = orderData(row);
  const verdict = classifyShopOrder(o, w.tax);
  if (!verdict.ok && !draftOnly) throw new ShopStop(verdict.reason, verdict.ignore);
  const tax = verdict.ok ? verdict.tax : draftScheme(o, w.tax);
  const input = singleInput(w, o, tax);
  const vatId = input.buyerVatId;
  const { id } = await createIncome(w.shop.orgId, verdict.ok ? input : { ...input, buyerVatId: vatId && vatId.length <= 30 ? vatId : null }, w.actor, { now: w.now, channel: "API", withinTx: (tx, incomeId) => claimOrder(tx, row.id, { incomeId }) });
  await finishIncome(w, id, book);
  return { incomeId: id };
}

/** Kommt diese Bestellung in eine Tagessumme? */
export function isGroupable(w: ShopWork, o: ShopOrderData, tax: ShopTaxResult): boolean {
  return w.shop.incomeGrouping === "DAILY" && tax.scheme !== "IG_LIEFERUNG" && tax.scheme !== "IG_LEISTUNG" && !isDirectMethod(o.payment.method) && o.paidAt !== null;
}

interface DayOrder {
  row: ShopOrder;
  tax: ShopTaxResult;
  parts: RatePart[];
}
interface DayRefund {
  id: string;
  orderId: string;
  /** Die Bestellung steht schon in einer Einnahme. */
  booked: boolean;
  day: string;
  key: string;
  parts: RatePart[];
}

const groupKey = (t: ShopTaxResult): string => [t.scheme, t.scheme === "REGULAR" ? t.country : "", t.oss ? "OSS" : ""].join("|");
const monthOf = (day: string): string => day.slice(0, 7);
const quarterKey = (day: string): string => `${day.slice(0, 4)}-${Math.ceil(Number(day.slice(5, 7)) / 3)}`;

/** Brutto je Satz aufaddieren. Die Steuer der Tagessumme wird erst am Ende aus dem Brutto gerechnet, sonst sammeln sich Rundungen. */
function addGross(sum: Map<number, number>, parts: readonly RatePart[], sign: 1 | -1): void {
  for (const p of parts) sum.set(p.taxRate, (sum.get(p.taxRate) ?? 0) + sign * (p.netCents + p.taxCents));
}

export function partsOfGross(sum: ReadonlyMap<number, number>): RatePart[] {
  return [...sum]
    .filter(([, gross]) => gross !== 0)
    .map(([taxRate, gross]) => {
      const netCents = netForGross(gross, taxRate) ?? Math.round(gross / (1 + taxRate / 100));
      return { taxRate, netCents, taxCents: gross - netCents };
    })
    .sort((x, y) => y.taxRate - x.taxRate);
}

/** Offene Erstattungen, die sich mit Verkaeufen verrechnen lassen: Bestellung steht schon in einer Einnahme oder gehoert zu diesem Lauf. */
async function openDayRefunds(w: ShopWork, orderIds: readonly string[]): Promise<DayRefund[]> {
  const rows = await dbInternal.shopRefund.findMany({
    where: { orgId: w.shop.orgId, state: { in: ["OPEN", "FAILED"] }, incomeId: null, order: { connectionId: w.shop.id, OR: [{ incomeId: { not: null } }, { id: { in: [...orderIds] } }] } },
    include: { order: true }, orderBy: { refundedAt: "asc" }, take: 2_000,
  });
  const out: DayRefund[] = [];
  for (const r of rows) {
    const o = orderData(r.order);
    const verdict = classifyShopOrder(o, w.tax);
    const tax = verdict.ok ? verdict.tax : draftScheme(o, w.tax);
    const day = berlinDateKey(r.refundedAt);
    // Der One-Stop-Shop berichtigt das Quartal der Lieferung: dann als Korrektur der urspruenglichen Einnahme (`refund.ts`).
    if (!isGroupable(w, o, tax) || (tax.oss && quarterKey(saleDay(o)) !== quarterKey(day))) continue;
    try {
      out.push({ id: r.id, orderId: r.orderId, booked: r.order.incomeId !== null, day, key: groupKey(tax), parts: refundParts(o, refundData(r), tax) });
    } catch (e) {
      // Unklare Aufteilung: `refund.ts` haelt den Grund fest.
      if (!(e instanceof ShopStop)) throw e;
    }
  }
  return out;
}

/** Tagessummen aller Tage vor `before` bilden. `orders` = offene, schon eingeordnete Bestellungen. */
export async function dailyIncomes(w: ShopWork, orders: readonly { row: ShopOrder; tax: ShopTaxResult }[], before: string): Promise<{ incomes: number; orders: number; failed: number }> {
  const days = new Map<string, DayOrder[]>();
  for (const { row, tax } of orders) {
    const o = orderData(row);
    const day = saleDay(o);
    if (day >= before) continue;
    const key = `${day}#${groupKey(tax)}`;
    days.set(key, [...(days.get(key) ?? []), { row, tax, parts: incomeParts(o, tax) }]);
  }
  const result = { incomes: 0, orders: 0, failed: 0 };
  for (const key of [...days.keys()].sort()) {
    const list = days.get(key)!;
    const [day, group] = [key.slice(0, 10), key.slice(11)];
    const tax = list[0]!.tax;
    const sum = new Map<number, number>();
    for (const d of list) addGross(sum, d.parts, 1);
    const taken: DayRefund[] = [];
    const ids = list.map((d) => d.row.id);
    for (const r of await openDayRefunds(w, ids)) {
      if (r.key !== group || r.day > day || monthOf(r.day) !== monthOf(day) || (!r.booked && !ids.includes(r.orderId))) continue;
      // Nur was im Plus bleibt: Kein Satz darf negativ werden, und die Einnahme braucht einen Betrag.
      if (!r.parts.every((p) => (sum.get(p.taxRate) ?? 0) >= p.netCents + p.taxCents)) continue;
      if ([...sum.values()].reduce((n, v) => n + v, 0) <= r.parts.reduce((n, p) => n + p.netCents + p.taxCents, 0)) continue;
      addGross(sum, r.parts, -1);
      taken.push(r);
    }
    const place = tax.country !== "DE" && tax.scheme === "REGULAR" ? `, ${countryNameDe(tax.country) ?? tax.country}` : tax.scheme === "AUSFUHR" ? ", außerhalb der EU" : "";
    const input: IncomeSaveInput = {
      kind: "MARKETPLACE", issueDate: day, buyerName: w.shop.name, buyerCountry: tax.scheme === "AUSFUHR" ? null : tax.country, ossKind: tax.oss ? w.tax.goodsKind : null, taxScheme: tax.scheme,
      lines: partsOfGross(sum),
      description: `Tagessumme ${w.shop.name}${place}: ${list.length === 1 ? "1 Bestellung" : `${list.length} Bestellungen`}${taken.length === 0 ? "" : `, ${taken.length === 1 ? "1 Erstattung" : `${taken.length} Erstattungen`} abgezogen`}`.slice(0, 500),
    };
    try {
      const { id } = await createIncome(w.shop.orgId, input, w.actor, {
        now: w.now, channel: "API",
        withinTx: async (tx, incomeId) => {
          for (const d of list) await claimOrder(tx, d.row.id, { incomeId });
          for (const r of taken) {
            const c = await tx.shopRefund.updateMany({ where: { id: r.id, incomeId: null, state: { in: ["OPEN", "FAILED"] } }, data: { incomeId, state: "DONE", reasonCode: null, reasonText: null, processedAt: w.now } });
            if (c.count !== 1) throw new Error("Shop-Erstattung ist schon verrechnet");
          }
        },
      });
      await finishIncome(w, id, w.shop.autoBook);
      result.incomes += 1;
      result.orders += list.length;
    } catch (e) {
      const f = failureOf(e);
      result.failed += list.length;
      await dbInternal.shopOrder.updateMany({ where: { id: { in: list.map((d) => d.row.id) }, state: { in: ["OPEN", "FAILED"] } }, data: { ...f, attempts: { increment: 1 } } });
    }
  }
  return result;
}

/** Schluessel der Zahlung je Einnahme (Wiederholung legt nichts doppelt an). */
export const incomePaymentKey = (incomeId: string): string => `shop-${incomeId}`;

/** Zahlung an gebuchten Einnahmen eintragen: Das Geld liegt beim Zahlungsdienst und kommt gesammelt aufs Konto. */
export async function settleIncomes(w: ShopWork): Promise<number> {
  if (!w.shop.recordPayments) return 0;
  const rows = await dbInternal.shopOrder.findMany({
    where: { connectionId: w.shop.id, paymentAt: null, paidAt: { not: null }, state: { in: ["DONE", "REVIEW"] }, paymentMethod: { notIn: ["TRANSFER", "CASH"] }, income: { status: "CONFIRMED" } },
    select: { id: true, incomeId: true, paidAt: true }, orderBy: { paidAt: "asc" }, take: 1_000,
  });
  const byIncome = new Map<string, { ids: string[]; day: string }>();
  for (const r of rows) {
    if (r.incomeId === null || r.paidAt === null) continue;
    const g = byIncome.get(r.incomeId) ?? { ids: [], day: berlinDateKey(r.paidAt) };
    g.ids.push(r.id);
    byIncome.set(r.incomeId, g);
  }
  let n = 0;
  for (const [incomeId, g] of byIncome) {
    try {
      const income = await dbInternal.externalIncome.findFirstOrThrow({ where: { id: incomeId, orgId: w.shop.orgId }, select: INCOME_OPEN_SELECT });
      const open = openOf(income);
      const has = await dbInternal.externalIncomePayment.findFirst({ where: { orgId: w.shop.orgId, incomeId, ...ACTIVE_INCOME_PAYMENT }, select: { id: true } });
      if (open > 0 && has === null) await recordIncomePayment(w.shop.orgId, incomeId, { amountCents: open, paidAt: g.day, method: "ONLINE", note: w.shop.name, idempotencyKey: incomePaymentKey(incomeId) }, w.actor, { now: w.now });
      await dbInternal.shopOrder.updateMany({ where: { id: { in: g.ids } }, data: { paymentAt: w.now } });
      n += 1;
    } catch (e) {
      console.error("Onlineshop: Zahlung nicht eingetragen", e instanceof Error ? e.name : "unbekannt");
    }
  }
  return n;
}

