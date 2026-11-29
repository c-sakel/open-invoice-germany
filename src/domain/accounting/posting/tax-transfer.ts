/**
 * Umbuchung der Umsatzsteuer bei Ist-Versteuerung (§ 20 UStG, rein): je Zahlungseingang wird der anteilige Steuerbetrag
 * von „Umsatzsteuer nicht fällig“ auf „Umsatzsteuer“ umgebucht; erst diese Zeile trägt die Kennzahl (Bemessungsgrundlage
 * = Nettoanteil). Herkunft `TAX_TRANSFER`, `originId` = Zahlungs-Id, gleiche Transaktion wie die Zahlungsbuchung.
 *
 * Ist-Fall = die Rechnungsbuchung führt die Steuer einer Gruppe auf `VAT_OUT_NOT_DUE_<satz>` (bei Soll gibt es nichts umzubuchen).
 * - Umbuchbar je Satz = Saldo des Kontos „nicht fällig“ aus Rechnungsbuchung und allen Zeilen, die sie ausgleichen
 *   (Zahlungen inkl. Skonto-Steuerkorrektur, frühere Umbuchungen, verknüpfte Gutschriften), einschließlich der neuen Zahlung.
 * - Forderung der Rechnung danach 0 -> der gesamte Rest (Steuer) und die offene Bemessungsgrundlage.
 * - Sonst Anteil = `allocateProportional(Zahlungsbetrag, Brutto je Gruppe)`, Steuer per `mulDivRoundHalfUp`, höchstens der Rest.
 * - Gegenbuchung: anteilige Rückumbuchung, höchstens die (noch nicht zurückgebuchte) Umbuchung der Originalzahlung;
 *   die Gegenbuchung, die die Originalzahlung vollständig aufhebt, bucht exakt deren verbleibende Umbuchung zurück.
 * - Betrag 0 -> keine Buchung (null).
 */
import { allocateProportional } from "@/lib/pricing/allocate";
import { mulDivRoundHalfUp } from "@/lib/money";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import {
  account,
  baseKz,
  berlinDay,
  blocked,
  creditSigned,
  debitSigned,
  invoiceGroups,
  isBlocked,
  isSkipped,
  journalText,
  outputTaxAccounts,
  vatOutKey,
  notDueKey,
  type LedgerGroup,
  type LedgerLine,
  type PostingBlocked,
  type PostingSkipped,
} from "./journal-common";
import { journalPaymentEntry, type PaymentJournalInput } from "./journal-payment";

export interface TaxTransferInput extends PaymentJournalInput {
  /**
   * Nur Gegenbuchung: frühere, bereits gebuchte Gegenbuchungen derselben Originalzahlung (Zahlungs-Id, Betrag positiv).
   * Ohne Angabe gilt die Gegenbuchung als erste.
   */
  priorReversals?: readonly { paymentId: string; cents: number }[];
}

interface Flow {
  accountNumber: number;
  side: "D" | "C";
  amountCents: number;
  taxCode: string | null;
  vatBaseCents: number | null;
  origin: string;
  originId: string | null;
}

function sum(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0);
}

