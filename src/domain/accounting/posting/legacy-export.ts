/**
 * Markierung des Altexports: Vorgaenge, die schon mit dem bisherigen DATEV-Export uebergeben wurden
 * (`DatevExportItem` EXPORTED oder MANUAL, Schluessel `doc:<invoiceId>`/`pay:<paymentId>`), erhalten fuer ihre
 * Journalbuchungen sofort `JournalExportItem` LEGACY mit Verweis auf den Export. Solche Buchungen erscheinen in keinem
 * neuen Stapel. MANUAL zaehlt als uebergeben: der Posten steht im Protokoll des Altexports und wird von der Kanzlei von
 * Hand gebucht; im Journal-Stapel waere er doppelt.
 *
 * Zwei Richtungen, beide unter Org-Sperre (der Journal-Dienst nimmt sie als erste Anweisung):
 * - Buchen (Lauf): die neu geschriebenen Buchungen einer Herkunft werden markiert, wenn der Posten der Herkunft
 *   uebergeben ist. Vermerkt werden alle Exporte, die einen der abgedeckten Schluessel enthalten (Herkunft und das
 *   im Journal gefaltete Skonto).
 * - Export (`runDatevExport`): exportierte Posten, deren Journalbuchung schon existiert, werden nachgetragen.
 *
 * Skonto: Journal und DATEV-Export falten eine Skonto-Gegenbuchung nicht zwingend in dieselbe Gegenbuchung (Journal:
 * die vollstaendig aufhebende; DATEV: die erste der Eingabeliste). Massgeblich ist deshalb immer der Posten der
 * Herkunft selbst; der Skonto-Posten (`coveredKeys`) wird der Journalbuchung zugeordnet, in die das Journal das Skonto
 * gefaltet hat, und nur vermerkt, wenn deren eigener Posten ebenfalls exportiert ist. Eine Buchung, deren eigener
 * Posten nie exportiert wurde, wird nie verdeckt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { recordJournalExportItemsWithinTx, type JournalExportMark } from "@/domain/accounting/journal/write";
import { docItemKey, paymentItemKey } from "./outgoing";
import { skontoFoldTargetId } from "./inputs";

type Tx = Prisma.TransactionClient;

/** Status eines Altexport-Postens, der als uebergeben gilt (EXPORTED: im Stapel; MANUAL: Handbuchung der Kanzlei). */
export const HANDED_OVER_STATUSES = ["EXPORTED", "MANUAL"] as const;

/** Exporte, in denen die Schluessel als uebergeben stehen (nach Schluessel gruppiert). */
async function exportedIn(tx: Tx, orgId: string, keys: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (keys.length === 0) return out;
  const rows = await tx.datevExportItem.findMany({
    where: { orgId, itemKey: { in: [...new Set(keys)] }, status: { in: [...HANDED_OVER_STATUSES] } },
    select: { itemKey: true, exportId: true },
  });
  for (const r of rows) {
    const set = out.get(r.itemKey) ?? new Set<string>();
    set.add(r.exportId);
    out.set(r.itemKey, set);
  }
  return out;
}

function cross(entryIds: readonly string[], exportIds: Iterable<string>): JournalExportMark[] {
  const marks: JournalExportMark[] = [];
  for (const x of exportIds) for (const e of entryIds) marks.push({ journalEntryId: e, datevExportId: x });
  return marks;
}

/**
 * Lauf: markiert die Buchungen `entryIds` einer Herkunft (`primaryKey`), wenn deren Posten mit dem Altexport uebergeben
 * wurde. `coveredKeys` = weitere vom Journal gefaltete Posten (Skonto). Liefert die Zahl neuer Vermerke.
 */
export async function markLegacyExportWithinTx(
  tx: Tx,
  orgId: string,
  primaryKey: string,
  coveredKeys: readonly string[],
  entryIds: readonly string[],
): Promise<number> {
  if (entryIds.length === 0) return 0;
  const exported = await exportedIn(tx, orgId, [primaryKey, ...coveredKeys]);
  if (!exported.has(primaryKey)) return 0;
  const exportIds = new Set<string>();
  for (const set of exported.values()) for (const x of set) exportIds.add(x);
  return recordJournalExportItemsWithinTx(tx, orgId, "LEGACY", cross(entryIds, exportIds));
}

/**
 * Buchungen je Herkunftsschluessel ausser Generalumkehrungen (auch stornierte Originale: der Stapel filtert je Herkunft);
 * Zahlungen samt Umbuchung, Schlussrechnungen samt Umbuchung der Abschlagssteuer.
 */
