/**
 * Deutsche Betraege aus Belegtext in Cent. Nur Integer-Arithmetik; mehrdeutige Schreibweisen
 * (`1.234` = Tausendergruppe oder Dezimalzahl?) ergeben null statt einer Vermutung.
 */
import { MAX_AMOUNT_CENTS } from "../limits";

const MAX_CHARS = 40;
const MONEY_MARKS = /€|\bEUR\b|\bEURO\b/gi;
/** 1.234,56 | 1234,56 | 1234,5 | 12.50 (Punkt nur mit ein bis zwei Nachkommastellen, ohne Gruppen) */
const GROUPED = /^\d{1,3}(?:\.\d{3})*,\d{1,2}$/;
const PLAIN_COMMA = /^\d+,\d{1,2}$/;
const PLAIN_DOT = /^\d+\.\d{1,2}$/;

/** Cent-Betrag (mit Vorzeichen) oder null bei ungueltiger bzw. mehrdeutiger Schreibweise. */
export function parseAmountDe(input: string): number | null {
  if (input.length > MAX_CHARS) return null;
  let t = input.replace(MONEY_MARKS, " ").replace(/\s+/g, " ").trim();
  let negative = false;
  if (t.startsWith("-") || t.startsWith("−")) {
    negative = true;
    t = t.slice(1).trim();
  } else if (t.endsWith("-") || t.endsWith("−")) {
    negative = true;
    t = t.slice(0, -1).trim();
  } else if (t.startsWith("+")) {
    t = t.slice(1).trim();
  }
  if (!(GROUPED.test(t) || PLAIN_COMMA.test(t) || PLAIN_DOT.test(t))) return null;
  const sep = t.includes(",") ? "," : ".";
  const at = t.lastIndexOf(sep);
  const intDigits = t.slice(0, at).replace(/\./g, "");
  const frac = t.slice(at + 1).padEnd(2, "0");
  if (intDigits.length > 12) return null;
  const cents = Number(intDigits) * 100 + Number(frac);
  if (!Number.isSafeInteger(cents) || cents > MAX_AMOUNT_CENTS) return null;
  return negative ? -cents : cents;
}

/** Geldbetraege (zwei Nachkommastellen) in einer Zeile, in Reihenfolge; Datumsangaben und Gruppen ohne Komma zaehlen nicht. */
export function findAmountsDe(line: string): number[] {
  const out: number[] = [];
  const re = /(?<![\d.,])[-−]?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)[-−]?/g;
  for (const m of line.slice(0, 400).matchAll(re)) {
    const v = parseAmountDe(m[0]);
    if (v !== null) out.push(v);
  }
  return out;
}
