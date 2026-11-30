/**
 * Abhaengige Buchungsaufgaben freigeben: Eine Aufgabe, die auf die Buchung einer anderen Herkunft wartet
 * (BLOCKED `DEPENDENCY`: Zahlung auf ihre Rechnung, Gegenbuchung auf die Originalzahlung, Gutschrift auf die korrigierte
 * Rechnung), wird wieder PENDING, sobald diese Buchung im Journal steht. So haengt der naechste Versuch nicht davon ab,
 * dass eine andere Aufgabe erledigt wird (Journal-Schreiber ohne Aufgabe rufen diese Funktion ebenfalls auf).
 * Nur innerhalb der buchenden Transaktion (unter Org-Sperre) aufrufen.
 */
import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

/** Setzt die auf `origin`/`originId` wartenden Aufgaben auf PENDING; liefert deren Zahl. */
export async function releaseDependentTasksWithinTx(tx: Tx, orgId: string, origin: "INVOICE" | "PAYMENT", originId: string): Promise<number> {
  const or: Prisma.PostingTaskWhereInput[] = [];
  if (origin === "INVOICE") {
    const payments = await tx.payment.findMany({ where: { invoiceId: originId, invoice: { orgId } }, select: { id: true } });
    const credits = await tx.invoice.findMany({ where: { orgId, correctsInvoiceId: originId }, select: { id: true } });
    if (payments.length > 0) or.push({ origin: "PAYMENT", originId: { in: payments.map((p) => p.id) } });
    if (credits.length > 0) or.push({ origin: "INVOICE", originId: { in: credits.map((c) => c.id) } });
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
