/**
 * Buchungsregel Eingangsbeleg -> Journal (rein, ohne Datenbank). Aus der Kontierung (Kategorie, Netto, Steuerschlüssel,
 * Steuer je Zeile) entsteht ein Journal-Entwurf; Fehler als `AccountingError` mit festem Text.
 *
 * - Je Kontierungszeile: Soll Kategoriekonto Netto (nicht abziehbare Vorsteuer 19/7 %: Netto + Steuer), danach die Steuerzeilen:
 *   Vorsteuer 19/7 % (Kz 66); § 13b: Haben Umsatzsteuer § 13b mit Basis-Kz (46 bzw. 84) und Bemessungsgrundlage, Soll
 *   Vorsteuer § 13b (Kz 67); ig. Erwerb: Haben Umsatzsteuer ig. Erwerb (Kz 89/93 + Basis), Soll Vorsteuer ig. Erwerb (Kz 61);
 *   Einfuhrumsatzsteuer: Soll Vorsteuer EUSt (Kz 62), Betrag aus dem Beleg, Netto 0.
 *   Kleinunternehmer (§ 19 Abs. 1 UStG) schulden die Steuer nach § 13b/ig. Erwerb ebenfalls, dürfen sie aber nicht abziehen
 *   (§ 19 Abs. 1 Satz 3, § 15 UStG): die Soll-Seite steht dann auf dem Kategoriekonto statt auf dem Vorsteuerkonto, ohne
 *   Kennzahl und ohne Kategorie (Steuerzeile; die EÜR zählt erst die Zahlung an das Finanzamt). Vorsteuer 19/7 % und
 *   Einfuhrumsatzsteuer sind für sie gesperrt (`SMALL_BUSINESS_INPUT_TAX`): „nicht abziehbar“ bzw. ohne Vorsteuer buchen.
 * - Gegenzeile: Haben Verbindlichkeiten (offen, Lieferant als Snapshot) bzw. Haben Geldkonto (sofort bezahlt),
 *   Betrag = Summe der zahlungswirksamen Beträge = Belegbrutto.
 * - Beleg in Fremdwährung, sofort bezahlt: Haben Geldkonto mit dem gezahlten Euro-Betrag, davor die Kursdifferenz.
 * - Gutschrift des Lieferanten: alle Seiten getauscht, Bemessungsgrundlagen negativ.
 *
 * Reihenfolge der Zeilen (Vertrag mit `incoming-payment.ts`): je Kontierungszeile zuerst die Aufwandszeile (mit
 * `categoryKey`), unmittelbar danach ihre Steuerzeilen (gleicher Steuerschlüssel, ohne `categoryKey`), am Ende die Gegenzeile
 * (ohne Steuerschlüssel und ohne Kategorie). Zeilen mit Betrag 0 entfallen.
 *
 * Die Versteuerungsart (Soll/Ist) ändert die Eingangsseite nicht: Vorsteuer ist mit Rechnung und Leistung abziehbar
 * (§ 15 UStG), die Steuer nach § 13b/ig. Erwerb entsteht unabhängig von der Ist-Versteuerung (§ 13b Abs. 2, § 13 Abs. 1 Nr. 6 UStG).
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import { AccountingError } from "@/domain/accounting/errors";
import { MAX_JOURNAL_CENTS, TAX_TOLERANCE_CENTS } from "@/domain/accounting/constants";
import { taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import { assertInputTaxAllowed } from "@/domain/accounting/tax-code/small-business";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import type { IncomingBookingMode } from "@/schemas/accounting-incoming";
import { account, berlinDay, compact, flipLine, journalText, type SystemAccounts, type Taxation } from "./journal-common";

/** Kategorierichtungen, die auf einem Eingangsbeleg erlaubt sind. */
export const INCOMING_CATEGORY_DIRECTIONS: ReadonlySet<string> = new Set(["EXPENSE", "ASSET", "TAX"]);

/** Schlüssel mit nicht abziehbarer Vorsteuer (Steuer gehört zum Aufwand, keine Vorsteuerzeile); ausdrücklich benannt. */
export const NON_DEDUCTIBLE_TAX_CODES: ReadonlySet<string> = new Set(["VST_NICHT_ABZ", "VST_NICHT_ABZ7"]);

/** Nicht abziehbare Vorsteuer? Ein unbekannter Schlüssel mit Satz, aber ohne Steuerkonto, wird abgelehnt (nie raten). */
export function isNonDeductible(code: TaxCode): boolean {
  if (NON_DEDUCTIBLE_TAX_CODES.has(code.code)) return true;
  if (code.taxAccountKey === null && code.rateBasisPoints > 0 && !code.directAmount) fail("VALIDATION");
  return false;
}

