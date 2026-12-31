/**
 * Quellbeleg (Angebot/AB/Rechnung) eines Lieferscheins fuer Druck und Anzeige. Der Lieferschein speichert
 * keine Waehrung; seine Preise stammen aus der Quelle und tragen deren Waehrung. Ohne Quelle gilt EUR.
 */
import { dbInternal } from "@/lib/db";

export async function loadDeliveryNoteSource(
  orgId: string,
  dn: { sourceType: string | null; sourceId: string | null },
): Promise<{ number: string | null; currency: string } | null> {
  if (!dn.sourceId) return null;
  const query = { where: { id: dn.sourceId, orgId }, select: { number: true, currency: true } } as const;
  if (dn.sourceType === "QUOTE") return dbInternal.quote.findFirst(query);
  if (dn.sourceType === "INVOICE") return dbInternal.invoice.findFirst(query);
  return null;
}
