/** „Ich schreibe die Rechnung hier“: aus einer Bestellung wird eine Rechnung, als Entwurf oder fertig, auf Wunsch per Mail. */
import type { ShopOrder } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { EU_COUNTRY_CODES } from "@/lib/tax";
import { isDirectMethod } from "@/lib/shop/payment-method";
import type { ShopOrderData } from "@/lib/shop/types";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { recordPayment } from "@/domain/invoice/payment";
import { withSchemeNotice } from "@/domain/invoice/mandatory";
import { payableBaseCents } from "@/domain/invoice/amounts";
import { dispatchAutoSendForInvoice, enqueueAutoSendWithinTx } from "@/domain/recurring/auto-send";
import { createInvoiceSchema } from "@/schemas";
import { priceLine, settledLines, spreadDiscounts } from "./build";
import { classifyShopOrder, draftScheme, type ShopTaxResult } from "./classify";
import { claimOrder, orderData, SHOP_PAYMENT_PROVIDER, ShopStop, type ShopWork, type Tx } from "./context";
import { shopBuyer, type ShopBuyer } from "./customer";
import { recordedTx } from "@/domain/audit/record";

/** Artikel dieses Programms je Artikelnummer; eine doppelt vergebene Nummer ist nicht eindeutig und faellt weg. */
export async function productsBySku(tx: Tx | typeof dbInternal, orgId: string, skus: readonly (string | null)[]): Promise<Map<string, { id: string; unit: string }>> {
  const list = [...new Set(skus.filter((s): s is string => s !== null && s !== ""))];
  const rows = list.length === 0 ? [] : await tx.product.findMany({ where: { orgId, articleNumber: { in: list } }, select: { id: true, unit: true, articleNumber: true } });
  const out = new Map<string, { id: string; unit: string }>();
  for (const r of rows) if (rows.filter((x) => x.articleNumber === r.articleNumber).length === 1) out.set(r.articleNumber!, { id: r.id, unit: r.unit });
  return out;
}

async function inputOf(tx: Tx, w: ShopWork, o: ShopOrderData, tax: ShopTaxResult, buyer: ShopBuyer) {
  const settled = settledLines(o);
  const { lines, names } = spreadDiscounts(settled.lines);
  const products = w.shop.deductStock ? await productsBySku(tx, w.shop.orgId, lines.map((l) => (l.kind === "ITEM" ? l.sku : null))) : new Map<string, { id: string; unit: string }>();
  const abroad = tax.country !== "DE" && EU_COUNTRY_CODES.has(tax.country) && tax.scheme === "REGULAR";
  const label = o.payment.label;
  const paid = o.paidAt !== null && !isDirectMethod(o.payment.method);
  const method = paid ? await tx.paymentMethod.findFirst({ where: { orgId: w.shop.orgId, code: o.payment.method, isActive: true }, select: { id: true } }) : null;
  const notes = withSchemeNotice(names.length === 0 ? undefined : `Abgezogen sind: ${names.join(", ")}.`.slice(0, 500), tax.scheme, resolveDocLanguage(buyer.language));
  const input = createInvoiceSchema.parse({
    customerId: buyer.customerId, taxScheme: tax.scheme, currency: o.currency, issueDate: w.now, deliveryDate: new Date(o.paidAt ?? o.orderedAt), orderNumber: o.number, internalReference: `${w.shop.name} ${o.number}`.slice(0, 100),
    ...(notes ? { notes } : {}), billingAddressId: buyer.billingAddressId, shippingAddressId: buyer.shippingAddressId, ...(method ? { paymentMethodId: method.id } : {}),
    ...(paid ? { paymentTerms: label ? `Bereits bezahlt über ${label}. Bitte nicht noch einmal überweisen.` : "Bereits bezahlt. Bitte nicht noch einmal überweisen." } : {}),
    lines: lines.map((l) => {
      const p = priceLine(l);
      const product = l.kind === "ITEM" && l.sku !== null ? products.get(l.sku) : undefined;
      return {
        lineType: "ITEM", description: p.lump ? `${l.quantityMilli / 1000} × ${l.title}` : l.title, quantityMilli: p.quantityMilli, unit: product?.unit ?? "C62", unitNetPriceCents: p.unitNetPriceCents, unitNetPriceMilliCents: p.unitNetPriceMilliCents, discountCents: l.discountCents,
        taxRate: l.taxRate, ...(l.sku ? { articleNumber: l.sku.slice(0, 60) } : {}), ...(product && !p.lump ? { productId: product.id } : {}),
        ...(abroad ? { ossCategory: w.tax.goodsKind === "GOODS" ? "GOODS_DISTANCE" : "ELECTRONIC_SERVICE" } : {}),
      };
    }),
  });
  return { input, grossCents: settled.grossCents, rates: [...new Set(lines.map((l) => l.taxRate))] };
}

