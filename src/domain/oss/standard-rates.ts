/**
 * Regelsteuersätze der EU-Länder (Mehrwertsteuer) in Basispunkten, mit dem Tag der Geltung. Gebraucht für zwei Dinge: ob 19 % bzw.
 * 7 % an einen Kunden in diesem Land überhaupt sein Steuersatz sein kann, und ob ein Satz in der OSS-Meldung als
 * Regelsatz (STANDARD) oder ermäßigter Satz (REDUCED) anzugeben ist.
 *
 * Quellen in COMPLIANCE.md § 10 (abgerufen 2027-01-01). Ändert ein Land seinen Satz, kommt hier eine Zeile dazu;
 * fehlt sie, bucht das Programm trotzdem mit dem Satz der Rechnung und weist nur darauf hin.
 */
import { berlinDateKey } from "@/lib/berlin-time";

/** [ab Tag (Berlin), Satz in Basispunkten], jüngster Eintrag zuletzt. */
type RateHistory = readonly (readonly [from: string, rateBasisPoints: number])[];

const START = "2021-07-01";
const RATES: Readonly<Record<string, RateHistory>> = {
  AT: [[START, 2000]],
  BE: [[START, 2100]],
  BG: [[START, 2000]],
  CY: [[START, 1900]],
  CZ: [[START, 2100]],
  DK: [[START, 2500]],
  EE: [[START, 2000], ["2024-01-01", 2200], ["2025-07-01", 2400]],
  ES: [[START, 2100]],
  FI: [[START, 2400], ["2024-09-01", 2550]],
  FR: [[START, 2000]],
  GR: [[START, 2400]],
  HR: [[START, 2500]],
  HU: [[START, 2700]],
  IE: [[START, 2300]],
  IT: [[START, 2200]],
  LT: [[START, 2100]],
  LU: [[START, 1700], ["2023-01-01", 1600], ["2024-01-01", 1700]],
  LV: [[START, 2100]],
  MT: [[START, 1800]],
  NL: [[START, 2100]],
  PL: [[START, 2300]],
  PT: [[START, 2300]],
  RO: [[START, 1900], ["2025-08-01", 2100]],
  SE: [[START, 2500]],
  SI: [[START, 2200]],
  SK: [[START, 2000], ["2025-01-01", 2300]],
};

/** Regelsatz des Landes am Tag (Berliner Kalendertag); null = Land nicht in der Liste. */
export function standardRateBasisPoints(countryCode: string, day: Date): number | null {
  const history = RATES[countryCode];
  if (!history) return null;
  const key = berlinDateKey(day);
  let rate = history[0]![1];
  for (const [from, value] of history) if (from <= key) rate = value;
  return rate;
}

/** Steuersatz in Prozent (z. B. 25.5) als Basispunkte. */
export function rateToBasisPoints(taxRate: number): number {
  return Math.round(taxRate * 100);
}
