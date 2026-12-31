/**
 * Lernvorschlag für Bankumsätze ohne Beleg: gleiche Gegenkonto-IBAN und gleiche Richtung, Kategorie wie bei der Mehrheit
 * der letzten `LEARN_BOOKINGS` zugeordneten Umsätze. Reines Lesen, es wird nur vorgeschlagen.
 *
 * - Zurückgenommene Zuordnungen zählen nicht. Umsätze mit Beleg oder mehreren Zeilen zählen mit, ergeben aber keine
 *   Kategorie: überwiegen sie, gibt es keinen Vorschlag. Ebenso bei Gleichstand (z. B. Finanzamt mit wechselnden Steuern).
 * - Nie Umbuchungen (jede braucht ihren eigenen Gegenumsatz), nie Rückgaben, nie Zahlungsanbieter (eine IBAN, viele
 *   Empfänger), nie archivierte oder zur Richtung unpassende Kategorien. Kleinunternehmer: nie ein Schlüssel mit Vorsteuer.
 * - Eine passende Regel geht vor; das entscheidet der Aufrufer.
 */
import { dbInternal } from "@/lib/db";
import { providerPayoutHint } from "@/domain/bank/match";
import { LEARN_BOOKINGS, mostFrequent } from "../incoming/learn";
import { bankCategoryUsable } from "../posting/bank";
import { loadCategoryContext, type CategoryContext } from "./targets/category";

export interface LearnedBankSuggestion {
  categoryKey: string;
  categoryName: string;
  categoryDirection: string;
  /** Null: Standard der Kategorie. */
  taxCode: string | null;
  reason: string;
  /** Mindestens zwei Vorgänger und alle gleich zugeordnet. */
  unanimous: boolean;
}

const MAX_PREVIOUS = 2000;
/** Zahlungsdienste als Gegenpartei: dieselbe IBAN für viele Empfänger. */
const PAYMENT_SERVICE = /\b(paypal|klarna|adyen|sumup|amazon pay(ments)?)\b/i;

const reasonOf = (count: number, total: number): string =>
  total === 1 ? "wie beim letzten Umsatz mit dieser IBAN" : count < total ? `wie bei ${count} der letzten ${total} Umsätze mit dieser IBAN` : `wie bei den letzten ${total} Umsätzen mit dieser IBAN`;

/** Vorschlag je offenem Umsatz (nur mit Gegenkonto-IBAN und früheren Zuordnungen). */
export async function learnedBankSuggestions(orgId: string, txIds: readonly string[], ctx?: CategoryContext): Promise<Map<string, LearnedBankSuggestion>> {
  const out = new Map<string, LearnedBankSuggestion>();
  if (txIds.length === 0) return out;
  const open = (
    await dbInternal.bankTransaction.findMany({
      where: { orgId, id: { in: [...txIds] }, status: { in: ["OPEN", "PARTIAL"] }, kind: "REGULAR", counterpartyIban: { not: null } },
      select: { id: true, direction: true, counterpartyIban: true, counterpartyName: true, remittance: true },
    })
  ).filter((t) => providerPayoutHint(t) === null && !PAYMENT_SERVICE.test(t.counterpartyName ?? ""));
  if (open.length === 0) return out;

  const active = { kind: "ASSIGN", undoneBy: { is: null } };
  const [previous, { categories, accounts, smallBusiness }] = await Promise.all([
    dbInternal.bankTransaction.findMany({
      where: { orgId, kind: "REGULAR", counterpartyIban: { in: [...new Set(open.flatMap((t) => t.counterpartyIban ?? []))] }, assignments: { some: active } },
      orderBy: [{ bookingDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: MAX_PREVIOUS,
      select: { id: true, direction: true, counterpartyIban: true, assignments: { where: active, take: 2, select: { target: true, categoryKey: true, taxCode: true } } },
    }),
    ctx ?? loadCategoryContext(dbInternal, orgId),
  ]);

  for (const t of open) {
    const direction = t.direction === "CRDT" ? "CRDT" : "DBIT";
    const last = previous.filter((p) => p.id !== t.id && p.direction === t.direction && p.counterpartyIban === t.counterpartyIban).slice(0, LEARN_BOOKINGS);
    const best = mostFrequent(
      last.map((p) => (p.assignments.length === 1 && p.assignments[0]!.target === "CATEGORY" ? p.assignments[0]! : null)),
      (a) => (a === null ? "" : `${a.categoryKey}|${a.taxCode ?? ""}`),
    );
    if (best === null || best.tied || best.item === null) continue;
    const { categoryKey, taxCode } = best.item;
    const category = categories.find((c) => c.key === categoryKey);
    if (category === undefined || category.direction === "TRANSFER") continue;
    // Schlüssel nicht mehr zulässig (z. B. Kleinunternehmer): Standard der Kategorie.
    const code = [taxCode, null].find((c) => bankCategoryUsable(category, accounts, direction, c, smallBusiness));
    if (code === undefined) continue;
    out.set(t.id, { categoryKey: category.key, categoryName: category.name, categoryDirection: category.direction, taxCode: code, reason: reasonOf(best.count, last.length), unanimous: last.length > 1 && best.count === last.length });
  }
  return out;
}