/** Journal-Entwurf der Umbuchung zu einer Zahlungsbuchung; null = nichts umzubuchen (Soll, steuerfrei, Betrag 0). */
export function journalTaxTransfer(input: TaxTransferInput, paymentEntry: JournalEntryDraft): JournalEntryDraft | null | PostingBlocked {
  const { payment, plan, accounts } = input;
  const ledger = input.invoice.ledger;
  if (plan.kind !== "BOOK" || ledger === null) return null;

  const groups = invoiceGroups(ledger, accounts);
  if (typeof groups === "string") return blocked("MANUAL_REQUIRED", `${groups}, Umbuchung der Umsatzsteuer von Hand buchen`);
  const notDue = new Set<number>();
  for (const rate of [1900, 700]) {
    const k = notDueKey(rate);
    const n = k === null ? null : account(accounts, k);
    if (n !== null) notDue.add(n);
  }
  const istGroups = groups.filter((g) => g.taxAccount !== null && notDue.has(g.taxAccount));
  if (istGroups.length === 0) return null;

  const settles = ledger.entryId;
  const own: Flow[] = ledger.lines.map((l) => ({ ...flowOf(l), origin: "INVOICE", originId: null }));
  const settling: Flow[] = ledger.settling.map((l) => ({ ...flowOf(l), origin: l.origin, originId: l.originId }));
  const fresh: Flow[] = paymentEntry.lines
    .filter((l) => (l.settlesEntryId ?? null) === settles)
    .map((l) => ({
      accountNumber: l.accountNumber,
      side: l.side,
      amountCents: l.amountCents,
      taxCode: l.taxCode ?? null,
      vatBaseCents: l.vatBaseCents ?? null,
      origin: "PAYMENT",
      originId: payment.id,
    }));
  const after = [...own, ...settling, ...fresh];
  const taxAccounts = outputTaxAccounts(accounts);

  const weights = groups.map((g) => g.gross);
  const weightsValid = weights.every((w) => w >= 0) && sum(weights) > 0;
  const shareOf = (cents: number): number[] | PostingBlocked =>
    weightsValid ? allocateProportional(cents, weights) : blocked("MANUAL_REQUIRED", "Rechnung mit negativen Steuergruppen, Umbuchung der Umsatzsteuer von Hand buchen");

  const transferFlows = (g: LedgerGroup, vatOut: number, ids: ReadonlySet<string>): Flow[] =>
    settling.filter((f) => f.origin === "TAX_TRANSFER" && f.originId !== null && ids.has(f.originId) && f.accountNumber === vatOut && f.taxCode === g.code.code);

  const lines: JournalLineDraft[] = [];
  const push = (g: LedgerGroup, vatOut: number, tax: number, base: number, reverse: boolean): void => {
    if (tax <= 0 || g.taxAccount === null) return;
    const kz = baseKz(g.code);
    const due: JournalLineDraft = {
      accountNumber: vatOut,
      side: reverse ? "D" : "C",
      amountCents: tax,
      taxCode: g.code.code,
      vatKz: kz,
      vatBaseCents: kz === null ? null : reverse ? -base : base,
      settlesEntryId: settles,
    };
    const notDueLine: JournalLineDraft = {
      accountNumber: g.taxAccount,
      side: reverse ? "C" : "D",
      amountCents: tax,
      taxCode: g.code.code,
      settlesEntryId: settles,
    };
    lines.push(reverse ? due : notDueLine, reverse ? notDueLine : due);
  };

  const vatOutOf = (g: LedgerGroup): number | PostingBlocked => {
    const k = vatOutKey(g.code.rateBasisPoints);
    const n = k === null ? null : account(accounts, k);
    return n ?? blocked("MISSING_TAX_ACCOUNT", `Kein Umsatzsteuerkonto für ${g.code.rateBasisPoints / 100} % eingerichtet`);
  };

  if (plan.reversal) {
    const originalId = payment.reversesPaymentId;
    if (originalId === null) return blocked("MANUAL_REQUIRED", "Gegenbuchung ohne Originalzahlung, Umbuchung der Umsatzsteuer von Hand buchen");
    if (!ledger.settling.some((l) => l.origin === "PAYMENT" && l.originId === originalId)) {
      return blocked("DEPENDENCY", "Die Originalzahlung ist noch nicht gebucht");
    }
    const prior = input.priorReversals ?? [];
    const originalIds = new Set([originalId]);
    const priorIds = new Set(prior.map((p) => p.paymentId));
    const original = payment.reversedOriginal ? Math.abs(payment.reversedOriginal.amountCents) : null;
    const full = original !== null && plan.cents + sum(prior.map((p) => p.cents)) === original;
    const shares = full ? null : shareOf(plan.cents);
    if (shares !== null && !Array.isArray(shares)) return shares;
    for (const g of istGroups) {
      const vatOut = vatOutOf(g);
      if (typeof vatOut !== "number") return vatOut;
      const flows = [...transferFlows(g, vatOut, originalIds), ...transferFlows(g, vatOut, priorIds)];
      const remainingTax = sum(flows.map(creditSigned));
      const remainingBase = sum(flows.map((f) => f.vatBaseCents ?? 0));
      if (remainingTax <= 0) continue;
      if (full || shares === null) {
        push(g, vatOut, remainingTax, Math.max(0, remainingBase), true);
        continue;
      }
      const share = shares[groups.indexOf(g)];
      const computed = g.gross === 0 ? 0 : mulDivRoundHalfUp(share, g.tax, g.gross);
      const tax = Math.min(computed, remainingTax);
      const base = Math.max(0, Math.min(share - computed, remainingBase));
      push(g, vatOut, tax, base, true);
    }
  } else {
    const receivable = sum(after.filter((f) => f.accountNumber === plan.debtor).map(debitSigned));
    const settled = receivable <= 0;
    const shares = settled ? null : shareOf(plan.cents);
    if (shares !== null && !Array.isArray(shares)) return shares;
    for (const g of istGroups) {
      const vatOut = vatOutOf(g);
      if (typeof vatOut !== "number") return vatOut;
      const rest = sum(after.filter((f) => f.accountNumber === g.taxAccount && f.taxCode === g.code.code).map(creditSigned));
      if (rest <= 0) continue;
      if (settled || shares === null) {
        const netOpen = sum(after.filter((f) => f.taxCode === g.code.code && !taxAccounts.has(f.accountNumber)).map(creditSigned));
        const transferredBase = sum(
          settling.filter((f) => f.origin === "TAX_TRANSFER" && f.accountNumber === vatOut && f.taxCode === g.code.code).map((f) => f.vatBaseCents ?? 0),
        );
        push(g, vatOut, rest, Math.max(0, netOpen - transferredBase), false);
        continue;
      }
      const share = shares[groups.indexOf(g)];
      const computed = g.gross === 0 ? 0 : mulDivRoundHalfUp(share, g.tax, g.gross);
      push(g, vatOut, Math.min(computed, rest), Math.max(0, share - computed), false);
    }
  }

  if (lines.length === 0) return null;
  const day = berlinDay(payment.paidAt);
  return {
    origin: "TAX_TRANSFER",
    originId: payment.id,
    documentDate: day,
    bookingDate: day,
    text: journalText(`${plan.reversal ? "Rückumbuchung USt" : "Umbuchung USt"} ${payment.invoiceNumber} ${payment.buyerName}`),
    lines,
  };
}

function flowOf(l: LedgerLine): Omit<Flow, "origin" | "originId"> {
  return { accountNumber: l.accountNumber, side: l.side, amountCents: l.amountCents, taxCode: l.taxCode, vatBaseCents: l.vatBaseCents };
}

/**
 * Zahlungsbuchung und (bei Ist) Umbuchung in einem Schritt, beide aus demselben Stand der Rechnungsbuchung.
 * Der Aufrufer schreibt alle Entwürfe in einer Transaktion (Reihenfolge wie geliefert).
 */
export function journalPaymentEntries(input: TaxTransferInput): { entries: JournalEntryDraft[] } | PostingBlocked | PostingSkipped {
  const pay = journalPaymentEntry(input);
  if (isBlocked(pay) || isSkipped(pay)) return pay;
  const transfer = journalTaxTransfer(input, pay);
  if (isBlocked(transfer)) return transfer;
  return { entries: transfer === null ? [pay] : [pay, transfer] };
}
