/**
 * Notizen an der Kundenkarte: frei aenderbar und wirklich loeschbar (kein Buchungsbeleg, DSGVO). Der Text steht nur hier, nicht
 * im Aenderungsprotokoll und nicht in der Benachrichtigung, damit nach dem Loeschen nichts zurueckbleibt.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { createNotification } from "@/domain/notifications/create";
import { customerNoteSchema } from "@/schemas/customer-note";

export interface CustomerNoteRow {
  id: string;
  day: string;
  text: string;
  remindOn: string | null;
  createdBy: string;
}
const SELECT = { id: true, day: true, text: true, remindOn: true, createdBy: true } as const;

export async function saveCustomerNote(orgId: string, customerId: string, raw: unknown, actor: string, id?: string): Promise<CustomerNoteRow> {
  const v = customerNoteSchema.parse(raw);
  if (id !== undefined) {
    const res = await dbInternal.customerNote.updateMany({ where: { id, orgId, customerId }, data: v });
    if (res.count !== 1) throw new NotFoundError("Notiz nicht gefunden.");
    return dbInternal.customerNote.findFirstOrThrow({ where: { id, orgId }, select: SELECT });
  }
  const customer = await dbInternal.customer.findFirst({ where: { id: customerId, orgId }, select: { id: true } });
  if (!customer) throw new NotFoundError("Kunde nicht gefunden.");
  return dbInternal.customerNote.create({ data: { ...v, orgId, customerId, createdBy: actor }, select: SELECT });
}

export async function deleteCustomerNote(orgId: string, customerId: string, id: string): Promise<void> {
  const res = await dbInternal.customerNote.deleteMany({ where: { id, orgId, customerId } });
  if (res.count !== 1) throw new NotFoundError("Notiz nicht gefunden.");
}

/** Neueste zuerst. */
export function listCustomerNotes(orgId: string, customerId: string): Promise<CustomerNoteRow[]> {
  return dbInternal.customerNote.findMany({ where: { orgId, customerId }, orderBy: [{ day: "desc" }, { createdAt: "desc" }], select: SELECT });
}

/** Faellige Erinnerungen: je Notiz und Erinnerungstag eine Meldung, ohne den Notiztext. */
export async function checkCustomerReminders(orgId: string, now: Date): Promise<number> {
  const due = await dbInternal.customerNote.findMany({
    where: { orgId, remindOn: { not: null, lte: berlinDateKey(now) } },
    select: { id: true, remindOn: true, customerId: true, customer: { select: { name: true } } },
  });
  let created = 0;
  for (const n of due) {
    const res = await createNotification({
      orgId,
      type: "CUSTOMER_REMINDER",
      title: `Erinnerung zu ${n.customer.name}`,
      link: `/kunden/${n.customerId}#notizen`,
      entityType: "CUSTOMER",
      entityId: n.customerId,
      dedupeKey: `CUSTOMER_REMINDER:${n.id}:${n.remindOn}`,
      at: now,
    });
    if (res) created += 1;
  }
  return created;
}