/**
 * Eigenbeleg (`OWN_RECEIPT`) nur mit Schlüsseln ohne abziehbare Vorsteuer (VST0, NO_VST, nicht abziehbar): ein Eigenbeleg ist
 * keine Rechnung (§ 15 Abs. 1 Nr. 1 UStG), sonst `OWN_RECEIPT_INPUT_TAX`.
 */
export function assertOwnReceiptTaxCode(docType: string, code: TaxCode): void {
  if (docType === "OWN_RECEIPT" && code.vatKzInput !== null) throw new AccountingError("OWN_RECEIPT_INPUT_TAX");
}

/** Belegtypen, die als Eingangsbeleg gebucht werden (OTHER nie). */
const BOOKABLE_DOC_TYPES: ReadonlySet<string> = new Set(["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT"]);

export interface IncomingDocRef {
  id: string;
  /** INVOICE | RECEIPT | CREDIT_NOTE | OWN_RECEIPT */
  docType: string;
  number: string | null;
  supplierName: string | null;
  /** Lieferant (Kontakt-Id) als Snapshot an der Kreditorzeile. */
  supplierContactId: string | null;
  issueDate: Date;
  /** Belegbrutto in Cent (> 0; bei Gutschrift der Gutschriftsbetrag positiv). */
  grossCents: number;
  /** Beleg in Fremdwährung: Originalbetrag für den Buchungstext („20,00 USD“). */
  originalAmount?: string;
}

/** Beleg in Fremdwährung sofort bezahlt: tatsächlich gezahlter Euro-Betrag und Konto für den Unterschied zum Belegbetrag. */
export interface IncomingFxPaid {
  paidCents: number;
  differenceAccount: number;
}

export interface IncomingCategoryRef {
  key: string;
  direction: string;
  /** Kontonummer des Kategoriekontos; null = ohne Konto. */
  accountNumber: number | null;
  archived: boolean;
  deductibleBasisPoints: number;
}

/** Kontierungszeile (wie `allocationLineSchema`; `taxCents` = angegebene Steuer, optional). */
export interface IncomingAllocationLine {
  categoryKey: string;
  netCents: number;
  taxCode: string;
  taxCents?: number | null;
  text?: string | null;
}

export interface PlanIncomingEntryInput {
  doc: IncomingDocRef;
  lines: readonly IncomingAllocationLine[];
  categories: readonly IncomingCategoryRef[];
  accounts: SystemAccounts;
  mode: IncomingBookingMode;
  /** Geldkonto bei sofort bezahlt (PAID), sonst null. */
  moneyAccount: number | null;
  /** Versteuerungsart des Jahres; wirkt auf der Eingangsseite nicht (siehe Kopfkommentar). */
  taxation: Taxation;
  /** Kleinunternehmer (§ 19 UStG): nie Vorsteuerabzug. */
  smallBusiness?: boolean;
  /** Buchungsdatum (Standard: Belegdatum); wird auf den Berliner Tag gesetzt. */
  bookingDate?: Date;
  /** Nur bei PAID: der Unterschied zum Belegbetrag wird als Kursdifferenz gebucht (die Steuer bleibt unverändert). */
  fxPaid?: IncomingFxPaid;
}

function fail(code: "VALIDATION" | "TAX_MISMATCH" | "ALLOCATION_SUM_MISMATCH" | "CATEGORY_UNUSABLE" | "ACCOUNT_UNKNOWN" | "INCOMING_NOT_BOOKABLE"): never {
  throw new AccountingError(code);
}

function isCents(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_JOURNAL_CENTS;
}

/** Steuerschlüssel der Eingangsseite oder VALIDATION. */
export function incomingTaxCode(value: string): TaxCode {
  const code = taxCodeByValue(value);
  if (code === null || code.side !== "IN") fail("VALIDATION");
  return code;
}

/** § 13b oder ig. Erwerb: Steuer und Vorsteuer gleichzeitig (Paar), nicht zahlungswirksam. */
export function isSelfAssessed(code: TaxCode): boolean {
  return code.counterAccountKey !== null;
}

