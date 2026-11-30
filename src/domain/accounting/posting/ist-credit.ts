/**
 * Ist-Versteuerung: Gutschrift/Storno auf eine Rechnung, deren Umsatzsteuer bei Zahlung schon (teilweise) umgebucht ist
 * (Klär-Aktion zu IST_CREDIT_AFTER_PAYMENT, mit Bestätigung des Bedieners). Rein, ohne Datenbank, Geld in Integer-Cent.
 *
 * Grundlage ist die normale Gutschrift unter Ist (`journalInvoiceEntry`: Erlös und Steuer an Forderungen, Steuer auf
 * „Umsatzsteuer nicht fällig“). Die Steuer wird je Satz aufgeteilt:
 * - bis zum Rest „nicht fällig“ der Rechnung (Saldo aus Rechnungsbuchung und allen ausgleichenden Zeilen) gegen
 *   `VAT_OUT_NOT_DUE_<satz>`, ohne Kennzahl;
 * - der Überhang gegen `VAT_OUT_<satz>` mit Kennzahl der Bemessungsgrundlage und negativer Basis im Buchungsmonat der
 *   Gutschrift. Basis anteilig `mulDivRoundHalfUp(Gutschrift netto, Überhang, Gutschrift Steuer)`, höchstens die gebuchte
 *   Basis; braucht der Überhang die gebuchte Umsatzsteuer der Rechnung auf, wird exakt deren Basis zurückgenommen.
 *   Übersteigt der Überhang die gebuchte Umsatzsteuer (z. B. nach Skonto) -> MANUAL_REQUIRED (nie raten).
 * - Alle Zeilen tragen `settlesEntryId` = Rechnungsbuchung (offener Posten und spätere Umbuchungen bleiben centgenau).
 *
 * ANNAHME (Plan-Ruling D8), mit Steuerberater zu bestätigen: Der Überhang mindert die Umsatzsteuer sofort im Monat der
 * Gutschrift (Berichtigung nach § 17 Abs. 1 UStG). Zeitpunkt der Berichtigung bei Ist-Versteuerung (Rückzahlung des
 * Entgelts vs. Ausstellung der Gutschrift) ist offen; bei abweichender Auskunft ändert sich nur diese Regel.
 *
 * Hinweis: Nach einer Gutschrift mit Überhang führt die Rechnungsgruppe Steuer auf zwei Konten; weitere Zahlungen oder
 * Gegenbuchungen auf diese Rechnung bucht der Lauf dann nicht automatisch (uneinheitliche Steuerkonten, Klärung von Hand).
 */
import { AccountingError } from "@/domain/accounting/errors";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { mulDivRoundHalfUp } from "@/lib/money";
import { journalInvoiceEntry, type InvoiceJournalInput } from "./journal-invoice";
import {
  account,
  baseKz,
  blocked,
  creditSigned,
  debitSigned,
  isBlocked,
  isSkipped,
  notDueKey,
  outputTaxAccounts,
  vatOutKey,
  type InvoiceLedger,
  type LedgerLine,
  type PostingBlocked,
  type PostingSkipped,
  type SystemAccounts,
} from "./journal-common";

export interface IstCreditInput {
  /** Gutschrift/Storno (Beleg + Plan aus `planOutgoingDocument`). */
  creditPlan: Pick<InvoiceJournalInput, "doc" | "plan">;
  /** Rechnungsbuchung der korrigierten Rechnung samt aller ausgleichenden Zeilen. */
  correctedLedger: InvoiceLedger;
  accounts: SystemAccounts;
}

function sum(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0);
}

interface CodeSplit {
  code: string;
  notDueAccount: number;
  creditTax: number;
  creditNet: number;
  /** Index der ersten Steuerzeile dieses Schlüssels im Entwurf (Position der neuen Zeilen). */
  at: number;
}

