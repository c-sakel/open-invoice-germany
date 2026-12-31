/** Zweifelhafte Umsaetze eines Imports (rein; auch fuer die Oberflaeche). */
import { formatCents } from "@/lib/money";

/** Umsatz mit gleichen Merkmalen wie ein vorhandener, bei dem die Gegenpartei keine sichere Aussage zulaesst. */
export interface DoubtfulTransaction {
  /** JJJJ-MM-TT */
  bookingDate: string;
  amountCents: number;
  currency: string;
  direction: "CRDT" | "DBIT";
  counterpartyName: string | null;
  /** Gegenpartei des vorhandenen Umsatzes. */
  knownCounterpartyName: string | null;
  /** true: als neuer Umsatz angelegt (moegliche Dublette), false: als bereits bekannt uebersprungen. */
  imported: boolean;
}

/** Eine Zeile je Umsatz: Tag, Betrag, Gegenpartei, vorhandener Umsatz und was damit geschah. */
export function doubtfulText(d: DoubtfulTransaction): string {
  const [y, m, day] = d.bookingDate.split("-");
  const amount = formatCents(d.direction === "DBIT" ? -d.amountCents : d.amountCents, d.currency);
  return `${day}.${m}.${y}, ${amount}, ${d.counterpartyName ?? "ohne Gegenpartei"} (vorhanden: ${d.knownCounterpartyName ?? "ohne Gegenpartei"}): ${d.imported ? "übernommen, mögliche Dublette" : "übersprungen, gilt als bereits bekannt"}`;
}
