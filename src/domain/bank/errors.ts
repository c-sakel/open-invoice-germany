/**
 * Fehler des Bankabgleichs. Meldungen enthalten nie Dateiinhalt (kein Verwendungszweck, keine IBAN).
 */
export type CamtErrorCode =
  | "TOO_LARGE"
  | "NOT_UTF8"
  | "FORBIDDEN_MARKUP"
  | "TOO_DEEP"
  | "ZIP_NOT_SUPPORTED"
  | "NOT_CAMT"
  | "UNSUPPORTED_VERSION"
  | "NO_IBAN"
  | "BAD_AMOUNT"
  | "BAD_DATE"
  | "TOO_MANY_ENTRIES"
  | "ACCOUNT_MISMATCH"
  | "TOO_MANY_DOCUMENTS"
  | "DOCUMENTS_TOO_LARGE"
  | "MALFORMED"
  | "CSV_COLUMNS_UNKNOWN"
  | "CSV_ACCOUNT_REQUIRED"
  | "CSV_ACCOUNT_UNKNOWN";

export class CamtFormatError extends Error {
  readonly status = 422;
  constructor(
    message: string,
    readonly code: CamtErrorCode,
  ) {
    super(message);
    this.name = "CamtFormatError";
  }
}

export const MAX_CAMT_BYTES = 10 * 1024 * 1024;
/** Summe aller Dokumente eines Abrufs: fuenf maximal grosse Dokumente, gleich der Summengrenze des Abrufs (50 MB). */
export const MAX_CAMT_TOTAL_BYTES = 5 * MAX_CAMT_BYTES;
export const MAX_CAMT_ENTRIES = 50_000;
export const MAX_STORED_TX = 20_000;

/** Dauerhafte Abweichung der Zuordnungsinvariante (kein paralleler Zugriff): erneutes Versuchen hilft nicht. */
export const INVARIANT_TEXT = "Die zugeordneten Betraege dieses Umsatzes sind unstimmig; der Vorgang wurde nicht gebucht. Bitte den Umsatz pruefen lassen.";

/** Der Umsatz wurde parallel veraendert oder ist bereits (anders) zugeordnet; 409. */
export class BankConflictError extends Error {
  readonly status = 409;
  constructor(message = "Der Umsatz wurde zwischenzeitlich veraendert. Bitte neu laden und erneut pruefen.") {
    super(message);
    this.name = "BankConflictError";
  }
}

/** Zuordnung nicht zulaessig (Status, Waehrung, Summe, Richtung); 422. */
export class BankAllocationError extends Error {
  readonly status = 422;
  constructor(message: string) {
    super(message);
    this.name = "BankAllocationError";
  }
}

/** Der angezeigte Vorschlag gilt nicht mehr (inzwischen zugeordnet, Beleg oder Regel geaendert); nichts gebucht, 409. */
export class BankProposalChangedError extends BankConflictError {
  constructor() {
    super("Der Vorschlag gilt so nicht mehr, gebucht wurde nichts. Bitte den neuen Stand prüfen.");
    this.name = "BankProposalChangedError";
  }
}
