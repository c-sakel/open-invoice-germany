/**
 * Merkmale, an denen ein Lieferant wiedererkannt wird, vom stärksten zum schwächsten: zugeordneter Kontakt, USt-IdNr., IBAN
 * (nur als HMAC; aus der Datei oder von Hand bestätigt), Name ohne Rechtsform, Groß-/Kleinschreibung und Leerzeichen.
 */
import type { Prisma } from "@/generated/prisma/client";
import { normalizeVatId } from "@/lib/vat-id";
import { LEGAL_FORM_TOKENS } from "@/lib/legal-form";
import { normalizeRuleText } from "@/domain/bank/rule-match";
import { bankIbanHash } from "@/domain/bank/suggest";
import { ibanOfPayment, withManualSupplier } from "./payment-check";
import { normalizeName } from "./receive";

export type SupplierKeyKind = "CONTACT" | "VAT" | "IBAN" | "NAME";
export const SUPPLIER_KEY_KINDS: readonly SupplierKeyKind[] = ["CONTACT", "VAT", "IBAN", "NAME"];
export type SupplierKeys = Partial<Record<SupplierKeyKind, string>>;

export const SUPPLIER_KEY_SELECT = {
  id: true,
  supplierContactId: true,
  supplierVatId: true,
  supplierName: true,
  paymentJson: true,
  manualJson: true,
} as const satisfies Prisma.IncomingInvoiceSelect;
type KeyRow = Prisma.IncomingInvoiceGetPayload<{ select: typeof SUPPLIER_KEY_SELECT }>;

/** Merkmale und Name des Lieferanten eines Belegs (Datei vor Erfassung von Hand). */
export function supplierKeysOf(row: Omit<KeyRow, "id">): { keys: SupplierKeys; name: string | null } {
  const s = withManualSupplier(row, row.manualJson);
  const vat = s.supplierVatId === null ? "" : normalizeVatId(s.supplierVatId);
  const iban = bankIbanHash(ibanOfPayment(row.paymentJson, row.manualJson));
  const name = normalizeName(s.supplierName);
  const keys: SupplierKeys = {
    ...(row.supplierContactId !== null ? { CONTACT: row.supplierContactId } : {}),
    ...(vat.length >= 4 ? { VAT: vat } : {}),
    ...(iban !== null ? { IBAN: iban } : {}),
    ...(name !== null && name.length >= 3 ? { NAME: name } : {}),
  };
  return { keys, name: s.supplierName };
}

/** Anderer Kontakt oder andere USt-IdNr.: nicht derselbe Lieferant, auch wenn IBAN oder Name gleich sind. */
export const contradictingSupplier = (mine: SupplierKeys, theirs: SupplierKeys): boolean =>
  (["CONTACT", "VAT"] as const).some((k) => mine[k] !== undefined && theirs[k] !== undefined && mine[k] !== theirs[k]);

const nameWords = (name: string | null): string[] => normalizeRuleText(name ?? "").split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "" && !LEGAL_FORM_TOKENS.has(w));

/**
 * Beide Namen bekannt und keiner im anderen enthalten (Schreibweise, Reihenfolge und Rechtsform egal): Eine gleiche IBAN
 * gehört dann zu verschiedenen Lieferanten (Zahlungsdienst, Factoring).
 */
export function contradictingName(mine: string | null, theirs: string | null): boolean {
  const [a, b] = [nameWords(mine), nameWords(theirs)];
  if (a.length === 0 || b.length === 0) return false;
  const [p, q] = [a.join(""), b.join("")];
  return !(p.startsWith(q) || q.startsWith(p) || a.every((w) => b.includes(w)) || b.every((w) => a.includes(w)));
}
