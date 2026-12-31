import type { DoubtfulTransaction } from "@/domain/bank/doubtful";

/** Ergebnis eines Kontoabrufs je Konto (Zahlen, Codes, die maskierte IBAN und die zweifelhaften Umsaetze; sonst keine Banktexte). */
export interface RunSummary {
  runId: string;
  accountId: string | null;
  /** Maskiert. */
  iban: string | null;
  /** OK oder ein fester Code (z. B. SCA_REQUIRED, SCA_CANCELLED, ACCOUNT_MISMATCH). */
  result: string;
  bankCodes: string[];
  from: string | null;
  to: string | null;
  /** Gewuenschter Beginn, wenn der Zeitraum gekuerzt wurde (davor liegende Tage fehlen). */
  gapBefore: string | null;
  documents: number;
  bytes: number;
  importId: string | null;
  importedCount: number;
  duplicateCount: number;
  /** Zweifelhafte Umsaetze dieses Abrufs (hoechstens 100 einzeln), nicht im Protokoll gespeichert. */
  doubtfulCount: number;
  doubtful: DoubtfulTransaction[];
  scaUsed: boolean;
}