/** Zahlung, die mit der Rechnung eingetragen wird; null, wenn das Geld direkt aufs Konto kommt und der Bankabgleich sie findet. */
async function paymentOf(w: ShopWork, o: ShopOrderData) {
  if (!w.shop.recordPayments || o.paidAt === null || isDirectMethod(o.payment.method)) return null;
  const known = new Set((await dbInternal.paymentMethod.findMany({ where: { orgId: w.shop.orgId }, select: { code: true } })).map((m) => m.code));
  return { method: [o.payment.method, "ONLINE", "OTHER"].find((c) => known.has(c)) ?? "OTHER", paidAt: new Date(o.paidAt), ...(o.payment.transactionId ? { reference: o.payment.transactionId } : {}), note: `${w.shop.name}, Bestellung ${o.number}`.slice(0, 500) };
}

const paymentKey = (orderId: string) => ({ provider: SHOP_PAYMENT_PROVIDER, providerPaymentId: orderId });

/** Rechnung zu einer Bestellung anlegen. `draftOnly`: trotz offener Frage als Entwurf, der Nutzer prueft selbst. */
export async function invoiceForOrder(w: ShopWork, row: ShopOrder, draftOnly = false): Promise<{ invoiceId: string }> {
  const o = orderData(row);
  const verdict = classifyShopOrder(o, w.tax);
  if (!verdict.ok && !draftOnly) throw new ShopStop(verdict.reason, verdict.ignore);
  const tax = verdict.ok ? verdict.tax : draftScheme(o, w.tax);
  const orgId = w.shop.orgId;

  if (draftOnly || w.shop.invoiceAction !== "FINAL") {
    const draft = await withChangeLogRetry(() =>
      dbInternal.$transaction(
        async (tx) => {
          await lockOrganization(tx, orgId);
          const { input, grossCents, rates } = await inputOf(tx, w, o, tax, await shopBuyer(tx, orgId, o, w.actor));
          const inv = await createDraftInvoiceWithinTx(tx, orgId, input, { actor: w.actor, now: w.now, grossTargetCents: grossCents, inheritedTaxRates: rates });
          await claimOrder(tx, row.id, { invoiceId: inv.id, paymentAt: null, processedAt: w.now });
          return inv;
        },
        { timeout: 20_000, maxWait: 10_000 },
      ),
    );
    return { invoiceId: draft.id };
  }

  // Der Kunde entsteht vorher: Scheitert die Rechnung, bleibt er stehen und wird beim naechsten Versuch wiedergefunden.
  const prepared = await recordedTx(orgId, async (tx) => {
    const buyer = await shopBuyer(tx, orgId, o, w.actor);
    return { buyer, ...(await inputOf(tx, w, o, tax, buyer)) };
  });
  const payment = await paymentOf(w, o);
  const mail = w.shop.sendMail && prepared.buyer.hasEmail;
  const done = await createInvoiceComplete(orgId, prepared.input, {
    actor: w.actor, createdBy: "scheduler", now: w.now, grossTargetCents: prepared.grossCents, inheritedTaxRates: prepared.rates,
    ...(payment ? { payment, paymentProvider: paymentKey(row.id) } : {}),
    beforeCommit: async (tx, r) => {
      if (payableBaseCents(r.invoice) !== prepared.grossCents) throw new ShopStop("SUM_MISMATCH");
      await claimOrder(tx, row.id, { invoiceId: r.invoice.id, paymentAt: payment ? w.now : null, processedAt: w.now });
      if (mail) await enqueueAutoSendWithinTx(tx, { orgId, invoiceId: r.invoice.id, recurringId: null, now: w.now });
    },
  });
  if (mail) await dispatchAutoSendForInvoice(done.invoice.id, w.now, w.mail);
  return { invoiceId: done.invoice.id };
}

/** Bezahlte Bestellungen, deren Rechnung inzwischen fertig ist (aus einem Entwurf) oder erst spaeter bezahlt wurde. */
export async function settleInvoices(w: ShopWork): Promise<number> {
  if (!w.shop.recordPayments) return 0;
  const rows = await dbInternal.shopOrder.findMany({
    where: { connectionId: w.shop.id, paymentAt: null, paidAt: { not: null }, invoice: { status: { in: ["FINALIZED", "SENT", "PARTIALLY_PAID"] } } },
    include: { invoice: { select: { id: true, paidAmountCents: true, grossTotalCents: true, payableCents: true } } }, take: 200, orderBy: { orderedAt: "asc" },
  });
  let n = 0;
  for (const r of rows) {
    const o = orderData(r);
    const p = await paymentOf(w, o);
    if (p === null || r.invoice === null) continue;
    const open = payableBaseCents(r.invoice) - r.invoice.paidAmountCents;
    try {
      if (open > 0) await recordPayment(r.invoice.id, { ...p, amountCents: Math.min(open, r.grossCents), isSkonto: false, applySkonto: false }, { actor: w.actor, now: w.now, orgId: w.shop.orgId, createdBy: "scheduler", ...paymentKey(r.id) });
      await dbInternal.shopOrder.update({ where: { id: r.id }, data: { paymentAt: w.now } });
      n += 1;
    } catch (e) {
      console.error("Onlineshop: Zahlung nicht eingetragen", e instanceof Error ? e.name : "unbekannt");
    }
  }
  return n;
}