/** Journal-Entwurf der Gutschrift mit Aufteilung der Steuer (D8); blockiert/übergangen wie die normale Gutschrift. */
export function planIstCreditAfterTransfer(input: IstCreditInput): JournalEntryDraft | PostingBlocked | PostingSkipped {
  const { creditPlan, correctedLedger: ledger, accounts } = input;
  if (creditPlan.doc.type !== "CREDIT_NOTE") throw new AccountingError("VALIDATION");

  const draft = journalInvoiceEntry({ ...creditPlan, taxation: "IST", accounts, corrected: null });
  if (isBlocked(draft) || isSkipped(draft)) return draft;

  const notDueAccounts = new Set<number>();
  for (const rate of [1900, 700]) {
    const k = notDueKey(rate);
    const n = k === null ? null : account(accounts, k);
    if (n !== null) notDueAccounts.add(n);
  }
  const taxAccounts = outputTaxAccounts(accounts);

  // Steuer der Gutschrift je Schlüssel (nur Soll-Zeilen auf „nicht fällig“; Haben dort wäre eine Erhöhung -> von Hand).
  const splits = new Map<string, CodeSplit>();
  for (const [i, l] of draft.lines.entries()) {
    if (!notDueAccounts.has(l.accountNumber)) continue;
    if (l.side !== "D" || !l.taxCode) return blocked("MANUAL_REQUIRED", "Gutschrift mit erhöhender Umsatzsteuer, von Hand buchen");
    const s = splits.get(l.taxCode);
    if (s) {
      if (s.notDueAccount !== l.accountNumber) return blocked("MANUAL_REQUIRED", "Gutschrift mit uneinheitlichen Steuerkonten, von Hand buchen");
      s.creditTax += l.amountCents;
    } else {
      splits.set(l.taxCode, { code: l.taxCode, notDueAccount: l.accountNumber, creditTax: l.amountCents, creditNet: 0, at: i });
    }
  }
  for (const s of splits.values()) {
    // Nettozeilen ohne Kennzahl (die mit Kennzahl melden ihre Basis selbst).
    s.creditNet = sum(
      draft.lines
        .filter((l) => l.taxCode === s.code && !taxAccounts.has(l.accountNumber) && (l.vatKz ?? null) === null)
        .map((l) => debitSigned(l)),
    );
  }

  const ledgerLines: LedgerLine[] = [...ledger.lines, ...ledger.settling];
  const replacement = new Map<number, JournalLineDraft[]>();
  for (const s of splits.values()) {
    const code = taxCodeByValue(s.code);
    if (code === null) return blocked("MANUAL_REQUIRED", "Gutschrift mit unbekanntem Steuerschlüssel, von Hand buchen");
    const of = (accountNumber: number | null): LedgerLine[] =>
      accountNumber === null ? [] : ledgerLines.filter((l) => l.accountNumber === accountNumber && l.taxCode === s.code);

    const rest = Math.max(0, sum(of(s.notDueAccount).map(creditSigned)));
    const toNotDue = Math.min(s.creditTax, rest);
    const over = s.creditTax - toNotDue;
    const lines: JournalLineDraft[] = [];
    if (toNotDue > 0) lines.push({ accountNumber: s.notDueAccount, side: "D", amountCents: toNotDue, taxCode: s.code });
    if (over > 0) {
      const k = vatOutKey(code.rateBasisPoints);
      const vatOut = k === null ? null : account(accounts, k);
      if (vatOut === null) return blocked("MISSING_TAX_ACCOUNT", `Kein Umsatzsteuerkonto für ${code.rateBasisPoints / 100} % eingerichtet`);
      const dueLines = of(vatOut);
      const dueTax = sum(dueLines.map(creditSigned));
      const dueBase = Math.max(0, sum(dueLines.map((l) => l.vatBaseCents ?? 0)));
      if (over > dueTax) return blocked("MANUAL_REQUIRED", "Gutschrift über dem vereinnahmten Entgelt (z. B. nach Skonto): übersteigt die gebuchte Umsatzsteuer der Rechnung, von Hand buchen");
      // Wer die gebuchte Umsatzsteuer aufbraucht, nimmt exakt deren Bemessungsgrundlage zurück.
      const base = over === dueTax ? dueBase : Math.min(Math.max(mulDivRoundHalfUp(Math.max(s.creditNet, 0), over, s.creditTax), 0), dueBase);
      const kz = baseKz(code);
      lines.push({ accountNumber: vatOut, side: "D", amountCents: over, taxCode: s.code, vatKz: kz, vatBaseCents: kz === null ? null : base === 0 ? 0 : -base });
    }
    replacement.set(s.at, lines);
  }

  const out: JournalLineDraft[] = [];
  for (const [i, l] of draft.lines.entries()) {
    const r = replacement.get(i);
    if (r) out.push(...r);
    else if (!notDueAccounts.has(l.accountNumber)) out.push(l);
  }
  return { ...draft, lines: out.map((l) => ({ ...l, settlesEntryId: ledger.entryId })) };
}
