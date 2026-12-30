/**
 * Kontakt-Vorschläge aus früheren Zuordnungen: Trägt ein schon zugeordneter Beleg dieselbe USt-IdNr., IBAN oder denselben
 * Namen, wird dessen Kontakt vorgeschlagen. Ergänzt die Suche in den Kontakten (`supplier.ts`); zugeordnet wird nie von selbst.
 */
import { dbInternal } from "@/lib/db";
import { suggestSupplierContacts, type SupplierSuggestion } from "./supplier";
import { contradictingSupplier, SUPPLIER_KEY_SELECT, supplierKeysOf, type SupplierKeyKind } from "./supplier-keys";

/** So viele der zuletzt eingegangenen, zugeordneten Belege werden verglichen. */
const HISTORY_SCAN = 1000;
const MAX_SUGGESTIONS = 5;
const MATCHES: readonly { kind: Exclude<SupplierKeyKind, "CONTACT">; match: SupplierSuggestion["match"] }[] = [
  { kind: "VAT", match: "VAT_ID" },
  { kind: "IBAN", match: "IBAN" },
  { kind: "NAME", match: "NAME" },
];

export async function suggestContactsForDocument(orgId: string, id: string): Promise<SupplierSuggestion[]> {
  const row = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: SUPPLIER_KEY_SELECT });
  if (row === null) return [];
  const { keys: mine, name } = supplierKeysOf(row);
  const fromContacts = await suggestSupplierContacts(orgId, { supplierVatId: mine.VAT ?? null, supplierName: name });
  const earlier = await dbInternal.incomingInvoice.findMany({
    where: { orgId, id: { not: id }, supplierContactId: { not: null }, status: { not: "REJECTED" } },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: HISTORY_SCAN,
    select: SUPPLIER_KEY_SELECT,
  });
  const byContact = new Map<string, SupplierSuggestion["match"]>();
  for (const { kind, match } of MATCHES) {
    const contacts = new Set(
      earlier.flatMap((r) => {
        const { keys } = supplierKeysOf(r);
        return mine[kind] !== undefined && keys[kind] === mine[kind] && !contradictingSupplier(mine, keys) ? [r.supplierContactId!] : [];
      }),
    );
    // Eine IBAN mehrerer Kontakte (Zahlungsdienst, Factoring) sagt nichts aus.
    if (kind === "IBAN" && contacts.size > 1) continue;
    for (const c of contacts) if (!byContact.has(c)) byContact.set(c, match);
  }
  const known = new Set(fromContacts.map((c) => c.id));
  const more = await dbInternal.customer.findMany({
    where: { orgId, isArchived: false, id: { in: [...byContact.keys()].filter((c) => !known.has(c)) } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, customerNumber: true, vatId: true },
  });
  const rank = (s: SupplierSuggestion): number => MATCHES.findIndex((m) => m.match === s.match);
  return [...fromContacts, ...more.map((c) => ({ ...c, match: byContact.get(c.id)! }))].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SUGGESTIONS);
}
