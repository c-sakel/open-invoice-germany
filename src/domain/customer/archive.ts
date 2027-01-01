/**
 * Kunde archivieren. Domain-Funktion, damit Server Action UND MCP-Tool (archive_customer)
 * dieselbe Logik nutzen (Lastenheft §55, keine Bypass-Pfade). Ein aktiver Portal-Link des Kunden
 * wird in derselben Transaktion widerrufen.
 */
import { recordChanges, recordedTx } from "@/domain/audit/record";
import { NotFoundError } from "@/domain/errors";
import { lockRow } from "@/lib/db-lock";
import { revokePortalLinkInTx } from "@/domain/portal/link";

export async function archiveCustomer(orgId: string, id: string, actor: string = "system"): Promise<void> {
  await recordedTx(orgId, async (tx) => {
    await lockRow(tx, "Customer", id, orgId);
    const res = await recordChanges(tx, { orgId, actor, action: "ARCHIVE" }, { table: "CUSTOMER", where: { id, orgId } }, () =>
      tx.customer.updateMany({ where: { id, orgId }, data: { isArchived: true } }),
    );
    if (res.count === 0) throw new NotFoundError("Kunde nicht gefunden.");
    await revokePortalLinkInTx(tx, orgId, id, { actor, reason: "CUSTOMER_ARCHIVED" });
  });
}
