/**
 * Buchungsregel unentgeltliche Wertabgabe (rein, ohne Datenbank; § 3 Abs. 1b und 9a UStG): der Unternehmer entnimmt
 * Ware oder nutzt Betriebsvermögen bzw. Leistungen privat. Die Bemessungsgrundlage (netto) gibt der Bediener an; es gibt
 * keine 1-%-Automatik und kein Fahrtenbuch.
 *
 * - Mit Steuersatz (Standardschlüssel der Kategorie UST19/UST7): D `PRIVATE_WITHDRAWAL` brutto, C Kategoriekonto netto,
 *   C `VAT_OUT_19`/`VAT_OUT_7` Steuer (`mulDivRoundHalfUp(netto, satz, 10000)`) mit Kennzahl 81 bzw. 86 und Bemessungsgrundlage.
 *   Ist die Steuer 0 (Kleinstbetrag), trägt die Erlöszeile Kennzahl und Basis.
 * - Ohne Steuer (Kategorie ohne Standardschlüssel): D `PRIVATE_WITHDRAWAL` / C Kategoriekonto, keine Kennzahl.
 * - Kleinunternehmer (§ 19 Abs. 1 UStG, gilt auch für unentgeltliche Wertabgaben): immer ohne Umsatzsteuer, unabhängig vom
 *   Standardschlüssel der Kategorie: D `PRIVATE_WITHDRAWAL` netto / C Kategoriekonto netto mit Schlüssel `UST0_KU`, keine
 *   Steuerzeile, keine Kennzahl 81/86.
 * - Die Umsatzsteuer ist sofort fällig, auch bei Ist-Versteuerung (§ 13 Abs. 1 Nr. 2 UStG): ein Konto „nicht fällig“ wird
 *   nie angesprochen.
 * - Herkunft `MANUAL`, Pflichtbegründung, Text „Unentgeltliche Wertabgabe“.
 */
import { AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import type { SystemKey } from "@/domain/accounting/chart/system-keys";
import { berlinMidnight } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import { journalText } from "./journal-common";
import type { ManualAccount, ManualCategory } from "./manual";

export const WITHDRAWAL_TEXT = "Unentgeltliche Wertabgabe";

export interface WithdrawalPlanInput {
  /** Aufgelöste Kategorie; `undefined` (unbekannt) -> WITHDRAWAL_CATEGORY. */
  category: ManualCategory | undefined;
  netCents: number;
  /** Buchungstag (ISO, Berliner Kalendertag). */
  day: string;
  accounts: readonly ManualAccount[];
  reason: string;
  idempotencyKey: string;
  /** Kleinunternehmer (§ 19 UStG): Wertabgabe ohne Umsatzsteuer. */
  smallBusiness: boolean;
}

/** Steuerschlüssel der Erlöszeile einer Wertabgabe des Kleinunternehmers (ohne Steuerkonto und Kennzahl). */
export const WITHDRAWAL_SMALL_BUSINESS_TAX_CODE = "UST0_KU";

function fail(code: AccountingErrorCode): never {
  throw new AccountingError(code);
}

function systemAccount(accounts: readonly ManualAccount[], key: SystemKey): number {
  const a = accounts.find((x) => x.systemKey === key);
  if (!a) fail("ACCOUNT_UNKNOWN");
  if (a.archived) fail("ACCOUNT_ARCHIVED");
  return a.number;
}

export function planWithdrawal(input: WithdrawalPlanInput): JournalEntryDraft {
  const category = input.category;
  if (!category || category.direction !== "WITHDRAWAL" || category.archived || category.accountNumber === null) fail("WITHDRAWAL_CATEGORY");
  if (!Number.isInteger(input.netCents) || input.netCents < 1) fail("AMOUNT_INVALID");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.day);
  if (!m) fail("VALIDATION");
  const day = berlinMidnight(Number(m[1]), Number(m[2]), Number(m[3]));

  const account = input.accounts.find((a) => a.number === category.accountNumber);
  if (!account) fail("ACCOUNT_UNKNOWN");
  if (account.archived) fail("ACCOUNT_ARCHIVED");
  if (account.kind !== "REVENUE" || account.systemKey !== null) fail("WITHDRAWAL_CATEGORY");

  // Steuerschlüssel der Kategorie: nur 19 % und 7 % (Ausgang, mit Steuerkonto) oder keiner.
  const code = category.defaultTaxCode === null ? null : taxCodeByValue(category.defaultTaxCode);
  if (category.defaultTaxCode !== null && (code === null || code.side !== "OUT" || code.rateBasisPoints <= 0 || code.taxAccountKey === null || code.vatKzBase === null)) {
    fail("WITHDRAWAL_CATEGORY");
  }

  const net = input.netCents;
  const privat = systemAccount(input.accounts, "PRIVATE_WITHDRAWAL");
  const categoryLine: JournalLineDraft = {
    accountNumber: account.number,
    side: "C",
    amountCents: net,
    categoryKey: category.key,
    deductibleBasisPoints: category.deductibleBasisPoints,
  };
  const lines: JournalLineDraft[] = [];

  if (input.smallBusiness) {
    lines.push({ accountNumber: privat, side: "D", amountCents: net }, { ...categoryLine, taxCode: WITHDRAWAL_SMALL_BUSINESS_TAX_CODE });
  } else if (code === null || code.taxAccountKey === null || code.vatKzBase === null) {
    lines.push({ accountNumber: privat, side: "D", amountCents: net }, categoryLine);
  } else {
    const kz = String(code.vatKzBase);
    const tax = mulDivRoundHalfUp(net, code.rateBasisPoints, 10000);
    if (tax > 0) {
      lines.push(
        { accountNumber: privat, side: "D", amountCents: net + tax },
        { ...categoryLine, taxCode: code.code },
        { accountNumber: systemAccount(input.accounts, code.taxAccountKey), side: "C", amountCents: tax, taxCode: code.code, vatKz: kz, vatBaseCents: net },
      );
    } else {
      // Kleinstbetrag ohne Steuerzeile: die Erlöszeile trägt Kennzahl und Basis.
      lines.push({ accountNumber: privat, side: "D", amountCents: net }, { ...categoryLine, taxCode: code.code, vatKz: kz, vatBaseCents: net });
    }
  }

  return {
    origin: "MANUAL",
    originId: null,
    documentDate: day,
    bookingDate: day,
    text: journalText(WITHDRAWAL_TEXT),
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    lines,
  };
}
