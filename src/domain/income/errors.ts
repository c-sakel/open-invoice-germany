/** Fehler der Einnahmen mit festen Texten (nie Eingabeinhalt). `path` nennt das Feld der Maske. */
export const INCOME_ERRORS = {
  DUPLICATE_FILE: "Diese Datei wurde schon als Einnahme hochgeladen.",
  DUPLICATE_OWN_INVOICE: "Diese Rechnung gibt es schon als eigene Rechnung in diesem Programm. Sie würde doppelt als Umsatz zählen.",
  DUPLICATE_UNCONFIRMED: "Diese Einnahme könnte schon erfasst sein. Bitte prüfen und bestätigen.",
  STATUS_LOCKED: "Die Einnahme ist schon gebucht. Hebe zuerst die Buchung auf, dann kannst du sie ändern.",
  STATUS_CONFLICT: "Die Einnahme wurde inzwischen geändert. Bitte neu laden.",
  NOT_CONFIRMED: "Die Einnahme ist noch nicht gebucht. Prüfe sie zuerst.",
  FIELD_MISSING: "Es fehlen noch Angaben.",
  AMOUNT_ZERO: "Der Betrag muss größer als 0 sein.",
  TAX_MISMATCH: "Netto, Steuersatz und Steuer passen nicht zusammen.",
  TAX_NOT_ALLOWED: "Bei diesem Steuerfall gibt es keine Umsatzsteuer.",
  SCHEME_NOT_ALLOWED: "Dieser Steuerfall passt nicht zur Art der Einnahme.",
  VAT_ID_MISSING: "Für diesen Steuerfall ist eine gültige USt-IdNr. des Kunden aus einem anderen EU-Land nötig.",
  OSS_COUNTRY: "Der One-Stop-Shop gilt nur für Privatkunden in einem anderen EU-Land und nur mit Umsatzsteuer.",
  CUSTOMER_NOT_FOUND: "Kunde nicht gefunden.",
  DATE_INVALID: "Das Datum darf höchstens morgen sein.",
  DELIVERY_INVALID: "Das Ende der Leistung liegt vor dem Beginn.",
  DUE_BEFORE_ISSUE: "Die Fälligkeit liegt vor dem Rechnungsdatum.",
  CORRECTION_TARGET: "Wähle die gebuchte Rechnung, die korrigiert wird.",
  CORRECTION_TOO_HIGH: "Die Korrektur ist höher als der offene Betrag. Ist die Rechnung schon bezahlt, buche die Korrektur von Hand in der Buchhaltung.",
  CORRECTION_HAS_NO_PAYMENTS: "Zu einer Korrektur gibt es keine eigene Zahlung. Sie mindert den offenen Betrag der Rechnung.",
  PAYMENTS_EXIST: "Zu dieser Einnahme gibt es Zahlungen. Nimm sie zuerst zurück.",
  CORRECTIONS_EXIST: "Zu dieser Rechnung gibt es eine Korrektur. Hebe zuerst deren Buchung auf.",
  OVERPAYMENT: "Die Zahlung ist höher als der offene Betrag.",
  SKONTO_NOT_ALLOWED: "Skonto gibt es nur bei Verkäufen, nicht bei sonstigen Einnahmen ohne Umsatzsteuer.",
  PAYMENT_DATE_INVALID: "Der Zahltag darf höchstens morgen sein.",
  PAYMENT_REVERSED: "Diese Zahlung ist schon zurückgenommen.",
  PAYMENT_VIA_BANK: "Diese Zahlung kommt aus dem Bankabgleich. Nimm dort die Zuordnung zurück.",
  IDEMPOTENCY_CONFLICT: "Dieser Vorgang wurde schon mit anderen Angaben gespeichert.",
  NO_FILE: "Zu dieser Einnahme gibt es keine Datei.",
} as const;
export type IncomeErrorCode = keyof typeof INCOME_ERRORS;

export class IncomeError extends Error {
  constructor(
    public readonly code: IncomeErrorCode,
    public readonly path: string | undefined = undefined,
    /** Id der vorhandenen Einnahme (DUPLICATE_FILE). */
    public readonly existingId: string | undefined = undefined,
  ) {
    super(INCOME_ERRORS[code]);
    this.name = "IncomeError";
  }
}
