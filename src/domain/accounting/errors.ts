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
  "PERIOD_CLOSED",
  "PERIOD_NOT_CLOSED",
  "PERIOD_OPEN_TASKS",
  "PERIOD_ORDER",
  "PERIOD_NOT_ENDED",
  "SUPPLEMENT_REQUIRED",
  "NO_OPEN_PERIOD",
  "INCOMING_NOT_BOOKABLE",
  "INCOMING_BOOKED",
  "INCOMING_NOT_BOOKED",
  "HEADER_MISSING",
  "CURRENCY_UNSUPPORTED",
  "ALLOCATION_SUM_MISMATCH",
  "ALLOCATION_MISSING",
  "BOOKING_DATE_INVALID",
  "TAX_MISMATCH",
  "CATEGORY_UNUSABLE",
  "OVERPAYMENT",
  "SKONTO_NOT_ALLOWED",
  "PAYMENTS_EXIST",
  "PAYMENT_DATE_INVALID",
  "SKONTO_BEFORE_BOOKING",
  "IDEMPOTENCY_CONFLICT",
  "ORIGIN_NOT_REVERSIBLE",
  "TASK_STATE",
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
  PERIOD_CLOSED: "Die Buchungsperiode ist abgeschlossen.",
  PERIOD_NOT_CLOSED: "Die Buchungsperiode ist nicht abgeschlossen.",
  PERIOD_OPEN_TASKS: "In der Buchungsperiode gibt es noch offene Buchungsaufgaben.",
  PERIOD_ORDER: "Perioden können nur in zeitlicher Reihenfolge abgeschlossen werden.",
  PERIOD_NOT_ENDED: "Die Buchungsperiode ist noch nicht beendet.",
  SUPPLEMENT_REQUIRED: "Für eine bereits übergebene Periode ist ein Nachtrag erforderlich.",
  NO_OPEN_PERIOD: "Es gibt keine offene Buchungsperiode für dieses Datum.",
  INCOMING_NOT_BOOKABLE: "Die Eingangsrechnung kann in diesem Zustand nicht gebucht werden.",
  INCOMING_BOOKED: "Die Eingangsrechnung ist bereits gebucht.",
  INCOMING_NOT_BOOKED: "Die Eingangsrechnung ist noch nicht gebucht.",
  HEADER_MISSING: "Die Kopfdaten der Eingangsrechnung sind unvollständig.",
  CURRENCY_UNSUPPORTED: "Nur Rechnungen in Euro können gebucht werden.",
  ALLOCATION_SUM_MISMATCH: "Die Kontierung stimmt nicht mit dem Rechnungsbetrag überein.",
  ALLOCATION_MISSING: "Die Eingangsrechnung ist noch nicht kontiert.",
  BOOKING_DATE_INVALID: "Das Buchungsdatum muss zwischen Belegdatum und morgen liegen.",
  TAX_MISMATCH: "Die Steuer weicht vom Rechnungsbetrag ab.",
  CATEGORY_UNUSABLE: "Die Kategorie kann hier nicht verwendet werden.",
  OVERPAYMENT: "Die Zahlung übersteigt den offenen Betrag.",
  SKONTO_NOT_ALLOWED: "Skonto ist für diese Zahlung nicht zulässig.",
  PAYMENTS_EXIST: "Es gibt bereits Zahlungen zu dieser Eingangsrechnung.",
  PAYMENT_DATE_INVALID: "Der Zahltag darf höchstens morgen sein.",
  SKONTO_BEFORE_BOOKING: "Skonto ist erst ab dem Buchungsdatum der Eingangsrechnung möglich.",
  IDEMPOTENCY_CONFLICT: "Die Idempotenz-Id wurde bereits mit anderen Daten verwendet.",
  ORIGIN_NOT_REVERSIBLE: "Eine Buchung dieser Herkunft kann nicht direkt gegengebucht werden.",
  TASK_STATE: "Die Buchungsaufgabe hat nicht den erforderlichen Zustand.",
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
