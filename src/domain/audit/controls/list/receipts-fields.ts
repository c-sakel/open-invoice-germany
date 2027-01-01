import { dbInternal } from "@/lib/db";
import { effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { daysBefore, germanDay, plural, RECORD_DAYS } from "../dates";
import { DETAIL_MAX, type ControlDef } from "../types";

/** Fehlende Pflichtangaben eines Belegs; eine Quittung braucht keine Nummer und keinen Namen (§ 33 UStDV). */
export function missingFields(docType: string, h: { number: string | null; supplierName: string | null; issueDate: Date | null; grossCents: number | null }): string[] {
  const out: string[] = [];
  if (h.issueDate === null) out.push("Datum");
  if (h.grossCents === null) out.push("Betrag");
  if (docType === "INVOICE" || docType === "CREDIT_NOTE") {
    if (!h.supplierName?.trim()) out.push("Lieferant");
    if (!h.number?.trim()) out.push("Nummer");
  }
  return out;
}

export const receiptsFields: ControlDef = {
  key: "RECEIPTS_FIELDS",
  group: "BELEGE",
  title: "Auf jedem Beleg stehen die nötigen Angaben",
  why: "Zu jedem Beleg gehören Datum und Betrag, zu einer Rechnung auch Lieferant und Nummer. Nur so lässt sie sich später wiederfinden und zuordnen.",
  rz: "GoBD Rz. 77",
  href: "/eingang",
  action: "Ergänzen",
  run: async ({ orgId, now }) => {
    // Neue Belege stehen noch auf der Liste zum Pruefen; gezaehlt wird, was gebucht ist oder laenger liegt.
    const where = { orgId, status: { not: "REJECTED" }, duplicateOfId: null, docType: { in: ["INVOICE", "RECEIPT", "CREDIT_NOTE"] }, OR: [{ bookedEntryId: { not: null } }, { receivedAt: { lt: daysBefore(now, RECORD_DAYS) } }] };
    const [total, rows] = await Promise.all([
      dbInternal.incomingInvoice.count({ where }),
      dbInternal.incomingInvoice.findMany({
        where: { AND: [where, { OR: [{ issueDate: null }, { grossCents: null }, { supplierName: null }, { number: null }] }] },
        select: { ...INCOMING_DOC_SELECT, receivedAt: true },
      }),
    ]);
    if (total === 0) return null;
    const bad = rows.map((r) => ({ id: r.id, receivedAt: r.receivedAt, missing: missingFields(r.docType, effectiveHeader(r)) })).filter((r) => r.missing.length > 0);
    if (bad.length === 0) return { state: "OK", count: 0, text: `${plural(total, "Beleg", "Belege")} geprüft, alle Angaben sind da.` };
    return { state: "HINT", count: bad.length, text: `Bei ${plural(bad.length, "Beleg", "Belegen")} fehlt eine Angabe.`, details: bad.slice(0, DETAIL_MAX).map((b) => ({ text: `Beleg vom ${germanDay(b.receivedAt)}: ${b.missing.join(", ")} fehlt`, href: `/eingang/${b.id}` })) };
  },
};