/**
 * Steuer einer Kontierungszeile in Cent.
 * - VST19/VST7/VST_NICHT_ABZ/VST_NICHT_ABZ7: `mulDivRoundHalfUp(netto, Satz, 10000)`; eine angegebene Steuer gilt, wenn sie höchstens
 *   `TAX_TOLERANCE_CENTS` abweicht (sonst `TAX_MISMATCH`). Netto 0 verlangt Steuer 0.
 * - § 13b/ig. Erwerb: immer gerechnet (der Beleg weist keine Steuer aus), eine Angabe wird nicht verwendet.
 * - VST0/NO_VST: 0 (Angabe über der Toleranz -> `TAX_MISMATCH`).
 * - EUST: Steuer = Angabe (Pflicht), Netto muss 0 sein (sonst `VALIDATION`).
 */
export function computeLineTax(line: Pick<IncomingAllocationLine, "netCents" | "taxCents">, code: TaxCode): number {
  if (code.side !== "IN") fail("VALIDATION");
  if (!isCents(line.netCents)) fail("VALIDATION");
  const input = line.taxCents ?? null;
  if (input !== null && !isCents(input)) fail("VALIDATION");
  if (code.directAmount) {
    if (line.netCents !== 0 || input === null) fail("VALIDATION");
    return input;
  }
  if (code.rateBasisPoints === 0) {
    if (input !== null && input > TAX_TOLERANCE_CENTS) fail("TAX_MISMATCH");
    return 0;
  }
  const computed = mulDivRoundHalfUp(line.netCents, code.rateBasisPoints, 10000);
  if (isSelfAssessed(code)) return computed;
  if (input === null) return computed;
  if (Math.abs(input - computed) > TAX_TOLERANCE_CENTS) fail("TAX_MISMATCH");
  if (line.netCents === 0 && input !== 0) fail("TAX_MISMATCH");
  return input;
}

/**
 * Zahlungswirksamer Betrag einer Zeile (Beitrag zum Belegbrutto): Vorsteuer 19/7 % und nicht abziehbar (19/7 %) = Netto + Steuer;
 * VST0/NO_VST = Netto; § 13b/ig. Erwerb = Netto (Steuer schuldet der Empfänger selbst); EUST = Steuer.
 * `taxCents` = Ergebnis von `computeLineTax`.
 */
export function payableOf(line: { netCents: number; taxCents: number }, code: TaxCode): number {
  if (code.directAmount) return line.taxCents;
  if (isSelfAssessed(code) || code.rateBasisPoints === 0) return line.netCents;
  return line.netCents + line.taxCents;
}

/** Buchungstext „<Lieferant> <Belegnr.>“ (bereinigt, ≤ 200), ohne Angaben „Eingangsbeleg“. */
export function incomingEntryText(doc: Pick<IncomingDocRef, "supplierName" | "number">): string {
  const text = journalText([doc.supplierName ?? "", doc.number ?? ""].join(" "));
  return text.length > 0 ? text : "Eingangsbeleg";
}

function requireAccount(accounts: SystemAccounts, key: TaxCode["taxAccountKey"]): number {
  if (key === null) fail("ACCOUNT_UNKNOWN");
  const n = account(accounts, key);
  if (n === null) fail("ACCOUNT_UNKNOWN");
  return n;
}

function kz(n: number | null): string | null {
  return n === null ? null : String(n);
}

function lineText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const t = journalText(value);
  return t.length > 0 ? t : null;
}

/** Journalzeilen einer Kontierungszeile (Richtung Rechnung) und ihr zahlungswirksamer Betrag. */
function allocationLines(
  line: IncomingAllocationLine,
  category: IncomingCategoryRef,
  categoryAccount: number,
  accounts: SystemAccounts,
  smallBusiness: boolean,
): { lines: JournalLineDraft[]; payable: number } {
  const code = incomingTaxCode(line.taxCode);
  const tax = computeLineTax(line, code);
  const payable = payableOf({ netCents: line.netCents, taxCents: tax }, code);
  const taxCode = code.code;
  const nonDeductible = isNonDeductible(code);
  const expenseAmount = nonDeductible ? line.netCents + tax : line.netCents;
  // § 13b/ig. Erwerb mit Steuer 0 (Kleinstbetrag): keine Steuerzeilen, die Bemessungsgrundlage trägt die Aufwandszeile.
  const baseOnExpense = isSelfAssessed(code) && tax === 0 && code.vatKzBase !== null;
  const expense: JournalLineDraft | null =
    expenseAmount === 0
      ? null
      : {
          accountNumber: categoryAccount,
          side: "D",
          amountCents: expenseAmount,
          taxCode,
          vatKz: baseOnExpense ? kz(code.vatKzBase) : null,
          vatBaseCents: baseOnExpense ? line.netCents : null,
          categoryKey: category.key,
          deductibleBasisPoints: category.deductibleBasisPoints,
          text: lineText(line.text),
        };
  const out: (JournalLineDraft | null)[] = [expense];
  if (tax !== 0) {
    if (isSelfAssessed(code)) {
      const outAccount = requireAccount(accounts, code.counterAccountKey);
      const inAccount = smallBusiness ? categoryAccount : requireAccount(accounts, code.taxAccountKey);
      out.push(
        { accountNumber: outAccount, side: "C", amountCents: tax, taxCode, vatKz: kz(code.vatKzBase), vatBaseCents: line.netCents },
        { accountNumber: inAccount, side: "D", amountCents: tax, taxCode, vatKz: smallBusiness ? null : kz(code.vatKzInput) },
      );
    } else if (!nonDeductible) {
      const inAccount = requireAccount(accounts, code.taxAccountKey);
      out.push({ accountNumber: inAccount, side: "D", amountCents: tax, taxCode, vatKz: kz(code.vatKzInput) });
    }
  }
  return { lines: compact(out), payable };
}

