/**
 * Versandsperre fuer Mahnungen: gemeinsame Regel fuer E-Mail (zentral in `sendDocumentEmail`, damit Dialog, Route,
 * MCP und Mahnautomatik gleich gelten) und Post (`postal/document.ts`).
 */
import { dbInternal } from "@/lib/db";
import { openAmountCents, type OpenAmountInvoice } from "@/domain/invoice/amounts";
import { DunningError } from "@/domain/dunning/create";

/** Rein: Grund, warum zu dieser Rechnung keine Mahnung mehr rausgehen darf; `null` = Versand erlaubt. */
export function dunningBlockedReason(inv: OpenAmountInvoice & { status: string }): string | null {
  if (inv.status === "CANCELLED") return "Die Rechnung ist storniert.";
  if (inv.status === "PAID" || openAmountCents(inv) <= 0) return "Die Rechnung ist bereits vollständig bezahlt.";
  return null;
}

/** Wirft `DunningError`, wenn die Rechnung zur Mahnung storniert oder ausgeglichen ist. Unbekannte Mahnung: keine Aussage. */
export async function assertDunningSendable(orgId: string, dunningId: string): Promise<void> {
  const d = await dbInternal.dunning.findFirst({
    where: { id: dunningId, invoice: { orgId } },
    select: { invoice: { select: { status: true, grossTotalCents: true, paidAmountCents: true, payableCents: true } } },
  });
  const reason = d ? dunningBlockedReason(d.invoice) : null;
  if (reason) throw new DunningError(`Mahnung nicht versendet: ${reason}`);
}
