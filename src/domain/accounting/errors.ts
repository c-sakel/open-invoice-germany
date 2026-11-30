/** Buchhaltungskern: Fehler mit festen Texten (nie Eingabeinhalt, nie Kundendaten). */

export const ACCOUNTING_ERROR_CODES = [
  "NOT_SET_UP",
  "NOT_ENABLED",
  "ENABLE_LOCKED",
  "CHART_LOCKED",
  "START_LOCKED",
  "CHART_MISMATCH",
  "MAPPING_UNCONFIRMED",
  "FISCAL_YEAR_MISSING",
  "TAXATION_LOCKED",
  "UNBALANCED",
  "TOO_FEW_LINES",
  "AMOUNT_INVALID",
  "ACCOUNT_UNKNOWN",
  "ACCOUNT_ARCHIVED",
  "BEFORE_START",
  "ORIGIN_MISSING",
  "DUPLICATE_ORIGIN",
  "REVERSAL_OF_REVERSAL",
  "ALREADY_REVERSED",
  "BACKFILL_PRECONDITION",
  "OPENING_DIFFERS",
  "VALIDATION",
] as const;

export type AccountingErrorCode = (typeof ACCOUNTING_ERROR_CODES)[number];

export const ACCOUNTING_ERROR_MESSAGES: Readonly<Record<AccountingErrorCode, string>> = {
  NOT_SET_UP: "Die Buchhaltung ist noch nicht eingerichtet.",
  NOT_ENABLED: "Die Buchhaltung ist nicht eingeschaltet.",
  ENABLE_LOCKED: "Einschalten ist erst mit dem Journal-Export möglich",
  CHART_LOCKED: "Der Kontenrahmen ist nach der ersten Buchung gesperrt.",
  START_LOCKED: "Der Buchführungsbeginn ist nach der ersten Buchung gesperrt.",
  CHART_MISMATCH: "Der Kontenrahmen stimmt nicht mit den DATEV-Einstellungen überein.",
  MAPPING_UNCONFIRMED: "Die Kontenzuordnung ist nicht bestätigt.",
  FISCAL_YEAR_MISSING: "Für dieses Jahr ist kein Geschäftsjahr angelegt.",
  TAXATION_LOCKED: "Die Versteuerungsart ist nach der ersten Buchung im Jahr gesperrt.",
  UNBALANCED: "Soll und Haben sind nicht ausgeglichen.",
  TOO_FEW_LINES: "Eine Buchung braucht mindestens zwei Zeilen.",
  AMOUNT_INVALID: "Der Betrag ist ungültig.",
  ACCOUNT_UNKNOWN: "Das Konto ist unbekannt.",
  ACCOUNT_ARCHIVED: "Das Konto ist archiviert.",
  BEFORE_START: "Das Datum liegt vor dem Buchführungsbeginn.",
  ORIGIN_MISSING: "Die Herkunft der Buchung fehlt.",
  DUPLICATE_ORIGIN: "Für diese Herkunft existiert bereits eine Buchung.",
  REVERSAL_OF_REVERSAL: "Eine Gegenbuchung kann nicht erneut gegengebucht werden.",
  ALREADY_REVERSED: "Die Buchung ist bereits gegengebucht.",
  BACKFILL_PRECONDITION: "Die Voraussetzungen für die Nachbuchung sind nicht erfüllt.",
  OPENING_DIFFERS: "Die Eröffnungsbuchung existiert bereits mit anderen Werten; Korrektur nur per Gegenbuchung.",
  VALIDATION: "Die Eingabe ist ungültig.",
};

export class AccountingError extends Error {
  /**
   * `details`: feste Kennungen ohne Kundendaten (z. B. die fehlenden Voraussetzungen der Nachbuchung:
   * `NOT_SET_UP`, `NOT_ENABLED`, `FISCAL_YEAR_MISSING:2027`).
   */
  constructor(
    public readonly code: AccountingErrorCode,
    public readonly details: readonly string[] = [],
  ) {
    super(ACCOUNTING_ERROR_MESSAGES[code]);
    this.name = "AccountingError";
  }
}

/** Das Journal ist append-only; Schreiben nur ueber den Journal-Dienst (`dbInternal`). */
export class JournalImmutableError extends Error {
  constructor(detail = "Schreiben") {
    super(`GoBD: Das Journal ist unveränderlich (${detail}); Korrektur nur per Gegenbuchung.`);
    this.name = "JournalImmutableError";
  }
}
