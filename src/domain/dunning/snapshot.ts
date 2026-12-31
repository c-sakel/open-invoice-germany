/**
 * Selbstheilung fuer Altmahnungen (Phase 6, Task 2): Mahnungen aus der Zeit vor Phase 6
 * haben `snapshotSource == null` (Task 1, kein SQL-Backfill moeglich — der historische
 * Kunden-/Firmenstand zum jeweiligen Mahnzeitpunkt ist nicht rekonstruierbar). Diese
 * Funktion baut den Snapshot einmalig aus dem HEUTIGEN Stand nach (Anschrift wie bei einer neuen
 * Mahnung: Rechnungsadresse des Belegs, sonst Stammadresse), markiert mit Herkunft
 * MIGRATION (statt CREATE), damit unterscheidbar bleibt, dass er nicht zeitgleich mit der
 * Mahnung entstand. `claimBaseCents`/`feeCents` bleiben bewusst 0 (nicht rekonstruierbar,
 * Task-1-Ruling) — die PDF-Erzeugung faellt dafuer weiterhin auf die Live-Berechnung
 * zurueck (siehe dunning-data.ts).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import type { BuyerSnapshot } from "@/schemas";
import { buildSellerSnapshot, parseContactSnapshot } from "@/domain/snapshot";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";

/**
 * Empfaenger der Mahnung (Entscheidung): hat die Rechnung eine eigene Rechnungsadresse, gilt deren AKTUELLER Stand,
 * sonst die aktuelle Stammadresse des Kunden — bewusst nicht der Snapshot der Rechnung, damit ein umgezogener Kunde
 * die Mahnung unter der neuen Adresse bekommt. Der Ansprechpartner kommt von der Rechnung (deren Snapshot, falls die
 * Person inzwischen geloescht ist).
 */
export async function dunningBuyerSnapshot(tx: Prisma.TransactionClient, inv: Prisma.InvoiceGetPayload<{ include: { customer: true } }>): Promise<BuyerSnapshot> {
  const buyer = await resolveBuyerSnapshot(tx, inv.orgId, inv.customer, null, inv.billingAddressId);
  const contact = parseContactSnapshot(inv.contactSnapshotJson, null, `dunning:${inv.id}`);
  if (contact) buyer.contactName = `${contact.firstName} ${contact.lastName}`.trim();
  return buyer;
}

export async function ensureDunningSnapshots(orgId: string): Promise<number> {
  const rows = await dbInternal.dunning.findMany({
    where: { snapshotSource: null, invoice: { orgId } },
    include: { invoice: { include: { org: true, customer: true } } },
  });

  let count = 0;
  for (const d of rows) {
    const inv = d.invoice;
    await dbInternal.dunning.update({
      where: { id: d.id },
      data: {
        sellerSnapshotJson: JSON.stringify(buildSellerSnapshot(inv.org)),
        buyerSnapshotJson: JSON.stringify(await dunningBuyerSnapshot(dbInternal, inv)),
        snapshotSource: "MIGRATION",
        invoiceNumber: inv.number,
        invoiceDueDate: inv.dueDate,
      },
    });
    count++;
  }
  return count;
}
