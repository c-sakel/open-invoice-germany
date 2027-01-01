/**
 * Naht fuer den Umsatzabruf. Zwei Arten von Quellen:
 * - FinTS: ein Dialog mit der Bank (PIN, Freigabe) liefert CAMT-Dokumente (`importBankDocuments`).
 * - Dienste mit eigenen Zugangsdaten (`OnlineFeed`: Kontoinformationsdienst, PayPal): kein Dialog, keine PIN; sie liefern
 *   gelesene Umsaetze in derselben Gestalt wie eine CSV-Datei (`importFeedStatement`).
 */
import type { FintsAccountInfo, FintsSession, FintsStep } from "@/lib/fints/client";
import type { ParsedTransaction } from "@/domain/bank/camt-parse";

export type OnlineFeedKind = "ONLINE" | "PAYPAL";
export type BankFeedKind = "FINTS" | OnlineFeedKind;

/** Schritt eines Abrufs: fertig (mit Wert) oder Freigabe (SCA) noetig, unveraendert aus dem Dialog durchgereicht. */
export type FeedStep<T> = FintsStep<T>;

export type FeedAccount = FintsAccountInfo;

export interface FeedDocuments {
  documents: Uint8Array[];
  bytes: number;
  /** Tatsaechlich abgerufener Beginn (Tag YYYY-MM-DD). */
  from?: string;
}

export interface BankFeedProvider {
  readonly kind: "FINTS";
  listAccounts(session: FintsSession): Promise<FeedStep<FeedAccount[]>>;
  /** Tage YYYY-MM-DD. */
  fetch(session: FintsSession, iban: string, from: string, to: string): Promise<FeedStep<FeedDocuments>>;
}

/** Konto bei einem Dienst. */
export interface RemoteAccount {
  externalId: string;
  /** Normalisiert; PayPal hat eine feste Kennung in IBAN-Form. */
  iban: string;
  bankName: string;
  name: string | null;
  currency: string;
  /** Bis dahin gilt die Freigabe bei der Bank; null = laeuft nicht ab oder unbekannt. */
  consentUntil: Date | null;
  /** Die Freigabe ist abgelaufen oder widerrufen: bis zur Erneuerung kommen keine neuen Umsaetze. */
  needsRenewal: boolean;
  balanceCents: number | null;
  balanceAt: Date | null;
}

export interface RemoteStatement {
  transactions: ParsedTransaction[];
  /** Zahl der gelieferten Umsaetze vor dem Aussortieren. */
  entryCount: number;
  skippedReasons: Record<string, number>;
  /** Gelieferte Angaben im Klartext als Nachweis fuer das Belegarchiv. */
  raw: unknown;
}

export interface OnlineFeed {
  readonly kind: OnlineFeedKind;
  /** Zugangsdaten pruefen und die Konten lesen. `secret` = entschluesselte Zugangsdaten (JSON des Anbieters). */
  listAccounts(secret: string): Promise<RemoteAccount[]>;
  /** Den Dienst bitten, frische Umsaetze bei den Banken zu holen (sofern er das nicht ohnehin tut). */
  refresh(secret: string, externalIds: readonly string[]): Promise<void>;
  /** Gebuchte Umsaetze eines Kontos, Tage YYYY-MM-DD einschliesslich. */
  fetch(secret: string, externalId: string, from: string, to: string, options: { includeDebits: boolean }): Promise<RemoteStatement>;
}

export type FeedErrorCode =
  | "CREDENTIALS_REJECTED"
  | "SEARCH_NOT_ENABLED"
  | "CONSENT_EXPIRED"
  | "KEY_FILE_INVALID"
  | "RATE_LIMITED_REMOTE"
  | "SERVICE_UNREACHABLE"
  | "SERVICE_ANSWER"
  | "TOO_LARGE"
  | "NETWORK_BLOCKED"
  | "NO_ACCOUNT";

/** Fehler eines Dienstes: nur ein fester Code, nie Text oder Daten der Gegenseite. */
export class FeedError extends Error {
  constructor(readonly code: FeedErrorCode) {
    super(code);
    this.name = "FeedError";
  }
}
