/**
 * Kleine Formathelfer des Pruefer-Exports, gemeinsam fuer alle Tabellen: Berliner Kalendertage, Buchungsverweise, ja/nein.
 */
import type { Prisma } from "@/generated/prisma/client";
import { berlinParts } from "@/lib/berlin-time";
import { formatDateTimeDe } from "./export-csv";

/**
 * Datumsspalten als Berliner Kalendertag. Richtig fuer alle Speicherformen: UTC-Mitternacht (Tag bleibt), Berliner
 * Mitternacht (Tag bleibt) und echte Zeitpunkte (z. B. Festschreiben um 00:30 Berliner Zeit = dieser Berliner Tag).
 */
export function formatBerlinDayDe(v: Date): string {
  const p = berlinParts(v);
  return `${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`;
}

export const d = (v: Date | null): string | null => (v ? formatBerlinDayDe(v) : null);

export const ts = (v: Date | null): string | null => (v ? formatDateTimeDe(v) : null);

/** `JJJJ-MM-TT` als `TT.MM.JJJJ`; andere Formen unveraendert. */
export function isoDayDe(v: string | null): string | null {
  const m = v === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : v;
}

export const entryRef = (e: { fiscalYear: number; seq: number } | null): string | null => (e ? `${e.fiscalYear}-${e.seq}` : null);

export const yn = (v: boolean): string => (v ? "ja" : "nein");

export type Window = { gte: Date; lte: Date };

/**
 * Eingangsbelege des Pakets: im Zeitraum eingegangen oder mit Buchungsdatum im Zeitraum gebucht (Beleg zum Dezember, der erst im
 * Januar ankommt). So liegt zu jeder Buchung eines Belegs auch das Original bei.
 */
export const incomingInPackage = (orgId: string, window: Window): Prisma.IncomingInvoiceWhereInput => ({ orgId, OR: [{ receivedAt: window }, { bookedEntry: { bookingDate: window } }] });
