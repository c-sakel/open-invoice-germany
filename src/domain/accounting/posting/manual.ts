/**
 * Buchungsregel Handbuchung (rein, ohne Datenbank): aus der geprüften Eingabe (`manualEntrySchema`) entsteht ein
 * Journal-Entwurf mit Herkunft `MANUAL`, Pflichtbegründung und Idempotenz-Id des Aufrufers. Geld in Integer-Cent.
 *
 * Modus `CATEGORY` (Bruttobetrag über eine Kategorie und ein Geldkonto):
 * - `flow OUT` (Ausgabe): D Kategoriekonto netto, D Vorsteuer (Eingangsschlüssel, Kz 66), C Geldkonto brutto.
 *   Ohne Vorsteuerabzug (VST0, NO_VST, VST_NICHT_ABZ) geht das Brutto auf das Kategoriekonto.
 * - `flow IN` (Einnahme): D Geldkonto brutto, C Kategoriekonto netto, C `VAT_OUT_<satz>` mit Kz und Basis (Ausgangsschlüssel).
 *   Die Umsatzsteuer ist sofort fällig, auch bei Ist-Versteuerung: eine Handeinnahme ist ein Geldeingang, das Entgelt ist
 *   damit vereinnahmt (§ 13 Abs. 1 Nr. 1 lit. b, § 20 UStG); ein Konto „nicht fällig“ wird nie angesprochen.
 *   Steuerfreie Schlüssel: Kennzahl der Bemessungsgrundlage an der Erlöszeile.
 * - Steuer aus Brutto: `mulDivRoundHalfUp(brutto, satz, 10000 + satz)`; ist sie 0 (Kleinstbetrag), trägt die Erlöszeile die Kz.
 * - Schlüssel passt nicht zur Richtung (Ausgabe braucht Eingangsschlüssel, Einnahme Ausgangsschlüssel) -> VALIDATION.
 * - § 13b und ig. Erwerb (nur Ausgabe): der gezahlte Betrag ist das Netto (die Rechnung weist keine Steuer aus). Aufwand in
 *   voller Höhe, dazu Haben Umsatzsteuer (Basis-Kz und Bemessungsgrundlage) und Soll Vorsteuer gleich hoch; der Abzug
 *   verlangt keine ordnungsgemäße Rechnung (§ 15 Abs. 1 Satz 1 Nr. 3 und 4 UStG). Kleinunternehmer: Soll-Seite auf dem
 *   Kategoriekonto statt Vorsteuer (kein Abzug), wie beim Eingangsbeleg.
 * - Kleinunternehmer: Vorsteuer 19/7 % als Standard der Kategorie entfällt (NO_VST, Brutto in den Aufwand), ausdrücklich
 *   angegeben -> `SMALL_BUSINESS_INPUT_TAX`.
 * - Einfuhrumsatzsteuer: Betrag aus dem Zollbescheid, nur über den Eingangsbeleg (`IMPORT_VAT_VIA_RECEIPT`).
 * - Privat (`PRIVATENTNAHME`: D Entnahmekonto, C Geld; `PRIVATEINLAGE`: D Geld, C Einlagekonto), Umbuchung und Steuerzahlung:
 *   ohne Steuerschlüssel; ein angegebener Schlüssel -> VALIDATION, der Standardschlüssel der Kategorie entfällt.
 * - Geldkonto nur Art MONEY oder Systemkonto BANK/CASH, nicht archiviert, verschieden vom Kategoriekonto.
 *
 * Modus `ACCOUNTS`: D/C je eine Zeile ohne Steuer; Konten verschieden, bekannt, nicht archiviert, keine Steuerkonten
 * (Systemschlüssel `VAT_*`/`INPUT_VAT_*`, damit keine Kennzahl ohne Steuerschlüssel entsteht) und keine Debitoren-/
 * Kreditoren-Sammelkonten (`RECEIVABLES`/`PAYABLES`: offene Posten nur über Belege und Zahlungen) -> VALIDATION.
 */
import { AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";
import { isOssTaxCode, taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import type { SystemKey } from "@/domain/accounting/chart/system-keys";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { mulDivRoundHalfUp } from "@/lib/money";
import { berlinMidnight } from "@/lib/berlin-time";
import type { CategoryDirection, LedgerKind, ManualEntryInput } from "@/schemas/accounting";
import { journalText, type Taxation } from "./journal-common";
import { assertInputTaxAllowed, defaultTaxCodeFor } from "@/domain/accounting/tax-code/small-business";
import { isTaxSystemKey } from "./kz";

export interface ManualCategory {
  key: string;
  direction: CategoryDirection;
  /** Kontonummer der Kategorie im Kontenplan; null = nicht belegt. */
  accountNumber: number | null;
  defaultTaxCode: string | null;
  deductibleBasisPoints: number;
  archived: boolean;
}

export interface ManualAccount {
  number: number;
  kind: LedgerKind;
  systemKey: string | null;
  archived: boolean;
}

export interface ManualContext {
  categories: readonly ManualCategory[];
  accounts: readonly ManualAccount[];
  /**
   * Versteuerungsart des Jahres der Buchung. Ohne Einfluss auf die Zeilen: eine Handeinnahme ist ein Geldeingang, die
   * Umsatzsteuer ist bei Soll und Ist sofort fällig (siehe Kopfkommentar). Für Aufrufer und Prüfung mitgeführt.
   */
  taxation: Taxation;
  /** Kleinunternehmer (§ 19 UStG): nie Vorsteuerabzug. */
  smallBusiness?: boolean;
}

type CategoryInput = Extract<ManualEntryInput, { mode: "CATEGORY" }>;
type AccountsInput = Extract<ManualEntryInput, { mode: "ACCOUNTS" }>;

function fail(code: AccountingErrorCode): never {
  throw new AccountingError(code);
}

/** ISO-Tag (YYYY-MM-DD) -> Berliner Mitternacht. */
function dayOf(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) fail("VALIDATION");
  return berlinMidnight(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** Kontenpaar: keine Steuerkonten (Systemschlüssel `VAT_*`, `INPUT_VAT_*`, `OSS_TAX_*`, auch Vorauszahlung). */
function isTaxAccount(a: ManualAccount): boolean {
  return a.systemKey !== null && (a.systemKey.startsWith("VAT_") || a.systemKey.startsWith("INPUT_VAT_") || a.systemKey.startsWith("OSS_TAX_"));
}

/** Debitoren-/Kreditoren-Sammelkonto: im Kontenpaar gesperrt. */
function isOpenItemAccount(a: ManualAccount): boolean {
  return a.systemKey === "RECEIVABLES" || a.systemKey === "PAYABLES";
}

/** Konto des Kontenplans: unbekannt -> ACCOUNT_UNKNOWN, archiviert -> ACCOUNT_ARCHIVED. */
function usableAccount(accounts: readonly ManualAccount[], number: number): ManualAccount {
  const a = accounts.find((x) => x.number === number);
  if (!a) fail("ACCOUNT_UNKNOWN");
  if (a.archived) fail("ACCOUNT_ARCHIVED");
  return a;
}

/** Systemkonto (z. B. Vorsteuer 19 %): fehlt es oder ist es archiviert, wird nicht gebucht (nie raten). */
function systemAccount(accounts: readonly ManualAccount[], key: SystemKey): number {
  const a = accounts.find((x) => x.systemKey === key);
  if (!a) fail("ACCOUNT_UNKNOWN");
  if (a.archived) fail("ACCOUNT_ARCHIVED");
  return a.number;
}

/** Geldkonto: nur Art MONEY oder Systemkonto BANK/CASH, nicht archiviert. */
export function moneyAccount(accounts: readonly ManualAccount[], number: number): number {
  const a = usableAccount(accounts, number);
  if (a.kind !== "MONEY" && a.systemKey !== "BANK" && a.systemKey !== "CASH") fail("VALIDATION");
  return a.number;
}

/** Erlaubte Richtungen je Kategorie-Richtung; Privat: Entnahmekonto nur Ausgabe, Einlagekonto nur Einnahme. */
function flowAllowed(category: ManualCategory, account: ManualAccount, flow: "IN" | "OUT"): boolean {
  switch (category.direction) {
    case "INCOME":
      return flow === "IN";
    case "EXPENSE":
    case "ASSET":
      return flow === "OUT";
    case "PRIVATE":
      if (account.systemKey === "PRIVATE_DEPOSIT") return flow === "IN";
      if (account.systemKey === "PRIVATE_WITHDRAWAL") return flow === "OUT";
      return true;
    case "TRANSFER":
    case "TAX":
      return true;
    case "WITHDRAWAL":
      // Wertabgaben werden nur im Wertabgabe-Dienst gebucht, nie als Handbuchung, Bank- oder Kassenbuchung.
      return false;
  }
}

/** Zusatzregel Bank/Kasse (D8): private Steuern nur als Ausgabe. */
function bankFlowAllowed(category: ManualCategory, flow: "IN" | "OUT"): boolean {
  return category.key !== "PRIVATSTEUERN" || flow === "OUT";
}

/** Richtungen ohne Steuer: Privat, Umbuchung zwischen Geldkonten, Steuerzahlung/-erstattung. */
function withoutTax(direction: CategoryDirection): boolean {
  return direction === "PRIVATE" || direction === "TRANSFER" || direction === "TAX";
}

/** Eingabe des Kategorie-Kerns: gemeinsam für Handbuchung, Bankzuordnung und Kasse. */
export interface CategoryPlanInput {
  /** Aufgelöste Kategorie; `undefined` (unbekannt) -> CATEGORY_UNUSABLE. */
  category: ManualCategory | undefined;
  flow: "IN" | "OUT";
  grossCents: number;
  moneyAccountNumber: number;
  taxCode?: string;
}

export interface CategoryPlanOptions {
  /** Fehlercode bei unpassender Richtung (Handbuchung VALIDATION, Bank/Kasse BANK_DIRECTION_MISMATCH). */
  flowMismatchCode?: AccountingErrorCode;
  /**
   * Regeln für Bank und Kasse (D8): private Steuern nur als Ausgabe (Erstattungen laufen über eine Einlage). Anlagenkauf
   * (ASSET) ist seit Plan 24d D8 Ziel, wie jede Ausgabe nur in Richtung OUT und mit Vorsteuer wie EXPENSE.
   */
  bankRules?: boolean;
  /** Kleinunternehmer (§ 19 UStG): nie Vorsteuerabzug. */
  smallBusiness?: boolean;
}

/** Steuerschlüssel: muss zur Richtung passen; EUSt nur über den Eingangsbeleg. */
function resolveTaxCode(input: CategoryPlanInput, category: ManualCategory, smallBusiness: boolean): TaxCode | null {
  if (withoutTax(category.direction)) {
    if (input.taxCode !== undefined) fail("VALIDATION");
    return null;
  }
  const value = input.taxCode ?? defaultTaxCodeFor(category.defaultTaxCode, smallBusiness);
  if (value === null || value === undefined) return null;
  const code = taxCodeByValue(value);
  if (code === null) fail("VALIDATION");
  if (code.side !== (input.flow === "OUT" ? "IN" : "OUT")) fail("VALIDATION");
  // Betrag aus dem Zollbescheid (EUSt), nicht aus dem gezahlten Betrag ableitbar: nur über den Eingangsbeleg.
  // One-Stop-Shop: Land und Satz stehen nur auf der Rechnung.
  if (isOssTaxCode(code)) fail("VALIDATION");
  if (code.directAmount) fail("IMPORT_VAT_VIA_RECEIPT");
  assertInputTaxAllowed(code.code, smallBusiness);
  return code;
}

/** Ausgabe mit § 13b bzw. ig. Erwerb: gezahlter Betrag = Netto, Steuer und Vorsteuer (Kleinunternehmer: Aufwand) gleich hoch. */
function selfAssessedLines(
  code: TaxCode,
  outKey: SystemKey,
  category: ManualCategory,
  categoryAccount: number,
  money: number,
  net: number,
  accounts: readonly ManualAccount[],
  smallBusiness: boolean,
): JournalLineDraft[] {
  const tax = mulDivRoundHalfUp(net, code.rateBasisPoints, 10000);
  const kzOf = (n: number | null): string | null => (n === null ? null : String(n));
  const expense: JournalLineDraft = {
    accountNumber: categoryAccount,
    side: "D",
    amountCents: net,
    taxCode: code.code,
    categoryKey: category.key,
    deductibleBasisPoints: category.deductibleBasisPoints,
  };
  const paid: JournalLineDraft = { accountNumber: money, side: "C", amountCents: net };
  // Steuer gerundet 0 (Kleinstbetrag): die Bemessungsgrundlage trägt die Aufwandszeile.
  if (tax === 0) return [{ ...expense, vatKz: kzOf(code.vatKzBase), vatBaseCents: net }, paid];
  if (code.taxAccountKey === null) fail("ACCOUNT_UNKNOWN");
  return [
    expense,
    { accountNumber: systemAccount(accounts, outKey), side: "C", amountCents: tax, taxCode: code.code, vatKz: kzOf(code.vatKzBase), vatBaseCents: net },
    smallBusiness
      ? { accountNumber: categoryAccount, side: "D", amountCents: tax, taxCode: code.code }
      : { accountNumber: systemAccount(accounts, code.taxAccountKey), side: "D", amountCents: tax, taxCode: code.code, vatKz: kzOf(code.vatKzInput) },
    paid,
  ];
}

/** Kategorie-Kern (rein): Zeilen einer Ausgabe/Einnahme über Kategorie und Geldkonto, siehe Kopfkommentar. */
export function planCategoryLines(input: CategoryPlanInput, accounts: readonly ManualAccount[], options: CategoryPlanOptions = {}): JournalLineDraft[] {
  const category = input.category;
  if (!category || category.archived || category.accountNumber === null) fail("CATEGORY_UNUSABLE");
  const categoryAccount = accounts.find((a) => a.number === category.accountNumber);
  if (!categoryAccount || categoryAccount.archived) fail("CATEGORY_UNUSABLE");
  // Umsatzsteuer-/Vorsteuerkonten nie als Kategoriekonto: dort entstünde eine Steuerzeile ohne passende Kennzahl.
  if (isTaxSystemKey(categoryAccount.systemKey)) fail("CATEGORY_UNUSABLE");
  if (!flowAllowed(category, categoryAccount, input.flow) || (options.bankRules === true && !bankFlowAllowed(category, input.flow))) {
    fail(options.flowMismatchCode ?? "VALIDATION");
  }

  const money = moneyAccount(accounts, input.moneyAccountNumber);
  if (money === categoryAccount.number) fail("VALIDATION");

  const code = resolveTaxCode(input, category, options.smallBusiness === true);
  const gross = input.grossCents;
  const rate = code?.rateBasisPoints ?? 0;
  if (code !== null && code.counterAccountKey !== null) return selfAssessedLines(code, code.counterAccountKey, category, categoryAccount.number, money, gross, accounts, options.smallBusiness === true);
  // Steuerzeile nur mit eigenem Steuerkonto (VST19/7, UST19/7); VST_NICHT_ABZ hat keins: Brutto in den Aufwand.
  const taxKey = code !== null && rate > 0 ? code.taxAccountKey : null;
  const tax = taxKey === null ? 0 : mulDivRoundHalfUp(gross, rate, 10000 + rate);
  const net = gross - tax;
  const taxAccount = taxKey !== null && tax > 0 ? systemAccount(accounts, taxKey) : null;

  const categoryLine: JournalLineDraft = {
    accountNumber: categoryAccount.number,
    side: input.flow === "OUT" ? "D" : "C",
    amountCents: net,
    taxCode: code?.code ?? null,
    categoryKey: category.key,
    deductibleBasisPoints: category.deductibleBasisPoints,
  };

  if (input.flow === "OUT") {
    const lines: JournalLineDraft[] = [categoryLine];
    if (taxAccount !== null && code !== null) {
      lines.push({
        accountNumber: taxAccount,
        side: "D",
        amountCents: tax,
        taxCode: code.code,
        vatKz: code.vatKzInput === null ? null : String(code.vatKzInput),
      });
    }
    lines.push({ accountNumber: money, side: "C", amountCents: gross });
    return lines;
  }

  // Einnahme: Kennzahl an der Steuerzeile; steuerfrei bzw. Steuer 0 an der Erlöszeile.
  const kz = code === null || code.vatKzBase === null ? null : String(code.vatKzBase);
  const lines: JournalLineDraft[] = [{ accountNumber: money, side: "D", amountCents: gross }];
  if (taxAccount !== null && code !== null) {
    lines.push(categoryLine, { accountNumber: taxAccount, side: "C", amountCents: tax, taxCode: code.code, vatKz: kz, vatBaseCents: kz === null ? null : net });
  } else {
    lines.push({ ...categoryLine, vatKz: kz, vatBaseCents: kz === null ? null : net });
  }
  return lines;
}

function categoryLines(input: CategoryInput, ctx: ManualContext): JournalLineDraft[] {
  return planCategoryLines(
    {
      category: ctx.categories.find((c) => c.key === input.categoryKey),
      flow: input.flow,
      grossCents: input.grossCents,
      moneyAccountNumber: input.moneyAccountNumber,
      taxCode: input.taxCode,
    },
    ctx.accounts,
    { smallBusiness: ctx.smallBusiness === true },
  );
}

function accountLines(input: AccountsInput, ctx: ManualContext): JournalLineDraft[] {
  if (input.debitAccount === input.creditAccount) fail("VALIDATION");
  const debit = usableAccount(ctx.accounts, input.debitAccount);
  const credit = usableAccount(ctx.accounts, input.creditAccount);
  if (isTaxAccount(debit) || isTaxAccount(credit)) fail("VALIDATION");
  // Offene Posten laufen nur über Belege und Zahlungen (Sammelkonto = Summe der offenen Posten).
  if (isOpenItemAccount(debit) || isOpenItemAccount(credit)) fail("VALIDATION");
  return [
    { accountNumber: debit.number, side: "D", amountCents: input.amountCents },
    { accountNumber: credit.number, side: "C", amountCents: input.amountCents },
  ];
}

/** Journal-Entwurf einer Handbuchung; Fehler als AccountingError mit festem Text. */
export function planManualEntry(input: ManualEntryInput, ctx: ManualContext): JournalEntryDraft {
  const day = dayOf(input.date);
  const lines = input.mode === "CATEGORY" ? categoryLines(input, ctx) : accountLines(input, ctx);
  return {
    origin: "MANUAL",
    originId: null,
    documentDate: day,
    bookingDate: day,
    text: journalText(input.text),
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    lines,
  };
}

/**
 * Prüfung für Bank und Kasse (D8) ohne Zeilenbildung: ist die Kategorie für diese Richtung nutzbar?
 * Archiviert, ohne Konto oder Steuerkonto -> CATEGORY_UNUSABLE; Richtung passt nicht (z. B. Anlagenkauf als Einnahme)
 * -> BANK_DIRECTION_MISMATCH.
 */
export function assertCategoryUsableForFlow(category: ManualCategory | undefined, accounts: readonly ManualAccount[], flow: "IN" | "OUT", taxCode?: string | null, smallBusiness = false): void {
  if (!category || category.archived || category.accountNumber === null) fail("CATEGORY_UNUSABLE");
  const account = accounts.find((a) => a.number === category.accountNumber);
  if (!account || account.archived || isTaxSystemKey(account.systemKey)) fail("CATEGORY_UNUSABLE");
  if (!flowAllowed(category, account, flow) || !bankFlowAllowed(category, flow)) fail("BANK_DIRECTION_MISMATCH");
  // Steuerschlüssel (z. B. aus einer Regel): bekannt, passend zur Richtung, für die Kategorie zulässig (sonst VALIDATION).
  resolveTaxCode({ category, flow, grossCents: 1, moneyAccountNumber: 0, taxCode: taxCode ?? undefined }, category, smallBusiness);
}
