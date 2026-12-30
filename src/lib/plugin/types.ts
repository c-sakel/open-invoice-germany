/**
 * Schnittstelle der Belegquellen (Plugins). Ein Plugin ist ein fest eingebautes Modul: Es wird in `registry.ts`
 * eingetragen und mit der Anwendung ausgeliefert. Fremder Code wird zur Laufzeit nie nachgeladen.
 *
 * Ein Plugin kennt weder Datenbank noch Netz: Es erhaelt Konfiguration, Token und Transport und liefert Dateien.
 * Speichern, Dubletten, Sperren und Protokoll erledigt `src/domain/plugin/` fuer alle Plugins gleich.
 */

export type PluginErrorCode =
  | "NOT_CONFIGURED"
  | "NOT_CONNECTED"
  | "BASE_URL_MISSING"
  | "STATE_INVALID"
  | "AUTH_EXPIRED"
  | "AUTH_REJECTED"
  | "SCOPE_MISSING"
  | "NOT_REGISTERED"
  | "WRONG_REGION"
  | "RATE_LIMITED"
  | "PROVIDER_ERROR"
  | "UNEXPECTED_RESPONSE"
  | "NOT_A_PDF"
  | "TOO_LARGE"
  | "NETWORK_FAILED"
  | "NETWORK_BLOCKED"
  | "SECRET_UNREADABLE"
  | "CONFLICT"
  | "DISABLED"
  | "BUSY"
  | "FILE_REJECTED"
  | "FETCH_SINCE_INVALID"
  | "MAIL_NOT_CONFIGURED"
  | "MAIL_NOT_SENT"
  | "MAIL_UNCLEAR"
  | "FORMAT_NOT_ACCEPTED"
  | "FILE_UNREADABLE"
  | "KEY_MISSING"
  | "TOKEN_REJECTED"
  | "ACCOUNT_UNCLEAR"
  | "NO_DOCUMENT"
  | "DOCUMENT_UNAVAILABLE";

/** Fehler mit festem Code; Antworttexte des Anbieters werden nie uebernommen. */
export class PluginError extends Error {
  constructor(readonly code: PluginErrorCode) {
    super(code);
    this.name = "PluginError";
  }
}

export interface PluginRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
}
export interface PluginResponse {
  status: number;
  bytes: Uint8Array;
}
export type PluginTransport = (req: PluginRequest) => Promise<PluginResponse>;

export interface PluginField {
  key: string;
  label: string;
  type: "text" | "secret" | "select";
  required: boolean;
  maxLength: number;
  /** Nur diese Zeichenfolge ist erlaubt (gesamter Wert). */
  pattern?: RegExp;
  options?: readonly { value: string; label: string }[];
  defaultValue?: string;
  help?: string;
}

/** Werte aller Felder einschliesslich der entschluesselten Geheimnisse. */
export type PluginConfig = Readonly<Record<string, string>>;

export interface PluginTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

export interface SourceDocument {
  /** Stabile Kennung beim Anbieter; verhindert doppelten Abruf. */
  externalId: string;
  label: string | null;
  documentDate: Date | null;
  fileName: string;
  kind: "INVOICE" | "CREDIT_NOTE";
}

export interface PluginContext {
  config: PluginConfig;
  transport: PluginTransport;
  now: Date;
}
export interface PluginSession extends PluginContext {
  accessToken: string;
}

/** Angaben, die jedes Plugin fuer Einstellungen und Oberflaeche liefert. */
interface PluginBase {
  id: string;
  name: string;
  summary: string;
  docsUrl: string;
  fields: readonly PluginField[];
  /** Schritte der Einrichtung; `{redirectUri}` und `{origin}` werden ersetzt. */
  setupSteps: readonly string[];
  /** Aendert sich eines dieser Felder, gelten Anmeldung und Registrierung nicht mehr. */
  credentialKeys: readonly string[];
  /** Beschriftung und Erklaerung des Startdatums. */
  sinceLabel: string;
  sinceHelp: string;
}

/** Holt Belege bei einem Anbieter ab. */
interface ReceiptSourceBase extends PluginBase {
  kind: "SOURCE";
  /** Einzige Rechnernamen, die der Transport fuer dieses Plugin erlaubt. */
  allowedHosts: ReadonlySet<string>;
  /** Mindestabstand zwischen zwei automatischen Abrufen. */
  pollHours: number;
  /** Anbieter im Ausland (§ 13b UStG moeglich): ohne Steuer auf dem Beleg wird keine Vorsteuer vorgeschlagen. */
  foreignSupplier?: true;
  /** Einmalige Registrierung der Anwendung beim Anbieter, falls noetig. */
  register?: { label: string; run(ctx: PluginContext, domain: string): Promise<void> };
  list(session: PluginSession, since: Date, page: number): Promise<{ documents: SourceDocument[]; hasMore: boolean }>;
  download(session: PluginSession, doc: Pick<SourceDocument, "externalId">): Promise<Uint8Array>;
}

/** Zugang ueber eine Anmeldung beim Anbieter (OAuth). */
export interface ReceiptOAuthSourcePlugin extends ReceiptSourceBase {
  oauth: {
    authorizeUrl(config: PluginConfig, redirectUri: string, state: string): string;
    exchangeCode(ctx: PluginContext, code: string, redirectUri: string): Promise<PluginTokens>;
    refresh(ctx: PluginContext, refreshToken: string): Promise<PluginTokens>;
  };
}

/** Zugang ueber ein festes API-Token aus den Einstellungen; verbunden gilt es nach einem erfolgreichen Test. */
export interface ReceiptTokenSourcePlugin extends ReceiptSourceBase {
  oauth?: undefined;
  apiToken: {
    /** Geheimes Feld mit dem Token. */
    field: string;
    /** Ergaenzt vor jedem Lauf fehlende Angaben, z. B. die Konto-ID. */
    prepare(ctx: PluginContext): Promise<PluginConfig>;
  };
}
export type ReceiptSourcePlugin = ReceiptOAuthSourcePlugin | ReceiptTokenSourcePlugin;

export interface ForwardFile {
  bytes: Uint8Array;
  mime: string;
}

/** Gibt vorhandene Belege per E-Mail weiter; der Versand laeuft ueber die Mail-Einstellungen der Firma. */
export interface ReceiptTargetPlugin extends PluginBase {
  kind: "TARGET";
  /** Empfaengeradresse aus der Konfiguration; sie wird nie angezeigt oder protokolliert. */
  recipient(config: PluginConfig): string;
  /** Belegstatus, ab dem weitergegeben wird. */
  statuses(config: PluginConfig): readonly string[];
  /** Nur Belege dieses Eingangskanals (null = alle). */
  channel(config: PluginConfig): string | null;
  /** Datei im Format des Empfaengers; `null`, wenn er dieses Format nicht annimmt. */
  convert(file: ForwardFile): Uint8Array | null;
}

/** Nimmt Belege an, die eine mitgelieferte Browser-Erweiterung auf Klick des Nutzers schickt; ruft selbst nie etwas ab. */
export interface ReceiptPushPlugin extends PluginBase {
  kind: "PUSH";
  /** Hinweis, den der Nutzer vor der Einrichtung lesen soll. */
  notice: string;
  /** Quelltext der Erweiterung unter `public/erweiterung/<dir>/`. */
  extension: { dir: string; files: readonly string[]; downloadName: string };
  /** Erlaubte Form der Belegkennung. */
  externalId: RegExp;
}

export type Plugin = ReceiptSourcePlugin | ReceiptTargetPlugin | ReceiptPushPlugin;
