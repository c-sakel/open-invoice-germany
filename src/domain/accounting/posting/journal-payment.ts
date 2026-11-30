/**
 * Buchungsregel Zahlungseingang -> Journal (rein): aus dem Zahlungsplan des Buchungskerns (`planOutgoingPayments`)
 * und der Rechnungsbuchung im Journal entsteht ein Journal-Entwurf, ein Grund zum Blockieren oder ein Übergehen.
 *
 * - Zahlung: Geldkonto an Forderungen; alle Zeilen gleichen die Rechnungsbuchung aus (`settlesEntryId`).
 * - Skonto (gefaltet aus der Skontozeile): Bruttobetrag per `allocateProportional` auf die Steuergruppen der
 *   Rechnungsbuchung (Gewicht = Brutto je Gruppe, Abzüge und verknüpfte Gutschriften verrechnet), Steuer je Gruppe per `mulDivRoundHalfUp`;
 *   Skontokonto je Satz (netto) und Steuerkorrektur an Forderungen. Die Steuerkorrektur spiegelt die Rechnungsbuchung:
 *   gleiches Steuerkonto (fällig bei Soll, nicht fällig bei Ist), Kennzahl nur dort, wo die Rechnung sie trug
 *   (Bemessungsgrundlage dann negativ).
 * - Gegenbuchung einer Zahlung: dieselben Zeilen mit getauschten Seiten.
 */
import type { OutgoingPaymentPlan, PaymentInput } from "./outgoing";
import { allocateProportional } from "@/lib/pricing/allocate";
import { mulDivRoundHalfUp } from "@/lib/money";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import {
  account,
  baseKz,
  berlinDay,
  blocked,
  compact,
  flipLine,
  effectiveGroups,
  journalText,
  signedLine,
  skipped,
  skontoKey,
  type InvoiceLedger,
  type PostingBlocked,
  type PostingSkipped,
  type SystemAccounts,
} from "./journal-common";

/** Ausschnitt der Zahlungszeile, den die Regeln brauchen (`PaymentInput` passt). */
export type PaymentRef = Pick<PaymentInput, "id" | "invoiceNumber" | "buyerName" | "customerId" | "paidAt" | "reversesPaymentId"> & {
  /** Originalzahlung einer Gegenbuchung (Betrag positiv). */
  reversedOriginal?: { amountCents: number };
};

export interface PaymentJournalInput {
  payment: PaymentRef;
  /** Plan dieser Zahlung aus `planOutgoingPayments`; `debtor` ist das Sammelkonto Forderungen. */
  plan: OutgoingPaymentPlan;
  /** Rechnungsbuchung (null = nicht gebucht) und ob die Rechnung vor dem Buchführungsbeginn liegt. */
  invoice: { ledger: InvoiceLedger | null; beforeStart: boolean };
  accounts: SystemAccounts;
}

/** Skonto-Zeilen (Richtung Zahlung, Soll = Skonto/Steuer, Haben = Forderungen). */
function skontoLines(
  ledger: InvoiceLedger,
  skontoCents: number,
  debtor: number,
  customerId: string,
  accounts: SystemAccounts,
): JournalLineDraft[] | PostingBlocked {
  const groups = effectiveGroups(ledger, accounts);
  if (typeof groups === "string") return blocked("MANUAL_REQUIRED", `${groups}, Skonto von Hand buchen`);
  const weights = groups.map((g) => g.gross);
  if (weights.length === 0 || weights.some((w) => w < 0) || weights.reduce((s, w) => s + w, 0) <= 0) {
    return blocked("MANUAL_REQUIRED", "Skonto auf eine Rechnung mit negativen Steuergruppen, von Hand buchen");
  }
  const shares = allocateProportional(skontoCents, weights);
  const settles = ledger.entryId;
  const lines: (JournalLineDraft | null)[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const share = shares[i];
    if (share === 0) continue;
    const tax = g.tax === 0 ? 0 : mulDivRoundHalfUp(share, g.tax, g.gross);
    const net = share - tax;
    const key = skontoKey(g.code.rateBasisPoints);
    const skontoAccount = key === null ? null : account(accounts, key);
    if (skontoAccount === null) {
      return blocked("MISSING_TAX_ACCOUNT", `Kein Konto für gewährte Skonti ${g.code.rateBasisPoints / 100} % eingerichtet`);
    }
    if (tax !== 0 && g.taxAccount === null) return blocked("MANUAL_REQUIRED", "Rechnungsbuchung ohne Steuerkonto, Skonto von Hand buchen");
    const kz = baseKz(g.code);
    const netKz = g.netKz ? kz : null;
    const taxKz = g.taxKz ? kz : null;
    lines.push(
      signedLine(net, false, {
        accountNumber: skontoAccount,
        taxCode: g.code.code,
        vatKz: netKz,
        vatBaseCents: netKz === null ? null : -net,
        settlesEntryId: settles,
      }),
    );
    if (tax !== 0 && g.taxAccount !== null) {
      lines.push(
        signedLine(tax, false, {
          accountNumber: g.taxAccount,
          taxCode: g.code.code,
          vatKz: taxKz,
          vatBaseCents: taxKz === null ? null : -net,
          settlesEntryId: settles,
        }),
      );
    }
  }
  lines.push(signedLine(skontoCents, true, { accountNumber: debtor, customerId, settlesEntryId: settles }));
  return compact(lines);
}

/** Text der Zahlungsbuchung (wie im DATEV-Export). */
export function paymentText(payment: PaymentRef, reversal: boolean): string {
  return journalText(`${reversal ? "Gegenbuchung Zahlung" : "Zahlung"} ${payment.invoiceNumber} ${payment.buyerName}`);
}

/** Journal-Entwurf einer Zahlungszeile (Zahlung oder Gegenbuchung, mit gefaltetem Skonto). */
export function journalPaymentEntry(input: PaymentJournalInput): JournalEntryDraft | PostingBlocked | PostingSkipped {
  const { payment, plan, invoice, accounts } = input;
  if (plan.kind === "SKIP") return skipped(plan.reason);
  if (plan.kind === "EMPTY") return skipped("EMPTY");
  if (plan.kind === "MANUAL") return blocked("MANUAL_REQUIRED", plan.reason);
  if (plan.kind === "ISSUES") {
    const text = plan.issues.map((i) => i.message).join("; ");
    return blocked("MISSING_MAPPING", text.length > 0 ? text : "Kontenzuordnung unvollständig");
  }
  const ledger = invoice.ledger;
  if (ledger === null) {
    return invoice.beforeStart
      ? blocked("PRE_START_INVOICE", "Zahlung auf eine Rechnung vor dem Buchführungsbeginn, von Hand buchen")
      : blocked("DEPENDENCY", "Die Rechnung ist noch nicht gebucht");
  }
  const settles = ledger.entryId;
  let lines: JournalLineDraft[] = compact([
    signedLine(plan.cents, false, { accountNumber: plan.money.account, settlesEntryId: settles }),
    signedLine(plan.cents, true, { accountNumber: plan.debtor, customerId: payment.customerId, settlesEntryId: settles }),
  ]);
  if (plan.skonto && plan.skonto.cents > 0) {
    const sk = skontoLines(ledger, plan.skonto.cents, plan.debtor, payment.customerId, accounts);
    if (!Array.isArray(sk)) return sk;
    lines = [...lines, ...sk];
  }
  if (plan.reversal) lines = lines.map(flipLine);
  const day = berlinDay(payment.paidAt);
  return {
    origin: "PAYMENT",
    originId: payment.id,
    documentDate: day,
    bookingDate: day,
    text: paymentText(payment, plan.reversal),
    lines,
  };
}
