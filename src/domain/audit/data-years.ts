/** Jahre, zu denen es Belege oder Buchungen gibt: Auswahl fuer das Pruefpaket. Neuestes zuerst, immer mit dem laufenden Jahr. */
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";

export async function auditDataYears(orgId: string, now: Date = new Date()): Promise<number[]> {
  const [invoice, entry, incoming, income, bank] = await Promise.all([
    dbInternal.invoice.findFirst({ where: { orgId, number: { not: null } }, orderBy: { issueDate: "asc" }, select: { issueDate: true } }),
    dbInternal.journalEntry.findFirst({ where: { orgId }, orderBy: { bookingDate: "asc" }, select: { bookingDate: true } }),
    dbInternal.incomingInvoice.findFirst({ where: { orgId }, orderBy: { receivedAt: "asc" }, select: { receivedAt: true } }),
    dbInternal.externalIncome.findFirst({ where: { orgId }, orderBy: { issueDate: "asc" }, select: { issueDate: true } }),
    dbInternal.bankTransaction.findFirst({ where: { orgId }, orderBy: { bookingDate: "asc" }, select: { bookingDate: true } }),
  ]);
  const last = berlinYear(now);
  const first = Math.min(last, ...[invoice?.issueDate, entry?.bookingDate, incoming?.receivedAt, income?.issueDate, bank?.bookingDate].flatMap((d) => (d ? [berlinYear(d)] : [])));
  return Array.from({ length: Math.min(last - first, 40) + 1 }, (_, i) => last - i);
}