async function entriesByKey(tx: Tx, orgId: string, keys: readonly string[]): Promise<Map<string, string[]>> {
  const invoiceIds: string[] = [];
  const paymentIds: string[] = [];
  for (const k of keys) {
    if (k.startsWith("doc:")) invoiceIds.push(k.slice(4));
    else if (k.startsWith("pay:")) paymentIds.push(k.slice(4));
  }
  const or: Prisma.JournalEntryWhereInput[] = [];
  // Belege samt Umbuchung der Abschlagssteuer einer Schlussrechnung (Soll), Zahlungen samt Umbuchung.
  if (invoiceIds.length > 0) or.push({ origin: { in: ["INVOICE", "TAX_TRANSFER"] }, originId: { in: invoiceIds } });
  if (paymentIds.length > 0) or.push({ origin: { in: ["PAYMENT", "TAX_TRANSFER"] }, originId: { in: paymentIds } });
  const out = new Map<string, string[]>();
  if (or.length === 0) return out;
  const invoiceSet = new Set(invoiceIds);
  const rows = await tx.journalEntry.findMany({
    where: { orgId, reversesEntryId: null, OR: or },
    select: { id: true, origin: true, originId: true },
    orderBy: [{ fiscalYear: "asc" }, { seq: "asc" }],
  });
  for (const r of rows) {
    if (r.originId === null) continue;
    const isDoc = r.origin === "INVOICE" || (r.origin === "TAX_TRANSFER" && invoiceSet.has(r.originId));
    const key = isDoc ? docItemKey(r.originId) : paymentItemKey(r.originId);
    out.set(key, [...(out.get(key) ?? []), r.id]);
  }
  return out;
}

/**
 * Export: traegt fuer die uebergebenen Posten (EXPORTED/MANUAL) des Exports `exportId` den Vermerk LEGACY an bereits vorhandenen
 * Journalbuchungen nach. Ohne Journalbuchungen der Firma (Buchhaltung nicht in Gebrauch) nur eine Abfrage.
 */
export async function markLegacyAfterDatevExportWithinTx(tx: Tx, orgId: string, exportId: string): Promise<number> {
  const any = await tx.journalEntry.findFirst({ where: { orgId, origin: { in: ["INVOICE", "PAYMENT"] } }, select: { id: true } });
  if (!any) return 0;
  const items = await tx.datevExportItem.findMany({ where: { orgId, exportId, status: { in: [...HANDED_OVER_STATUSES] } }, select: { itemKey: true } });
  if (items.length === 0) return 0;

  // Skontozeilen (auch deren Gegenbuchungen) gehoeren zur Buchung, in die das Journal sie faltet.
  const payIds = items.filter((i) => i.itemKey.startsWith("pay:")).map((i) => i.itemKey.slice(4));
  const pays = payIds.length > 0
    ? await tx.payment.findMany({ where: { id: { in: payIds }, invoice: { orgId } }, select: { id: true, isSkonto: true, reversesPaymentId: true } })
    : [];
  const originalIds = pays.map((p) => p.reversesPaymentId).filter((id): id is string => id !== null);
  const skontoOriginals = new Set(
    originalIds.length > 0
      ? (await tx.payment.findMany({ where: { id: { in: originalIds }, isSkonto: true, invoice: { orgId } }, select: { id: true } })).map((p) => p.id)
      : [],
  );
  const skontoRows = new Set(pays.filter((p) => p.isSkonto || (p.reversesPaymentId !== null && skontoOriginals.has(p.reversesPaymentId))).map((p) => p.id));

  const targets = new Set<string>();
  const folded = new Set<string>();
  for (const i of items) {
    const id = i.itemKey.slice(4);
    if (i.itemKey.startsWith("pay:") && skontoRows.has(id)) {
      const target = await skontoFoldTargetId(tx, orgId, id);
      if (target) {
        targets.add(paymentItemKey(target));
        folded.add(paymentItemKey(target));
      }
      continue;
    }
    targets.add(i.itemKey);
  }
  // Ueber das Skonto erreichte Buchungen nur, wenn ihr eigener Posten exportiert ist (hier oder frueher).
  const ownExported = await exportedIn(tx, orgId, [...folded]);
  const keys = [...targets].filter((k) => !folded.has(k) || ownExported.has(k));
  const byKey = await entriesByKey(tx, orgId, keys);
  const entryIds = [...new Set([...byKey.values()].flat())];
  if (entryIds.length === 0) return 0;
  return recordJournalExportItemsWithinTx(tx, orgId, "LEGACY", cross(entryIds, [exportId]));
}
