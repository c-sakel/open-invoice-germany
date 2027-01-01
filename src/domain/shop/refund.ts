/**
 * Erstattungen nachfuehren. Der Shop hat das Geld schon zurueckgegeben; hier folgt der Beleg dazu.
 *
 * - Rechnung: Gutschrift zur Rechnung, samt Gegenbuchung der Zahlung aus dem Shop. Von selbst nur, wenn der Nutzer fertige Rechnungen
 *   gewaehlt hat; sonst wartet sie auf einen Klick.
 * - Einnahme: ein Entwurf wird kleiner, eine gebuchte Einnahme bekommt eine Korrektur am Tag der Erstattung (§ 17 UStG).
 * Jeder Schritt laesst sich nach einem Abbruch wiederholen, ohne doppelt zu buchen.
 */
import type { ShopOrder, ShopRefund } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { taxOf } from "@/lib/tax-rate";
import type { ShopRefundData } from "@/lib/shop/types";
import { createPartialCreditNote, type PartialCreditLine } from "@/domain/invoice/credit";
import { alreadyReversedCents, reversePaymentWithinTx } from "@/domain/invoice/payment-reversal";
import { confirmIncome, createIncome, setIncomeDiscarded, updateIncome } from "@/domain/income/save";
import { ACTIVE_INCOME_PAYMENT, INCOME_OPEN_SELECT, openOf } from "@/domain/income/open";
import { recordIncomePayment, reverseIncomePayment } from "@/domain/income/payment";
import type { IncomeSaveInput } from "@/schemas/income";
import type { RatePart } from "./build";
import { classifyShopOrder, draftScheme, type ShopTaxResult } from "./classify";
import { orderData, refundData, SHOP_PAYMENT_PROVIDER, ShopStop, type ShopWork, type Tx } from "./context";
import { isGroupable, partsOfGross } from "./income";
import { refundParts } from "./refund-parts";

type RefundRow = ShopRefund & { order: ShopOrder };

const OPEN_STATES = ["OPEN", "REVIEW", "FAILED"];

/** Erstattung als erledigt melden; wirft, wenn sie schon vergeben ist (dann wird der Beleg zurueckgerollt). */
async function claimRefund(tx: Tx, id: string, data: { creditInvoiceId?: string; incomeId?: string; state: "DONE" | "OPEN" }, now: Date): Promise<void> {
  const r = await tx.shopRefund.updateMany({ where: { id, creditInvoiceId: null, incomeId: null, state: { in: OPEN_STATES } }, data: { ...data, reasonCode: null, reasonText: null, processedAt: now } });
  if (r.count !== 1) throw new Error("Shop-Erstattung ist schon erledigt");
}

const reasonOf = (row: RefundRow): string => `Erstattung im Onlineshop, Bestellung ${row.order.number}`.slice(0, 300);

/** Gutschrift zur Rechnung. */
async function creditInvoice(w: ShopWork, row: RefundRow, data: ShopRefundData, tax: ShopTaxResult): Promise<void> {
  const orgId = w.shop.orgId;
  const invoice = await dbInternal.invoice.findFirstOrThrow({
    where: { id: row.order.invoiceId!, orgId },
    select: {
      id: true, status: true,
      payments: { where: { provider: SHOP_PAYMENT_PROVIDER, kind: "PAYMENT" }, select: { id: true, amountCents: true } },
      lines: { where: { lineType: "ITEM" }, orderBy: { position: "asc" }, select: { id: true, description: true, quantityMilli: true, unit: true, unitNetPriceCents: true, unitNetPriceMilliCents: true, discountPermille: true, discountCents: true, taxRate: true, taxCategory: true, lineNetCents: true } },
    },
  });
  if (invoice.status === "DRAFT") throw new ShopStop("REFUND_DRAFT");
  const credits = await dbInternal.invoice.count({ where: { orgId, correctsInvoiceId: invoice.id, type: "CREDIT_NOTE", status: { not: "DRAFT" } } });
  const full = data.grossCents === row.order.grossCents && credits === 0 && invoice.lines.every((l) => l.lineNetCents >= 0);
  const parts = full ? [] : refundParts(orderData(row.order), data, tax);
  const lines: PartialCreditLine[] = full
    ? invoice.lines.map((l) => ({
        description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, unitNetPriceMilliCents: l.unitNetPriceMilliCents, discountPermille: l.discountPermille, discountCents: l.discountCents,
        taxRate: l.taxRate, taxCategory: l.taxCategory, sourceLineId: l.id,
      }))
    : parts.map((p) => ({ description: `Erstattung zur Bestellung ${row.order.number}`, quantityMilli: 1000, unit: "C62", unitNetPriceCents: p.netCents, taxRate: p.taxRate }));
  const grossCents = full ? data.grossCents : parts.reduce((s, p) => s + p.netCents + taxOf(p.netCents, p.taxRate), 0);
  await createPartialCreditNote(invoice.id, { lines }, {
    actor: w.actor, now: w.now, orgId,
    // Der Shop hat die Zahlung zurueckgegeben: erst die Gegenbuchung, dann mindert die Gutschrift den wieder offenen Betrag.
    prepare: async (tx) => {
      const own = invoice.payments[0];
      if (!own) return;
      const rest = own.amountCents - (await alreadyReversedCents(tx, own.id));
      const amountCents = Math.min(rest, grossCents);
      if (amountCents > 0) await reversePaymentWithinTx(tx, own.id, { amountCents, reason: reasonOf(row) }, { actor: w.actor, orgId, now: w.now, createdBy: "scheduler", reversedAt: row.refundedAt });
    },
    beforeCommit: (tx, creditInvoiceId) => claimRefund(tx, row.id, { creditInvoiceId, state: "DONE" }, w.now),
  });
}

