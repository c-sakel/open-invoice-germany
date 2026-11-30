/**
 * Naht fuer den Umsatzabruf: Jede Quelle liefert CAMT-Dokumente, die ausschliesslich ueber importBankDocuments
 * in den Bankabgleich gelangen. Heute gibt es genau eine Implementierung (FinTS).
 */
import type { FintsAccountInfo, FintsSession, FintsStep } from "@/lib/fints/client";

export type BankFeedKind = "FINTS";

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
  readonly kind: BankFeedKind;
  listAccounts(session: FintsSession): Promise<FeedStep<FeedAccount[]>>;
  /** Tage YYYY-MM-DD. */
  fetch(session: FintsSession, iban: string, from: string, to: string): Promise<FeedStep<FeedDocuments>>;
}
