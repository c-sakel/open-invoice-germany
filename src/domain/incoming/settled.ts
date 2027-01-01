/**
 * Gebuchte Belege, die schon bezahlt sind (Zahlung von Hand, aus der Bank oder sofort bezahlt gebucht). Ihr
 * Bearbeitungsstatus bleibt dabei unveraendert; faellig sind sie trotzdem nicht mehr. Teilweise bezahlte bleiben offen.
 */
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { loadSystemAccounts } from "@/domain/accounting/posting/inputs";
import { INCOMING_OPEN_STATUSES } from "./workflow";

const BLOCK = 500;
const ACTIVE = { reversesPaymentId: null, reversedBy: { is: null } } as const satisfies Prisma.IncomingPaymentWhereInput;

/** Offen gebuchte Belege mit Zahlung, bei denen noch ein Rest fehlt. Nur diese stehen einzeln in der Bedingung. */
async function partlyPaidIds(orgId: string, dueBy: Date): Promise<string[]> {
  const rows = await dbInternal.incomingInvoice.findMany({
    where: { orgId, status: { in: [...INCOMING_OPEN_STATUSES] }, dueAt: { not: null, lte: dueBy }, bookedEntryId: { not: null }, bookingMode: "OPEN", payments: { some: ACTIVE } },
    select: { id: true, bookedEntryId: true, payments: { where: ACTIVE, select: { amountCents: true, skontoCents: true, fxDifferenceCents: true } } },
  });
  if (rows.length === 0) return [];
  const payables = (await loadSystemAccounts(dbInternal, orgId)).PAYABLES;
  if (payables === undefined) return [];
  const booked = new Map<string, number>();
  for (let i = 0; i < rows.length; i += BLOCK) {
    const entryIds = rows.slice(i, i + BLOCK).flatMap((r) => (r.bookedEntryId === null ? [] : [r.bookedEntryId]));
    const lines = await dbInternal.journalLine.findMany({ where: { orgId, entryId: { in: entryIds }, accountNumber: payables }, select: { entryId: true, amountCents: true } });
    for (const l of lines) booked.set(l.entryId, (booked.get(l.entryId) ?? 0) + l.amountCents);
  }
  return rows
    .filter((r) => (booked.get(r.bookedEntryId ?? "") ?? 0) > r.payments.reduce((s, p) => s + p.amountCents + p.skontoCents + p.fxDifferenceCents, 0))
    .map((r) => r.id);
}

/** Bedingung „noch zu bezahlen“ fuer Belege, die bis `dueBy` faellig sind. */
export async function unpaidWhere(orgId: string, dueBy: Date): Promise<Prisma.IncomingInvoiceWhereInput> {
  const partly = await partlyPaidIds(orgId, dueBy);
  return {
    OR: [
      { bookedEntryId: null },
      { bookingMode: "OPEN", payments: { none: ACTIVE } },
      ...(partly.length > 0 ? [{ id: { in: partly } }] : []),
    ],
  };
}
