/**
 * Buchungsregeln für Bankumsätze (rein, ohne Datenbank): aus einer Zuordnung entsteht ein Journal-Entwurf mit Herkunft
 * `BANK`; die Herkunfts-Id ist die Zuordnung (je Zuordnung genau eine Buchung). Geld in Integer-Cent.
 *
 * Kategoriebuchung (`planBankCategoryEntry`): Fluss DBIT = Ausgabe (OUT), CRDT = Einnahme (IN), dann derselbe Kern wie die
 * Handbuchung (`planCategoryLines`): Vorsteuer/Umsatzsteuer mit Kennzahl je Satz, Einnahme sofort fällig (Geldeingang,
 * auch bei Ist-Versteuerung), Privat/Steuerzahlung/Umbuchung ohne Steuerschlüssel.
 * - Richtung (D8): EXPENSE und ASSET (Anlagenkauf, Plan 24d D8) nur DBIT, INCOME nur CRDT, TAX und TRANSFER beide, Privat
 *   je Konto (Entnahme DBIT, Einlage CRDT); sonst `BANK_DIRECTION_MISMATCH`. Archivierte oder kontolose Kategorien ->
 *   `CATEGORY_UNUSABLE`. Anlagenkauf bucht wie eine Ausgabe: D Anlagekonto netto, D Vorsteuer, C Bank brutto; die Soll-Zeile
 *   auf dem Anlagekonto ist danach Kandidat für ein Anlagegut (Hinweis „Anlagegut anlegen“ im Ergebnis der Zuordnung).
 * - Umbuchung (TRANSFER, Kategorie UMBUCHUNG): je Umsatz genau eine Geldbuchung gegen das Geldtransitkonto (D5):
 *   DBIT D Transit / C Bank, CRDT D Bank / C Transit. Das Gegenkonto bucht seinen Umsatz selbst; der Transit gleicht sich aus.
 *
 * Bank <-> Kasse (`planBankCashEntry`): DBIT (Abhebung) D Kasse / C Bank, CRDT (Einzahlung) D Bank / C Kasse, ohne Steuer.
 */
import { AccountingError } from "@/domain/accounting/errors";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { berlinMidnight } from "@/lib/berlin-time";
import { journalText, type Taxation } from "./journal-common";
import { assertCategoryUsableForFlow, moneyAccount, planCategoryLines, type ManualAccount, type ManualCategory } from "./manual";

export type BankDirection = "DBIT" | "CRDT";

/** DBIT = Geld geht raus (Ausgabe), CRDT = Geld kommt rein (Einnahme). */
export function flowOfDirection(direction: BankDirection): "IN" | "OUT" {
  return direction === "DBIT" ? "OUT" : "IN";
}

/** ISO-Tag (YYYY-MM-DD) -> Berliner Mitternacht. */
export function planDay(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new AccountingError("VALIDATION");
  const probe = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (probe.toISOString().slice(0, 10) !== iso) throw new AccountingError("VALIDATION"); // 2459-13-01, 2459-02-30
  return berlinMidnight(Number(m[1]), Number(m[2]), Number(m[3]));
}

export interface BankCategoryEntryInput {
  direction: BankDirection;
  /** Bruttobetrag des Umsatzes (oder des Anteils) in Cent, > 0. */
  amountCents: number;
  /** Buchungstag (ISO, Berliner Kalendertag). */
  day: string;
  category: ManualCategory | undefined;
  taxCode?: string;
  /** Geldkonto des Bankkontos (Kontonummer). */
  moneyAccount: number;
  accounts: readonly ManualAccount[];
  /** Kleinunternehmer (§ 19 UStG): nie Vorsteuerabzug. */
  smallBusiness?: boolean;
  /** Mitgeführt für Aufrufer und Prüfung; ohne Einfluss auf die Zeilen (Einnahme ist sofort fällig). */
  taxation: Taxation;
  assignmentId: string;
  text: string;
}

function checkAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new AccountingError("AMOUNT_INVALID");
}

function requireId(id: string): string {
  const v = typeof id === "string" ? id.trim() : "";
  if (v.length === 0) throw new AccountingError("ORIGIN_MISSING");
  return v;
}

/** Kann die Kategorie für diese Richtung gebucht werden? (Regeln, Vorabprüfung ohne Zeilen.) */
export function bankCategoryUsable(category: ManualCategory | undefined, accounts: readonly ManualAccount[], direction: BankDirection, taxCode?: string | null, smallBusiness = false): boolean {
  try {
    assertCategoryUsableForFlow(category, accounts, flowOfDirection(direction), taxCode, smallBusiness);
    return true;
  } catch (e) {
    if (e instanceof AccountingError) return false;
    throw e;
  }
}

/** Journal-Entwurf einer Bankzuordnung auf eine Kategorie. Fehler als AccountingError mit festem Text. */
export function planBankCategoryEntry(input: BankCategoryEntryInput): JournalEntryDraft {
  checkAmount(input.amountCents);
  const day = planDay(input.day);
  const flow = flowOfDirection(input.direction);
  const lines = planCategoryLines(
    { category: input.category, flow, grossCents: input.amountCents, moneyAccountNumber: input.moneyAccount, taxCode: input.taxCode },
    input.accounts,
    { flowMismatchCode: "BANK_DIRECTION_MISMATCH", bankRules: true, smallBusiness: input.smallBusiness === true },
  );
  return { origin: "BANK", originId: requireId(input.assignmentId), documentDate: day, bookingDate: day, text: journalText(input.text), lines };
}

export interface BankCashEntryInput {
  direction: BankDirection;
  amountCents: number;
  day: string;
  bankMoney: number;
  cashMoney: number;
  assignmentId: string;
  /** Kontenplan zur Prüfung beider Geldkonten (bekannt, nicht archiviert, Geldkonto; Bank nicht Kasse, Kasse nicht Bank, nicht Transit). */
  accounts: readonly ManualAccount[];
  text?: string;
}

/** Bargeldabhebung (DBIT) bzw. -einzahlung (CRDT) am Bankkonto; Gegenbuchung in der Kasse über den Kassenbucheintrag. */
export function planBankCashEntry(input: BankCashEntryInput): JournalEntryDraft {
  checkAmount(input.amountCents);
  const day = planDay(input.day);
  if (input.bankMoney === input.cashMoney) throw new AccountingError("VALIDATION");
  moneyAccount(input.accounts, input.bankMoney);
  moneyAccount(input.accounts, input.cashMoney);
  const keyOf = (n: number): string | null => input.accounts.find((a) => a.number === n)?.systemKey ?? null;
  if (keyOf(input.bankMoney) === "CASH" || keyOf(input.bankMoney) === "TRANSIT" || keyOf(input.cashMoney) === "BANK" || keyOf(input.cashMoney) === "TRANSIT") {
    throw new AccountingError("VALIDATION");
  }
  const withdrawal = input.direction === "DBIT";
  const text = input.text !== undefined && input.text.trim() !== "" ? input.text : withdrawal ? "Bargeldabhebung" : "Bargeldeinzahlung";
  return {
    origin: "BANK",
    originId: requireId(input.assignmentId),
    documentDate: day,
    bookingDate: day,
    text: journalText(text),
    lines: [
      { accountNumber: withdrawal ? input.cashMoney : input.bankMoney, side: "D", amountCents: input.amountCents },
      { accountNumber: withdrawal ? input.bankMoney : input.cashMoney, side: "C", amountCents: input.amountCents },
    ],
  };
}
