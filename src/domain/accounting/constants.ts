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
  ],
  SKIPPED: ["BEFORE_START", "CREDIT_OFFSET", "FOLDED_SKONTO", "EMPTY"],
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
