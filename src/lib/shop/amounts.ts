/** Betraege und Steuersaetze aus Shop-Antworten (rein): Dezimalzahlen exakt in Cent, Satz nur wenn er zum Betrag passt. */
import { taxOf } from "@/lib/tax-rate";
import { ShopError } from "./types";

/** "12.345" bzw. 12.345 -> Cent, kaufmaennisch gerundet. Kein Gleitkomma beim Text; fremde Formate sind ein Fehler. */
export function toCents(v: unknown): number {
  const s = typeof v === "number" && Number.isFinite(v) ? v.toFixed(6) : typeof v === "string" ? v.trim() : v === null || v === undefined ? "0" : "x";
  if (s === "") return 0;
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,12}))?$/.exec(s);
  if (!m) throw new ShopError("ANSWER_INVALID");
  const frac = `${m[3] ?? ""}000`.slice(0, 3);
  const cents = Number(m[2]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return m[1] === "-" && cents !== 0 ? -cents : cents;
}

/** Uebliche Saetze zuerst; danach glatte halbe Prozent. */
const COMMON = [19, 7, 20, 21, 22, 23, 24, 25, 25.5, 27, 17, 18, 16, 10, 9, 8, 6, 5.5, 5, 4.8, 4, 3, 2.1];

/**
 * Satz aus Netto und Steuer, wenn der Anbieter ihn nicht nennt. `hints` (z. B. Regelsatz des Landes) haben Vorrang.
 * Kleine Betraege passen zu mehreren Saetzen: dann entscheidet die Reihenfolge, der Betrag stimmt in jedem Fall.
 */
export function rateFromAmounts(netCents: number, taxCents: number, hints: readonly number[] = []): number | null {
  if (taxCents === 0) return 0;
  if (netCents === 0 || netCents < 0 !== taxCents < 0) return null;
  const fits = (rate: number, slack: number) => Math.abs(taxOf(Math.abs(netCents), rate) - Math.abs(taxCents)) <= slack;
  for (const slack of [0, 1]) for (const rate of [...hints, ...COMMON]) if (rate > 0 && fits(rate, slack)) return rate;
  return null;
}

/** Netto zu einem Brutto, sodass Netto plus gerundete Steuer genau das Brutto ergibt; null = nicht moeglich (ein Cent Rest). */
export function netForGross(grossCents: number, taxRate: number): number | null {
  const sign = grossCents < 0 ? -1 : 1;
  const gross = Math.abs(grossCents);
  const start = Math.round(gross / (1 + taxRate / 100));
  for (const net of [start, start - 1, start + 1]) if (net >= 0 && net + taxOf(net, taxRate) === gross) return sign * net;
  return null;
}

/** ISO-Zeit mit Zone; ohne Zone gilt UTC (so liefern die Anbieter ihre GMT-Felder). */
export function toIso(v: unknown): string | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  const t = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(v) ? v : `${v.replace(" ", "T")}Z`);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

export function cut(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" ? null : t.slice(0, max);
}

export function countryOf(v: unknown): string | null {
  const c = typeof v === "string" ? v.trim().toUpperCase() : "";
  // Griechenland heisst im Steuerrecht EL, in Adressen GR.
  return /^[A-Z]{2}$/.test(c) ? (c === "EL" ? "GR" : c) : null;
}
