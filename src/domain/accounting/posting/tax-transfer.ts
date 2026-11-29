/**
 * Umbuchung der Umsatzsteuer bei Ist-Versteuerung (§ 20 UStG, rein): je Zahlungseingang wird der anteilige Steuerbetrag
 * von „Umsatzsteuer nicht fällig“ auf „Umsatzsteuer“ umgebucht; erst diese Zeile trägt die Kennzahl (Bemessungsgrundlage
 * = Nettoanteil). Herkunft `TAX_TRANSFER`, `originId` = Zahlungs-Id, gleiche Transaktion wie die Zahlungsbuchung.
 *
 * Ist-Fall = die Rechnungsbuchung führt die Steuer einer Gruppe auf `VAT_OUT_NOT_DUE_<satz>` (bei Soll gibt es nichts umzubuchen).
 * - Umbuchbar je Satz = Saldo des Kontos „nicht fällig“ aus Rechnungsbuchung und allen Zeilen, die sie ausgleichen
 *   (Zahlungen inkl. Skonto-Steuerkorrektur, frühere Umbuchungen, verknüpfte Gutschriften), einschließlich der neuen Zahlung.
 * - Forderung der Rechnung danach 0 -> der gesamte Rest (Steuer) und die offene Bemessungsgrundlage.
 * - Sonst kumulativ: Anteil = `allocateProportional(Summe aller Zahlungen, Brutto je Gruppe)`, Soll-Stand Steuer per
 *   `mulDivRoundHalfUp`, Basis = Anteil − Steuer; umgebucht wird Soll-Stand minus bereits umgebuchter Stand (Steuer höchstens
 *   der Rest). Die Umbuchung, die den Steuerrest aufbraucht, trägt die ganze offene Bemessungsgrundlage. Damit gilt nach
 *   Vollzahlung je Gruppe exakt: Σ Steuer = Steuer, Σ Basis = Netto (abzüglich Skonto und verknüpfter Gutschriften).
 * - Brutto je Gruppe = Rechnungsbuchung plus verknüpfte Gutschriften.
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
  effectiveGroups,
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
   * Pflicht bei Gegenbuchungen (leer, wenn es die erste ist): frühere, bereits gebuchte Gegenbuchungen derselben
   * Originalzahlung (Zahlungs-Id, Betrag positiv). Fehlt die Angabe oder `payment.reversedOriginal`, wird blockiert.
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

  const groups = effectiveGroups(ledger, accounts);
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
  const weightSum = sum(weights);
  const weightsValid = weights.every((w) => w >= 0) && weightSum > 0;
  const shareOf = (cents: number): number[] | PostingBlocked =>
    weightsValid
      ? allocateProportional(Math.min(Math.max(cents, 0), weightSum), weights)
      : blocked("MANUAL_REQUIRED", "Rechnung mit negativen Steuergruppen, Umbuchung der Umsatzsteuer von Hand buchen");

  /** Umbuchungszeilen (auf `VAT_OUT_<satz>`) der Gruppe, optional nur bestimmter Zahlungen. */
  const transferFlows = (g: LedgerGroup, vatOut: number, ids?: ReadonlySet<string>): Flow[] =>
    settling.filter(
      (f) =>
        f.origin === "TAX_TRANSFER" &&
        (ids === undefined || (f.originId !== null && ids.has(f.originId))) &&
        f.accountNumber === vatOut &&
        f.taxCode === g.code.code,
    );
  const sumTax = (flows: readonly Flow[]): number => sum(flows.map(creditSigned));
  const sumBase = (flows: readonly Flow[]): number => sum(flows.map((f) => f.vatBaseCents ?? 0));
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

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
    // Ohne Originalbetrag und frühere Gegenbuchungen ist „vollständig aufgehoben“ nicht feststellbar: nie raten.
    if (!payment.reversedOriginal || input.priorReversals === undefined) {
      return blocked("MANUAL_REQUIRED", "Gegenbuchung ohne Angaben zur Originalzahlung, Rückumbuchung der Umsatzsteuer von Hand buchen");
    }
    if (!ledger.settling.some((l) => l.origin === "PAYMENT" && l.originId === originalId)) {
      return blocked("DEPENDENCY", "Die Originalzahlung ist noch nicht gebucht");
    }
    const prior = input.priorReversals;
    const ids = new Set([originalId, ...prior.map((p) => p.paymentId)]);
    const full = plan.cents + sum(prior.map((p) => p.cents)) === Math.abs(payment.reversedOriginal.amountCents);
    const shares = full ? null : shareOf(plan.cents);
    if (shares !== null && !Array.isArray(shares)) return shares;
    for (const g of istGroups) {
      const vatOut = vatOutOf(g);
      if (typeof vatOut !== "number") return vatOut;
      const flows = transferFlows(g, vatOut, ids);
      const remainingTax = sumTax(flows);
      const remainingBase = Math.max(0, sumBase(flows));
      if (remainingTax <= 0) continue;
      if (shares === null) {
        push(g, vatOut, remainingTax, remainingBase, true);
        continue;
      }
      const share = shares[groups.indexOf(g)];
      const computed = g.gross === 0 ? 0 : mulDivRoundHalfUp(share, g.tax, g.gross);
      const tax = clamp(computed, 0, remainingTax);
      // Wer die verbleibende Umbuchung aufbraucht, nimmt auch deren ganze Bemessungsgrundlage mit.
      const base = tax === remainingTax ? remainingBase : clamp(share - computed, 0, remainingBase);
      push(g, vatOut, tax, base, true);
    }
  } else {
    const receivable = sum(after.filter((f) => f.accountNumber === plan.debtor).map(debitSigned));
    const settled = receivable <= 0;
    // Kumulativ: Summe der Geldzeilen aller Zahlungen auf die Rechnung (Gegenbuchungen mindern), ohne Skonto.
    const paid = sum(
      [...settling, ...fresh].filter((f) => f.origin === "PAYMENT" && f.taxCode === null && f.accountNumber !== plan.debtor).map(debitSigned),
    );
    const shares = settled ? null : shareOf(paid);
    if (shares !== null && !Array.isArray(shares)) return shares;
    for (const g of istGroups) {
      const vatOut = vatOutOf(g);
      if (typeof vatOut !== "number") return vatOut;
      const rest = sumTax(after.filter((f) => f.accountNumber === g.taxAccount && f.taxCode === g.code.code));
      if (rest <= 0) continue;
      const done = transferFlows(g, vatOut);
      const netOpen = sumTax(after.filter((f) => f.taxCode === g.code.code && !taxAccounts.has(f.accountNumber)));
      const openBase = Math.max(0, netOpen - sumBase(done));
      if (shares === null) {
        push(g, vatOut, rest, openBase, false);
        continue;
      }
      // Soll-Stand nach dieser Zahlung minus bereits umgebuchter Stand, Steuer höchstens der Rest.
      const share = shares[groups.indexOf(g)];
      const targetTax = g.gross === 0 ? 0 : mulDivRoundHalfUp(share, g.tax, g.gross);
      const tax = clamp(targetTax - sumTax(done), 0, rest);
      // Wer den Steuerrest aufbraucht, trägt die ganze offene Bemessungsgrundlage.
      const base = tax === rest ? openBase : clamp(share - targetTax - sumBase(done), 0, openBase);
      push(g, vatOut, tax, base, false);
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
