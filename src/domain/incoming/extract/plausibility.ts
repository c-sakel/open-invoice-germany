/**
 * Plausibilitaet eines Auslesevorschlags (aus PDF-Text oder KI). Rein, ohne Datenbank und Netz.
 * Unplausible Einzelwerte werden entfernt (mit Hinweis), Rechenabweichungen bleiben sichtbar:
 * der Bediener entscheidet, nichts wird stillschweigend korrigiert.
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { isValidIban, normalizeIban } from "@/lib/iban";
import type { ExtractionHintCode, ExtractionSuggestion } from "@/schemas/extraction";

export interface PlausibilityContext {
  receivedAt: Date;
  ownIbans: string[];
  ownVatIds: string[];
}

export interface PlausibilityResult {
  suggestion: ExtractionSuggestion;
  hints: ExtractionHintCode[];
  /** false bei SUM_MISMATCH oder RATE_UNKNOWN: die Zahlen sind nicht stimmig und werden in der Maske markiert. */
  plausible: boolean;
}

const MAX_NAME = 200;
const MAX_NUMBER = 100;
const MAX_VAT_ID = 20;
const YEARS_BACK = 10;
const DAYS_AHEAD = 7;
const MAX_DUE_DAYS = 365;

/** Regelsaetze (Basispunkte), immer zulaessig: 0 %, 7 %, 19 % (§ 12 UStG). */
const RATES = new Set([0, 700, 1900]);
/** 5 % und 16 % nur 01.07.–31.12.2020 (§ 28 Abs. 1 UStG a. F., COVID-19-Senkung). */
const TEMP_RATES = new Set([500, 1600]);
const TEMP_FROM = "2020-07-01";
const TEMP_TO = "2020-12-31";

/** Steuerzeichen entfernen, Leerraum zusammenfassen, kappen; leer ergibt null. */
function cleanText(v: string | null, max: number): string | null {
  if (v === null) return null;
  const t = v
    .replace(/[\t\n\r\f\v]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return t === "" ? null : t;
}

function normalizeVatId(v: string): string {
  return v.toUpperCase().replace(/[\s.-]+/g, "");
}

function shiftDay(key: string, days: number, years = 0): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y + years, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function rateAllowed(bp: number, issueDate: string | null): boolean {
  if (RATES.has(bp)) return true;
  return TEMP_RATES.has(bp) && issueDate !== null && issueDate >= TEMP_FROM && issueDate <= TEMP_TO;
}

export function checkSuggestion(input: ExtractionSuggestion, ctx: PlausibilityContext): PlausibilityResult {
  const hints = new Set<ExtractionHintCode>();
  const s: ExtractionSuggestion = { ...input, taxes: input.taxes.map((t) => ({ ...t })) };

  s.supplierName = cleanText(s.supplierName, MAX_NAME);
  s.number = cleanText(s.number, MAX_NUMBER);

  const vat = s.supplierVatId === null ? null : cleanText(s.supplierVatId, 100);
  if (vat === null) s.supplierVatId = null;
  else {
    const n = normalizeVatId(vat);
    if (ctx.ownVatIds.some((o) => normalizeVatId(o) === n)) {
      s.supplierVatId = null;
      hints.add("VAT_OWN");
    } else s.supplierVatId = n.slice(0, MAX_VAT_ID);
  }

  // Datum: Fenster [Eingang - 10 Jahre, Eingang + 7 Tage] nach Berliner Kalendertag.
  const today = berlinDateKey(ctx.receivedAt);
  const lo = shiftDay(today, 0, -YEARS_BACK);
  const hi = shiftDay(today, DAYS_AHEAD);
  if (s.issueDate !== null && (s.issueDate < lo || s.issueDate > hi)) {
    s.issueDate = null;
    hints.add("DATE_OUT_OF_RANGE");
  }
  if (s.dueDate !== null && s.issueDate !== null) {
    if (s.dueDate < s.issueDate) {
      s.dueDate = null;
      hints.add("DUE_BEFORE_ISSUE");
    } else if (s.dueDate > shiftDay(s.issueDate, MAX_DUE_DAYS)) {
      s.dueDate = null;
      hints.add("DATE_OUT_OF_RANGE");
    }
  }

  if (s.iban !== null) {
    const iban = normalizeIban(s.iban);
    if (!isValidIban(iban)) {
      s.iban = null;
      hints.add("IBAN_INVALID");
    } else if (ctx.ownIbans.some((o) => normalizeIban(o) === iban)) {
      s.iban = null;
      hints.add("IBAN_OWN");
    } else s.iban = iban;
  }

  // Steuerzeilen: unbekannter Satz entfaellt; Rechenfehler je Zeile (> 1 Cent) bleibt sichtbar.
  const before = s.taxes.length;
  s.taxes = s.taxes.filter((t) => rateAllowed(t.rateBasisPoints, s.issueDate));
  const dropped = s.taxes.length !== before;
  if (dropped) hints.add("RATE_UNKNOWN");

  let mismatch = false;
  for (const t of s.taxes) {
    if (Math.abs(Math.round((t.netCents * t.rateBasisPoints) / 10_000) - t.taxCents) > 1) mismatch = true;
  }
  const n = s.taxes.length;
  const tol = Math.max(1, n);
  if (!dropped && n > 0) {
    const sumNet = s.taxes.reduce((a, t) => a + t.netCents, 0);
    const sumTax = s.taxes.reduce((a, t) => a + t.taxCents, 0);
    if (s.netCents !== null && Math.abs(sumNet - s.netCents) > tol) mismatch = true;
    if (s.taxCents !== null && Math.abs(sumTax - s.taxCents) > tol) mismatch = true;
  }
  if (s.netCents !== null && s.taxCents !== null && s.grossCents !== null && Math.abs(s.netCents + s.taxCents - s.grossCents) > tol) {
    mismatch = true;
  }
  if (mismatch) hints.add("SUM_MISMATCH");

  return { suggestion: s, hints: [...hints], plausible: !mismatch && !dropped };
}