/**
 * Kursdifferenz in Richtung Rechnung: weniger gezahlt als verbucht = Haben (Ertrag), mehr gezahlt = Soll (Aufwand). Ohne
 * Steuerschlüssel und Kategorie: Kursänderungen zwischen Leistung und Zahlung ändern die Umsatzsteuer nicht (UStAE 16.4).
 */
export function fxDifferenceLine(differenceCents: number, accountNumber: number): JournalLineDraft {
  return { accountNumber, side: differenceCents > 0 ? "C" : "D", amountCents: Math.abs(differenceCents) };
}

/** Journal-Entwurf eines Eingangsbelegs (Herkunft INCOMING, `originId` = Beleg-Id). Fehler als `AccountingError`. */
export function planIncomingEntry(input: PlanIncomingEntryInput): JournalEntryDraft {
  const { doc, lines, categories, accounts, mode } = input;
  if (!BOOKABLE_DOC_TYPES.has(doc.docType)) fail("INCOMING_NOT_BOOKABLE");
  if (!isCents(doc.grossCents) || doc.grossCents === 0) fail("VALIDATION");
  if (lines.length === 0) fail("VALIDATION");
  if (!(doc.issueDate instanceof Date) || Number.isNaN(doc.issueDate.getTime())) fail("VALIDATION");
  const byKey = new Map(categories.map((c) => [c.key, c]));

  const journal: JournalLineDraft[] = [];
  let payableTotal = 0;
  for (const line of lines) {
    const category = byKey.get(line.categoryKey);
    if (!category || category.archived || category.accountNumber === null || !INCOMING_CATEGORY_DIRECTIONS.has(category.direction)) {
      fail("CATEGORY_UNUSABLE");
    }
    assertOwnReceiptTaxCode(doc.docType, incomingTaxCode(line.taxCode));
    assertInputTaxAllowed(line.taxCode, input.smallBusiness === true);
    const r = allocationLines(line, category, category.accountNumber, accounts, input.smallBusiness === true);
    journal.push(...r.lines);
    payableTotal += r.payable;
  }
  if (payableTotal !== doc.grossCents) fail("ALLOCATION_SUM_MISMATCH");

  let counter: JournalLineDraft;
  if (mode === "OPEN") {
    const payables = account(accounts, "PAYABLES");
    if (payables === null) fail("ACCOUNT_UNKNOWN");
    counter = { accountNumber: payables, side: "C", amountCents: payableTotal, customerId: doc.supplierContactId };
  } else {
    const money = input.moneyAccount;
    if (money === null || !Number.isInteger(money) || money < 1) fail("VALIDATION");
    const paid = input.fxPaid?.paidCents ?? payableTotal;
    if (!isCents(paid) || paid === 0) fail("VALIDATION");
    if (input.fxPaid !== undefined && paid !== payableTotal) journal.push(fxDifferenceLine(payableTotal - paid, input.fxPaid.differenceAccount));
    counter = { accountNumber: money, side: "C", amountCents: paid };
  }
  journal.push(counter);

  const result = doc.docType === "CREDIT_NOTE" ? journal.map(flipLine) : journal;
  const documentDate = berlinDay(doc.issueDate);
  return {
    origin: "INCOMING",
    originId: doc.id,
    documentDate,
    bookingDate: input.bookingDate ? berlinDay(input.bookingDate) : documentDate,
    text: doc.originalAmount === undefined ? incomingEntryText(doc) : journalText(`${incomingEntryText(doc)} (${doc.originalAmount})`),
    lines: result,
  };
}
