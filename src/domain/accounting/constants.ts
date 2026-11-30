/** Buchhaltungskern: feste Werte (Gruende fuer Buchungsaufgaben, Grenzen, Schalter). */

export const POSTING_REASON = {
  BLOCKED: [
    "MISSING_MAPPING",
    "MAPPING_UNCONFIRMED",
    "UNKNOWN_ACCOUNT",
    "MISSING_TAX_ACCOUNT",
    "MANUAL_REQUIRED",
    "DEPENDENCY",
    "PRE_START_INVOICE",
    "FISCAL_YEAR_MISSING",
    "IST_CREDIT_AFTER_PAYMENT",
    "DIFFERENZ",
    "INTERNAL",
    "PERIOD_CLOSED",
  ],
  SKIPPED: ["BEFORE_START", "CREDIT_OFFSET", "FOLDED_SKONTO", "EMPTY", "DISMISSED"],
} as const;

export type PostingBlockedReason = (typeof POSTING_REASON.BLOCKED)[number];
export type PostingSkippedReason = (typeof POSTING_REASON.SKIPPED)[number];
export type PostingReason = PostingBlockedReason | PostingSkippedReason;

/** Obergrenze je Betrag in Cent (int4 wie Invoice.grossTotalCents; 21.474.836,47 EUR). */
export const MAX_JOURNAL_CENTS = 2_147_483_647;

/** Buchungsaufgaben je Lauf. */
export const POSTING_BATCH = 500;

/** Umgebungsvariable, die das Einschalten in Produktion freigibt. */
export const ACCOUNTING_ENABLE_ENV = "ACCOUNTING_ENABLE";

/** Je Lauf und Herkunft neu geprueft gesperrte Aufgaben (Budget gegen Dauerlauf). */
export const BLOCKED_BUDGET = { INVOICE: 50, PAYMENT: 50 } as const;

/** Wartezeiten in Minuten bis zur erneuten Pruefung einer gesperrten Aufgabe (je Versuch). */
export const RETRY_BACKOFF_MINUTES = [15, 60, 240, 1440] as const;

/** Frist in Tagen fuer die zeitnahe Erfassung (Kasse/Zahlungen). */
export const TIMELINESS_DAYS = 10;

/** Toleranz in Cent zwischen berechneter und angegebener Steuer. */
export const TAX_TOLERANCE_CENTS = 2;
