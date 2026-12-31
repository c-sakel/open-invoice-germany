import { dbInternal, prisma } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { refundablePaidCents, stornoRefundCents } from "./amounts";
import { downpaymentSettlement, loadCredited, stornoRest } from "./credit-rest";

export interface CancelPreview {
  invoiceId: string;
  number: string | null;
  currency: string;
  type: string;
  status: string;
  /** Betrag des Stornobelegs (brutto, positiv): Bemessungsgrundlage minus bereits festgeschriebene Teilgutschriften. */
  stornoCents: number;
  /** Summe bereits festgeschriebener Teilgutschriften (positiv). */
  creditedCents: number;
  /** Tatsaechliche Zahlungen (ohne Verrechnungen mit Teilgutschriften). */
  paidCents: number;
  /** Mit dem Storno zu erstatten: Zahlungen ohne Verrechnungen, ohne den schon per Teilgutschrift erstatteten Teil. */
  refundDueCents: number;
  /** Hoechste laufende Mahnstufe (Name) oder null. */
  dunningLabel: string | null;
  /** Fremdwaehrungs-Altbeleg ohne Kurs-Snapshot: der Storno braucht einen manuellen Kurs. */
  fxRateMissing: boolean;
  /** Der Storno ist moeglich (nicht Entwurf/storniert/Gutschrift). */
  cancellable: boolean;
}

/** Vorschau fuer den Storno-Dialog — rein lesend, dieselbe Rechenbasis wie `cancelInvoice`. */
export async function getCancelPreview(invoiceId: string, orgId: string): Promise<CancelPreview> {
  const inv = await prisma.invoice.findFirst({
    where: { id: invoiceId, orgId },
    select: {
      id: true, number: true, currency: true, type: true, status: true, fxRateMicros: true,
      grossTotalCents: true, payableCents: true, taxBreakdownJson: true, finalDeductions: true,
      payments: { select: { amountCents: true, method: true, isSkonto: true } },
      dunnings: { select: { level: true, stage: { select: { name: true, order: true } } } },
    },
  });
  if (!inv) throw new NotFoundError("Rechnung nicht gefunden.");

  // Wie cancelInvoice: Zahlbetrag minus Teilgutschriften; ist er erschoepft, gibt es keinen Storno.
  const credited = await loadCredited(dbInternal, inv.id);
  const { targetCents, reduced } = stornoRest(inv, credited, inv.type === "DOWNPAYMENT" ? await downpaymentSettlement(dbInternal, inv.id) : null);
  const stornoCents = Math.max(0, targetCents);

  const paidCents = refundablePaidCents(inv.payments);
  const top = [...inv.dunnings].sort((a, b) => (b.stage?.order ?? b.level) - (a.stage?.order ?? a.level))[0];
  const dunningLabel = top ? (top.stage?.name ?? (top.level === 0 ? "Zahlungserinnerung" : `${top.level}. Mahnung`)) : null;

  return {
    invoiceId: inv.id,
    number: inv.number,
    currency: inv.currency,
    type: inv.type,
    status: inv.status,
    stornoCents,
    creditedCents: credited.amountCents,
    paidCents,
    refundDueCents: stornoRefundCents(inv.payments, stornoCents, credited.creditCount > 0 || reduced),
    dunningLabel,
    fxRateMissing: inv.currency !== "EUR" && inv.fxRateMicros == null,
    cancellable: inv.status !== "DRAFT" && inv.status !== "CANCELLED" && inv.type !== "CREDIT_NOTE",
  };
}
