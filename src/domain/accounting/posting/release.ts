/**
 * Abhaengige Buchungsaufgaben freigeben: Eine Aufgabe, die auf die Buchung einer anderen Herkunft wartet
 * (BLOCKED `DEPENDENCY`: Zahlung auf ihre Rechnung, Gegenbuchung auf die Originalzahlung, Gutschrift auf die korrigierte
 * Rechnung, Schlussrechnung auf einen abgezogenen Abschlag), wird wieder PENDING, sobald diese Buchung im Journal steht. So haengt der naechste Versuch nicht davon ab,
 * dass eine andere Aufgabe erledigt wird (Journal-Schreiber ohne Aufgabe rufen diese Funktion ebenfalls auf).
 * Nur innerhalb der buchenden Transaktion (unter Org-Sperre) aufrufen.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { PostingOrigin } from "./enqueue";

type Tx = Prisma.TransactionClient;

/** Setzt die auf `origin`/`originId` wartenden Aufgaben auf PENDING; liefert deren Zahl. */
export async function releaseDependentTasksWithinTx(tx: Tx, orgId: string, origin: PostingOrigin, originId: string): Promise<number> {
  const or: Prisma.PostingTaskWhereInput[] = [];
  if (origin === "INVOICE") {
    const payments = await tx.payment.findMany({ where: { invoiceId: originId, invoice: { orgId } }, select: { id: true } });
    const credits = await tx.invoice.findMany({ where: { orgId, correctsInvoiceId: originId }, select: { id: true } });
    // Schlussrechnungen, die diesen Abschlag abziehen (Soll: Umbuchung der Abschlagssteuer braucht die Abschlagsbuchung).
    const finals = await tx.finalInvoiceDeduction.findMany({
      where: { downpaymentInvoiceId: originId, finalInvoice: { orgId } },
      select: { finalInvoiceId: true },
    });
    const waiting = [...credits.map((c) => c.id), ...finals.map((f) => f.finalInvoiceId)];
    if (payments.length > 0) or.push({ origin: "PAYMENT", originId: { in: payments.map((p) => p.id) } });
    if (waiting.length > 0) or.push({ origin: "INVOICE", originId: { in: [...new Set(waiting)] } });
  } else if (origin === "INCOME") {
    const payments = await tx.externalIncomePayment.findMany({ where: { orgId, incomeId: originId }, select: { id: true } });
    const corrections = await tx.externalIncome.findMany({ where: { orgId, correctsId: originId }, select: { id: true } });
    if (payments.length > 0) or.push({ origin: "INCOME_PAYMENT", originId: { in: payments.map((p) => p.id) } });
    if (corrections.length > 0) or.push({ origin: "INCOME", originId: { in: corrections.map((c) => c.id) } });
  } else if (origin === "INCOME_PAYMENT") {
    const reversals = await tx.externalIncomePayment.findMany({ where: { orgId, reversesPaymentId: originId }, select: { id: true } });
    if (reversals.length > 0) or.push({ origin: "INCOME_PAYMENT", originId: { in: reversals.map((r) => r.id) } });
  } else {
    const reversals = await tx.payment.findMany({ where: { reversesPaymentId: originId, invoice: { orgId } }, select: { id: true } });
    if (reversals.length > 0) or.push({ origin: "PAYMENT", originId: { in: reversals.map((r) => r.id) } });
  }
  if (or.length === 0) return 0;
  const res = await tx.postingTask.updateMany({
    where: { orgId, status: "BLOCKED", reasonCode: "DEPENDENCY", OR: or },
    data: { status: "PENDING", reasonCode: null, reasonText: null },
  });
  return res.count;
}
