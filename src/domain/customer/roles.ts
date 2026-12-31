/**
 * Rolle eines Kontakts, abgeleitet aus seinen Belegen (keine eigene Spalte): Lieferant ist, wem mindestens ein
 * Eingangsbeleg zugeordnet ist. Kunde ist, wer einen Ausgangsbeleg, eine Einnahme ohne eigene Rechnung oder ein Abo hat, und jeder Kontakt ohne
 * Eingangsbeleg (ein neu angelegter Kunde soll nicht aus der Kundenansicht fallen).
 */
import { dbInternal } from "@/lib/db";
import type { ContactRoleFilter } from "@/schemas/customer-list";

export type ContactRole = "KUNDE" | "LIEFERANT" | "BEIDES";

export const CONTACT_ROLE_LABEL: Record<ContactRole, string> = {
  KUNDE: "Kunde",
  LIEFERANT: "Lieferant",
  BEIDES: "Kunde und Lieferant",
};

/** Rolle je Kontakt; `ids` begrenzt die Abfrage auf eine Listenseite (ohne Angabe: alle Kontakte der Firma). */
export async function loadContactRoles(orgId: string, ids?: string[]): Promise<(id: string) => ContactRole> {
  const [suppliers, buyers] = await Promise.all([
    dbInternal.incomingInvoice.groupBy({ by: ["supplierContactId"], where: { orgId, supplierContactId: ids ? { in: ids } : { not: null } } }),
    dbInternal.customer.findMany({
      where: {
        orgId,
        ...(ids ? { id: { in: ids } } : {}),
        OR: [{ invoices: { some: {} } }, { quotes: { some: {} } }, { deliveryNotes: { some: {} } }, { recurring: { some: {} } }, { externalIncomes: { some: { status: "CONFIRMED" } } }],
      },
      select: { id: true },
    }),
  ]);
  const supplierIds = new Set(suppliers.map((s) => s.supplierContactId));
  const buyerIds = new Set(buyers.map((b) => b.id));
  return (id) => (!supplierIds.has(id) ? "KUNDE" : buyerIds.has(id) ? "BEIDES" : "LIEFERANT");
}

export function matchesRole(role: ContactRole, filter: ContactRoleFilter): boolean {
  return role === "BEIDES" || (filter === "kunden" ? role === "KUNDE" : role === "LIEFERANT");
}