const EDIT_SELECT = {
  id: true, kind: true, status: true, number: true, issueDate: true, deliveryDate: true, deliveryEnd: true, dueDate: true, customerId: true, buyerName: true, buyerVatId: true, buyerCountry: true, ossKind: true, taxScheme: true, description: true, note: true,
  lines: { orderBy: { position: "asc" as const }, select: { taxRate: true, netCents: true, taxCents: true } },
} as const;

/** Korrektur zur Einnahme. */
async function correctIncome(w: ShopWork, row: RefundRow, data: ShopRefundData, tax: ShopTaxResult): Promise<void> {
  const orgId = w.shop.orgId;
  const now = { now: w.now };
  const incomeId = row.order.incomeId!;
  const income = await dbInternal.externalIncome.findFirstOrThrow({ where: { id: incomeId, orgId }, select: EDIT_SELECT });
  if (income.status === "DISCARDED") {
    await dbInternal.shopRefund.update({ where: { id: row.id }, data: { state: "IGNORED", reasonCode: "INCOME_DISCARDED", processedAt: w.now } });
    return;
  }
  const parts = row.incomeId === null ? refundParts(orderData(row.order), data, tax) : [];

  if (income.status === "DRAFT") {
    const rest = new Map<number, number>();
    for (const l of income.lines) rest.set(l.taxRate, (rest.get(l.taxRate) ?? 0) + l.netCents + l.taxCents);
    for (const p of parts) rest.set(p.taxRate, (rest.get(p.taxRate) ?? 0) - p.netCents - p.taxCents);
    if ([...rest.values()].some((v) => v < 0)) throw new ShopStop("REFUND_TOO_HIGH");
    const lines: RatePart[] = partsOfGross(rest);
    const withinTx = (tx: Tx) => claimRefund(tx, row.id, { incomeId, state: "DONE" }, w.now);
    if (lines.length === 0) return setIncomeDiscarded(orgId, incomeId, true, w.actor, { ...now, withinTx });
    const day = (d: Date | null): string | null => (d === null ? null : berlinDateKey(d));
    return updateIncome(
      orgId, incomeId,
      {
        kind: income.kind, number: income.number, customerId: income.customerId, buyerName: income.buyerName, buyerVatId: income.buyerVatId, buyerCountry: income.buyerCountry, ossKind: income.ossKind, taxScheme: income.taxScheme, note: income.note,
        issueDate: day(income.issueDate), deliveryDate: day(income.deliveryDate), deliveryEnd: day(income.deliveryEnd), dueDate: day(income.dueDate), lines, description: `${income.description ?? ""}, Erstattung abgezogen`.slice(0, 500),
      } as IncomeSaveInput,
      w.actor, { ...now, withinTx },
    );
  }

  if (row.incomeId === null) {
    const payments = await dbInternal.externalIncomePayment.findMany({ where: { orgId, incomeId, ...ACTIVE_INCOME_PAYMENT }, select: { id: true, paidAt: true, method: true, bankAssignment: { select: { id: true } } } });
    // Nur eigene Eintraege zuruecknehmen. Was ueber das Bankkonto zugeordnet ist, gehoert dem Bankabgleich.
    if (payments.some((p) => p.method !== "ONLINE" || p.bankAssignment !== null)) throw new ShopStop("REFUND_BANK");
    const taxed = income.taxScheme === "REGULAR" && income.ossKind === null && income.lines.some((l) => l.taxCents !== 0);
    const month = berlinDateKey(row.refundedAt).slice(0, 7);
    if (taxed && payments.some((p) => berlinDateKey(p.paidAt).slice(0, 7) !== month)) {
      const year = Number(month.slice(0, 4));
      if (await dbInternal.fiscalYear.findFirst({ where: { orgId, taxation: "IST", year: { gte: year - 1, lte: year } }, select: { id: true } })) throw new ShopStop("REFUND_IST_MONTH");
    }
    try {
      for (const p of payments) await reverseIncomePayment(orgId, incomeId, p.id, { reason: reasonOf(row) }, w.actor, now);
      const open = openOf(await dbInternal.externalIncome.findFirstOrThrow({ where: { id: incomeId, orgId }, select: INCOME_OPEN_SELECT }));
      if (parts.reduce((s, p) => s + p.netCents + p.taxCents, 0) > open) throw new ShopStop("REFUND_TOO_HIGH");
      const count = await dbInternal.shopRefund.count({ where: { orderId: row.orderId, incomeId: { not: null } } });
      const input: IncomeSaveInput = {
        kind: "CREDIT_NOTE", number: `${row.order.number}-E${count + 1}`.slice(0, 100), issueDate: berlinDateKey(row.refundedAt), customerId: income.customerId, buyerName: income.buyerName ?? w.shop.name, buyerVatId: income.buyerVatId, buyerCountry: income.buyerCountry,
        ossKind: income.ossKind as IncomeSaveInput["ossKind"], taxScheme: income.taxScheme as IncomeSaveInput["taxScheme"], lines: parts, description: `Erstattung zur Bestellung ${row.order.number}, ${w.shop.name}`.slice(0, 500), correctsId: incomeId,
      };
      const { id } = await createIncome(orgId, input, w.actor, { ...now, channel: "API", withinTx: (tx, creditId) => claimRefund(tx, row.id, { incomeId: creditId, state: "OPEN" }, w.now) });
      row.incomeId = id;
    } catch (e) {
      await restorePayment(w, row, incomeId);
      throw e;
    }
  }
  const credit = await dbInternal.externalIncome.findFirstOrThrow({ where: { id: row.incomeId, orgId }, select: { status: true } });
  if (credit.status === "DRAFT") await confirmIncome(orgId, row.incomeId, { acknowledgeDuplicate: true }, w.actor, now);
  await restorePayment(w, row, incomeId);
  await dbInternal.shopRefund.update({ where: { id: row.id }, data: { state: "DONE", reasonCode: null, reasonText: null, processedAt: w.now } });
}

