export type BankFetchErrorCode =
  | "PRODUCT_ID_MISSING"
  | "PIN_REQUIRED"
  | "PIN_PREVIOUSLY_REJECTED"
  | "ACCESS_LOCKED"
  | "SECRET_UNREADABLE"
  | "TEST_REQUIRED"
  | "PIN_NOT_STORED"
  | "NO_ACCOUNT_SELECTED"
  | "LIMIT_CONNECTIONS"
  | "LIMIT_ACCOUNTS"
  | "ACCOUNT_NOT_SUPPORTED"
  | "BUSY"
  | "SCA_TIMEOUT"
  | "TAN_FORMAT"
  | "NOT_SET_UP"
  | "RATE_LIMITED"
  | "NOT_ELIGIBLE";

const MESSAGES: Record<BankFetchErrorCode, string> = {
  PRODUCT_ID_MISSING: "Die Produkt-ID für den Kontoabruf ist noch nicht hinterlegt.",
  PIN_REQUIRED: "Bitte die PIN eingeben.",
  PIN_PREVIOUSLY_REJECTED: "Diese PIN wurde von der Bank abgelehnt. Bitte zuerst die Zugangsdaten bei der Bank prüfen und die Wiederholung ausdrücklich bestätigen.",
  ACCESS_LOCKED: "Die Bank hat den Zugang gesperrt. Bitte den Zugang zuerst bei der Bank entsperren und das ausdrücklich bestätigen.",
  SECRET_UNREADABLE: "Die gespeicherte PIN ist nicht lesbar. Bitte neu eingeben.",
  TEST_REQUIRED: "Der automatische Abruf kann erst nach einem erfolgreichen manuellen Abruf mit den aktuellen Zugangsdaten eingeschaltet werden.",
  PIN_NOT_STORED: "Für den automatischen Abruf muss die PIN gespeichert sein.",
  NO_ACCOUNT_SELECTED: "Für den automatischen Abruf muss mindestens ein Konto mit Umsatzabruf ausgewählt sein.",
  LIMIT_CONNECTIONS: "Es sind höchstens drei Bankzugänge je Firma möglich.",
  LIMIT_ACCOUNTS: "Es können höchstens zehn Konten je Firma ausgewählt werden.",
  ACCOUNT_NOT_SUPPORTED: "Für dieses Konto bietet die Bank keinen Umsatzabruf im CAMT-Format an.",
  BUSY: "Für diesen Bankzugang läuft gerade ein Vorgang.",
  SCA_TIMEOUT: "Die Freigabe wurde nicht rechtzeitig erteilt.",
  TAN_FORMAT: "Die TAN hat ein ungültiges Format.",
  NOT_SET_UP: "Der Bankzugang muss zuerst eingerichtet werden (Anmeldung und Kontenabruf).",
  RATE_LIMITED: "Der Abruf wurde gerade erst gestartet. Bitte eine Minute warten.",
  NOT_ELIGIBLE: "Für diesen Bankzugang ist kein automatischer Abruf möglich.",
};

/** Fachlicher Fehler des Kontoabrufs mit festem Code und festem Text (nie Banktexte, nie Zugangsdaten); 409. */
export class BankFetchError extends Error {
  readonly status = 409;
  constructor(readonly code: BankFetchErrorCode) {
    super(MESSAGES[code]);
    this.name = "BankFetchError";
  }
}
