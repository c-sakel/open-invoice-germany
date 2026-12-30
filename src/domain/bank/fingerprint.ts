import { createHash } from "node:crypto";
import type { LegacyTransaction, ParsedTransaction } from "./camt-parse";

/** Einheitentrenner (U+001F); `clean()` im Parser entfernt alle Steuerzeichen aus Zweck, Namen und Referenzen. */
const NEW_MARK = "\u001f";

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Merkmalsfolge eines Umsatzes. Zusammen mit einem laufenden Zaehler je gleicher Merkmalsfolge ergibt sie den
 * Fingerabdruck (`fingerprintOf`). Gegenpartei und Waehrung fehlen darin (Bestandswerte duerfen sich nicht aendern);
 * welche Umsaetze gleicher Merkmale schon vorhanden sind, entscheidet deshalb `import-match.ts`, nicht der Zaehler.
 *
 * Kennzeichen: `RVSL` Rueckbuchung der Bank, `RTRN` Rueckgabe einer eigenen Zahlung (OWN_RETURN), `OUT` Belastung ohne
 * Rueckgabeinfo. Gutschriften und Rueckgaben, die schon ohne Belastungen uebernommen werden, behalten ihre bisherigen Werte.
 */
export function fingerprintBase(accountIban: string, t: LegacyTransaction): string {
  const parts = [
    accountIban,
    dayKey(t.bookingDate),
    String(t.amountCents),
    t.direction,
    t.endToEndId ?? "",
    t.remittance,
  ];
  if (t.isReversal) parts.push("RVSL");
  // Nur mit Belastungen uebernommene Umsaetze erhalten eigene Kennzeichen, damit sie nie dieselbe Merkmalsfolge wie ein
  // Bestandsumsatz bilden und dessen laufenden Zaehler verschieben (Fingerabdruecke bestehender Umsaetze bleiben gleich).
  // Das Steuerzeichen davor kann in keinem (bereinigten) Verwendungszweck vorkommen: ein Zweck wie "x|RTRN" bildet so
  // nie dieselbe Merkmalsfolge (bei RVSL bleibt es aus Gruenden der Bestandswerte beim reinen "|").
  if (t.kind === "OWN_RETURN") parts.push(`${NEW_MARK}RTRN`);
  else if (t.direction === "DBIT" && !t.isReturn) parts.push(`${NEW_MARK}OUT`);
  return parts.join("|");
}

/** Fingerabdruck des k-ten Umsatzes (ab 1) einer Merkmalsfolge. */
export function fingerprintOf(base: string, k: number): string {
  return createHash("sha256").update(`${base}|${k}`).digest("hex");
}

/** Fingerabdruecke einer Folge ohne Bestand: gleiche Merkmale zaehlen hoch, damit gleiche Ueberweisungen getrennt bleiben. */
export function transactionFingerprints(accountIban: string, txs: readonly ParsedTransaction[]): string[] {
  const seen = new Map<string, number>();
  return txs.map((t) => {
    const base = fingerprintBase(accountIban, t);
    const k = (seen.get(base) ?? 0) + 1;
    seen.set(base, k);
    return fingerprintOf(base, k);
  });
}
