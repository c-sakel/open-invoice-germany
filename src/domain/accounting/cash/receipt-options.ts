/**
 * Auswahl der Belege fuer den Kassenbucheintrag (nur lesend): ungebuchte, verknuepfbare Eingangsbelege der Firma, neueste
 * zuerst, begrenzt. Dieselben Kriterien wie `assertReceiptLinkableWithinTx` (der Dienst prueft beim Eintragen erneut):
 * Firma, nicht gebucht, buchbar, EUR, Brutto bekannt; Gutschriften des Lieferanten gehoeren zur Einnahme, alle anderen zur Ausgabe.
 */
import { dbInternal } from "@/lib/db";
import { allocationBlockers, effectiveHeader, INCOMING_DOC_SELECT } from "../incoming/read";

export const CASH_RECEIPT_OPTIONS_LIMIT = 100;

export interface CashReceiptOption {
  id: string;
  number: string | null;
  supplierName: string | null;
  grossCents: number;
  /** Richtung des Kasseneintrags, zu der der Beleg passt. */
  direction: "IN" | "OUT";
}

export async function listCashReceiptOptions(orgId: string): Promise<CashReceiptOption[]> {
  const rows = await dbInternal.incomingInvoice.findMany({
    where: { orgId, bookedEntryId: null, duplicateOfId: null, status: { not: "REJECTED" }, docType: { in: ["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT"] } },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: CASH_RECEIPT_OPTIONS_LIMIT,
    select: INCOMING_DOC_SELECT,
  });
  const out: CashReceiptOption[] = [];
  for (const r of rows) {
    if (allocationBlockers(true, r).length > 0) continue;
    const h = effectiveHeader(r);
    if ((h.currency !== null && h.currency !== "EUR") || h.grossCents === null || h.grossCents < 1) continue;
    out.push({ id: r.id, number: h.number, supplierName: h.supplierName, grossCents: h.grossCents, direction: r.docType === "CREDIT_NOTE" ? "IN" : "OUT" });
  }
  return out;
}
