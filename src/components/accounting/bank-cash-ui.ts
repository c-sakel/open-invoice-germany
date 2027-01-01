/**
 * Reine Hilfen der Oberflaeche fuer Kassenbuch, Geldkonten und Bankregeln (Texte, Auswahl, Eingabepruefung).
 * Keine Server-Abhaengigkeit. Feste Texte, nie Eingabeinhalt.
 */
import { ACCOUNTING_ERROR_CODES, ACCOUNTING_ERROR_MESSAGES, type AccountingErrorCode } from "@/domain/accounting/errors";
import { AUTO_BOOK_HARD_MAX_CENTS } from "@/domain/accounting/constants";
import { CASH_DETAIL } from "@/domain/accounting/cash/texts";
import { accountingErrorMessage, dayLabel } from "./accounting-ui";

export const NOT_FOUND_TEXT = "Der Eintrag wurde nicht gefunden.";

const CASH_NOT_EMPTY_TEXT =
  "Das Kassenbuch kann erst archiviert werden, wenn der Bestand 0,00 EUR beträgt. Bitte zuerst einen Kassensturz mit Differenz oder eine Einzahlung bei der Bank buchen.";
const CASH_ACCOUNT_MISMATCH_TEXT =
  "Das Kassenkonto weicht von den DATEV-Einstellungen ab oder fehlt dort. Bitte unter Einstellungen → DATEV das Kassenkonto prüfen oder ein passendes Konto angeben.";

/** Fehlertext fuer Kasse, Geldkonten und Bankregeln: spezifische Texte vor dem allgemeinen Buchhaltungstext. */
export function bankCashErrorMessage(code: AccountingErrorCode, details: readonly string[] = []): string {
  if (code === "CASH_NOT_EMPTY") return CASH_NOT_EMPTY_TEXT;
  if (code === "CASH_ACCOUNT_MISMATCH") return CASH_ACCOUNT_MISMATCH_TEXT;
  if (code === "CASH_NEGATIVE") {
    const day = details.map((d) => (d.startsWith(CASH_DETAIL.DAY_PREFIX) ? d.slice(CASH_DETAIL.DAY_PREFIX.length) : null)).find((d) => d !== null && /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (day) return `So viel Geld war am ${dayLabel(day)} laut Kassenbuch nicht in der Kasse. Prüf den Betrag und ob vorher eine Einnahme fehlt.`;
  }
  if (code === "VALIDATION") {
    if (details.includes(CASH_DETAIL.PARTS_SUM)) return "Die Teile ergeben zusammen nicht den ganzen Betrag.";
    if (details.includes(CASH_DETAIL.NAME_IN_USE)) return "Der Name ist schon vergeben.";
    if (details.includes(CASH_DETAIL.ACCOUNT_IN_USE)) return "Das Konto gehört schon zu einem Kassenbuch.";
    if (details.includes(CASH_DETAIL.ACCOUNT_NOT_CASH_CAPABLE)) return "Dieses Konto kann kein Kassenkonto sein.";
  }
  return accountingErrorMessage(code, details);
}

/** Feste Texte zu den Gruenden, aus denen die Autobuchung einen Treffer nicht gebucht hat (Ablehnungen und Fehlercodes). */
const SKIP_TEXT: Readonly<Record<string, string>> = {
  NO_AUTO_RULE: "Keine Regel mit automatischer Buchung trifft zu.",
  MULTIPLE_AUTO_RULES: "Mehrere Regeln mit automatischer Buchung treffen zu; es wird nichts geraten.",
  RECEIPT_REQUIRED: "Die Kategorie verlangt einen Beleg.",
  OVER_LIMIT: "Der Betrag liegt über der Obergrenze der Regel.",
  BEFORE_ACTIVATION: "Der Umsatz liegt vor dem Einschalten der automatischen Buchung.",
  SUGGESTION_EXISTS: "Zum Umsatz gibt es einen Rechnungs- oder Belegvorschlag; bitte von Hand zuordnen.",
  CATEGORY_UNUSABLE: "Die Kategorie ist für diesen Umsatz nicht nutzbar.",
  PERIOD_CLOSED: "Die Buchungsperiode ist abgeschlossen.",
  CURRENCY: "Nur Umsätze in Euro werden automatisch gebucht.",
};

export const SKIP_FALLBACK_TEXT = "Nicht automatisch gebucht.";

export function isAccountingErrorCode(code: string): code is AccountingErrorCode {
  return (ACCOUNTING_ERROR_CODES as readonly string[]).includes(code);
}

/** Klartext zu `reasonCode` eines Regeltreffers; unbekannte Codes erscheinen nie roh. */
export function ruleHitReasonText(code: string | null): string | null {
  if (code === null) return null;
  const own = SKIP_TEXT[code];
  if (own !== undefined) return own;
  if (isAccountingErrorCode(code)) return ACCOUNTING_ERROR_MESSAGES[code];
  return SKIP_FALLBACK_TEXT;
}

export const RULE_OUTCOME_LABEL: Readonly<Record<string, string>> = {
  SUGGESTED: "Vorgeschlagen",
  AUTO_BOOKED: "Automatisch gebucht",
  AUTO_SKIPPED: "Nicht automatisch gebucht",
};

export const AUTO_BOOK_MAX_LABEL = `${(AUTO_BOOK_HARD_MAX_CENTS / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} EUR`;

export const AUTO_BOOK_HINT =
  "Umsätze, auf die die Regel zutrifft, werden ohne Rückfrage gebucht, aber nur Beträge bis zur Obergrenze, nur Kategorien ohne Belegpflicht und nur Umsätze ab dem Einschalten. Es gibt keinen Beleg zu diesen Buchungen; jede automatische Buchung lässt sich unter „Bankabgleich“ zurücknehmen.";

export interface CategoryOption {
  key: string;
  name: string;
  direction: string;
  defaultTaxCode: string | null;
}

export type CashFlow = "IN" | "OUT";

/** Richtungen der Kasse je Kategorie: Einnahmen nur herein, Ausgaben und Anlagenkaeufe nur hinaus; Umbuchungen laufen nicht ueber die Kasse. */
export function cashFlowsFor(c: Pick<CategoryOption, "key" | "direction">): CashFlow[] {
  if (c.direction === "INCOME") return ["IN"];
  if (c.direction === "EXPENSE" || c.direction === "ASSET") return ["OUT"];
  if (c.key === "PRIVATEINLAGE") return ["IN"];
  if (c.key === "PRIVATENTNAHME" || c.key === "PRIVATSTEUERN") return ["OUT"];
  if (c.direction === "PRIVATE" || c.direction === "TAX") return ["IN", "OUT"];
  return [];
}

export function categoriesForFlow(categories: readonly CategoryOption[], flow: CashFlow): CategoryOption[] {
  return categories.filter((c) => cashFlowsFor(c).includes(flow));
}

/** Kategorien ohne Steuerschluessel (Privat, Steuer, Umbuchung). */
export function directionHasNoTax(direction: string): boolean {
  return direction === "PRIVATE" || direction === "TRANSFER" || direction === "TAX";
}

