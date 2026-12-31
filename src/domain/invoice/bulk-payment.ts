/**
 * Mehrere Rechnungen als bezahlt markieren. Je Rechnung eine eigene Zahlung ueber `recordPayment` (eigene Transaktion mit
 * Zeilensperre), immer der volle offene Betrag, ohne Skonto. Schon bezahlte Rechnungen lehnt der Dienst ab; ein zweiter Klick
 * bucht darum nichts doppelt. Fehler einer Rechnung halten die anderen nicht auf.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { runExclusive } from "@/lib/serial-queue";
import { NotFoundError } from "@/domain/errors";
import { bulkPaymentSchema, recordPaymentSchema } from "@/schemas";
import { openAmountCents } from "./amounts";
import { PaymentError, recordPayment } from "./payment";

export interface BulkPaymentItem {
  id: string;
  /** `null` bei Entwuerfen und unbekannten Ids. */
  number: string | null;
  ok: boolean;
  /** Gebuchter Betrag (0, wenn nichts gebucht wurde). */
  amountCents: number;
  currency: string;
  text: string;
}

export async function payInvoicesBulk(orgId: string, raw: unknown, opts: { actor: string }): Promise<BulkPaymentItem[]> {
  const input = bulkPaymentSchema.parse(raw);
  return runExclusive(`bulk-payment:${orgId}`, async () => {
    const out: BulkPaymentItem[] = [];
    for (const id of new Set(input.ids)) {
      const inv = await dbInternal.invoice.findFirst({
        where: { orgId, id },
        select: { number: true, currency: true, status: true, type: true, grossTotalCents: true, payableCents: true, paidAmountCents: true },
      });
      // Unbekannte und fremde Ids sind nicht zu unterscheiden.
      if (!inv) {
        out.push({ id, number: null, ok: false, amountCents: 0, currency: "EUR", text: "Rechnung nicht gefunden." });
        continue;
      }
      const open = openAmountCents(inv);
      const skip = (text: string) => out.push({ id, number: inv.number, ok: false, amountCents: 0, currency: inv.currency, text });
      if (inv.status === "DRAFT") skip("Noch ein Entwurf. Erst festschreiben.");
      else if (inv.status === "CANCELLED") skip("Die Rechnung ist storniert.");
      else if (inv.type === "CREDIT_NOTE") skip("Stornorechnungen werden nicht bezahlt.");
      else if (open <= 0) skip("War schon bezahlt.");
      else {
        try {
          await recordPayment(id, recordPaymentSchema.parse({ amountCents: open, paidAt: input.paidOn, method: input.method }), { orgId, actor: opts.actor });
          out.push({ id, number: inv.number, ok: true, amountCents: open, currency: inv.currency, text: "Als bezahlt markiert." });
        } catch (e) {
          if (!(e instanceof PaymentError) && !(e instanceof NotFoundError)) console.error("[bulk-payment] unerwarteter Fehler", describeError(e));
          skip(e instanceof PaymentError || e instanceof NotFoundError ? e.message : "Die Zahlung konnte nicht erfasst werden.");
        }
      }
    }
    return out;
  });
}