/** Der Teil des Geldes, der geblieben ist, bleibt bezahlt. */
async function restorePayment(w: ShopWork, row: RefundRow, incomeId: string): Promise<void> {
  const first = await dbInternal.shopOrder.findFirst({ where: { incomeId, paymentAt: { not: null }, paidAt: { not: null } }, select: { paidAt: true }, orderBy: { paidAt: "asc" } });
  if (!first?.paidAt) return;
  const open = openOf(await dbInternal.externalIncome.findFirstOrThrow({ where: { id: incomeId, orgId: w.shop.orgId }, select: INCOME_OPEN_SELECT }));
  if (open <= 0) return;
  const tries = await dbInternal.externalIncomePayment.count({ where: { incomeId, orgId: w.shop.orgId } });
  await recordIncomePayment(w.shop.orgId, incomeId, { amountCents: open, paidAt: berlinDateKey(first.paidAt), method: "ONLINE", note: w.shop.name, idempotencyKey: `shop-r-${row.id}-${tries}` }, w.actor, { now: w.now });
}

/** Eine Erstattung bearbeiten. `force`: Der Nutzer hat „Gutschrift schreiben“ angeklickt. */
export async function processRefund(w: ShopWork, row: RefundRow, force = false): Promise<void> {
  const order = row.order;
  const finish = (reasonCode: string) => dbInternal.shopRefund.update({ where: { id: row.id }, data: { state: "IGNORED", reasonCode, processedAt: w.now } });
  if (order.reasonCode === "REFUND_ORDER_UNKNOWN") throw new ShopStop("REFUND_ORDER_UNKNOWN");
  if (order.state === "IGNORED" && order.invoiceId === null && order.incomeId === null) return void (await finish(order.reasonCode ?? "BY_USER"));
  if (order.invoiceId === null && order.incomeId === null) return; // wartet auf die Bestellung
  const o = orderData(order);
  const data = refundData(row);
  const verdict = classifyShopOrder(o, w.tax);
  const tax = verdict.ok ? verdict.tax : draftScheme(o, w.tax);
  if (order.invoiceId !== null) {
    if (!force && w.shop.invoiceAction !== "FINAL") {
      const invoice = await dbInternal.invoice.findFirst({ where: { id: order.invoiceId, orgId: w.shop.orgId }, select: { status: true } });
      throw new ShopStop(invoice?.status === "DRAFT" ? "REFUND_DRAFT" : "REFUND_CREDIT");
    }
    return creditInvoice(w, row, data, tax);
  }
  // Tagessumme: Bis zum Monatsende wird mit Verkaeufen verrechnet.
  if (!force && row.incomeId === null && data.flags.length === 0 && isGroupable(w, o, tax) && !tax.oss && berlinDateKey(row.refundedAt).slice(0, 7) >= berlinDateKey(w.now).slice(0, 7)) {
    refundParts(o, data, tax); // unklare Aufteilung sofort melden
    return;
  }
  return correctIncome(w, row, data, tax);
}
