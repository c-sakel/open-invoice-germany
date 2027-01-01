/**
 * Sondervorauszahlung (§ 47 Abs. 1 UStDV, USt 1 H) eines Jahres (Lesen, Vorerfassung).
 *
 * Pflicht nur bei monatlicher Voranmeldung mit Dauerfristverlaengerung. Vorschlag nach USt 1 H Zeilen 8/9:
 * Zeile 8 = Summe der Kz 83 des Vorjahres zuzueglich der Kz 39 des Vorjahres, Kz 38 = 1/11 davon; ein Ueberschuss ergibt 0.
 * Den Vorschlag gibt es nur, wenn das Vorjahr vollstaendig (COMPLETE) und alle 12 Monate aus dem Journal berechenbar
 * sind (Buchfuehrungsbeginn spaetestens 01.01. des Vorjahres, Voranmeldungen im Vorjahr, Formulartabelle vorhanden,
 * kein Klaerposten, Vorjahr beendet); sonst gibt der Bediener den festgesetzten Wert ein („Vorjahr unvollständig“).
 * Gespeichert wird der festgesetzte Wert am Geschaeftsjahr (`setFiscalYearVat`); angerechnet wird er in der
 * Voranmeldung Dezember (Zeile 49, Kz 39). Kz 38 hat nur eine Euro-Spalte: der Vorschlag ist auf volle Euro abgerundet
 * (Richtung amtlich nicht belegt, gekennzeichnet), der festgesetzte Wert wird nur in vollen Euro angenommen.
 * Kanonische Werte der Anmeldung (`values`): festgesetzte Sondervorauszahlung unter Zeile + Kz 38 der USt 1 H des Jahres
 * (ohne Formulartabelle nur `Kz38`); leer, solange nichts anzumelden oder kein Wert erfasst ist.
 */
import { readTransaction } from "@/lib/db-read";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { SVZ_DIVISOR } from "../../constants";
import { AccountingError } from "../../errors";
import { readFiscalYearVat, type FiscalVatPeriod } from "../../fiscal-year";
import { LANDESFEIERTAGE_HINWEIS, specialPrepaymentDue } from "../deadlines";
import { valuesSha256 } from "../canonical";
import { ustvaForms } from "../forms";
import { ROUNDING } from "../forms/sources";
import { assertReportEnabled, evaluateUstvaForm, loadVatPeriodData, REPORT_TX_OPTIONS, sumVatKzLines, toNumber, yearRange } from "./report";

export const PREPAYMENT_MISSING_TEXT = "Vorjahr unvollständig";

export const PREPAYMENT_MISSING_DETAILS = [
  "PRIOR_YEAR_MISSING",
  "PRIOR_YEAR_PARTIAL",
  "PRIOR_YEAR_NOT_COVERED",
  "PRIOR_YEAR_NOT_ENDED",
  "PRIOR_YEAR_NO_RETURNS",
  "PRIOR_YEAR_CLARIFY",
  "FORM_YEAR_MISSING",
] as const;
export type PrepaymentMissingDetail = (typeof PREPAYMENT_MISSING_DETAILS)[number];

export interface SpecialPrepaymentView {
  year: number;
  vatPeriod: FiscalVatPeriod;
  permanentExtension: boolean;
  /** Sondervorauszahlung anzumelden (monatlich + Dauerfristverlaengerung). */
  required: boolean;
  /** Festgesetzter, am Geschaeftsjahr gespeicherter Wert (Cent); null = nicht erfasst. */
  storedCents: number | null;
  /** Vorschlag aus dem Vorjahr; null, wenn das Vorjahr nicht vollstaendig berechenbar ist. */
  suggestion: { priorYear: number; formYear: number; line8Cents: number; cents: number } | null;
  /** Grund, warum der Bediener den Wert eingeben muss (fester Text „Vorjahr unvollständig“). */
  suggestionMissing: { text: string; detail: PrepaymentMissingDetail } | null;
  /** Faelligkeit der Anmeldung (10.02., § 108 Abs. 3 AO), nur wenn anzumelden. */
  due: string | null;
  dueNote: string;
  /** Anrechnung in der Voranmeldung Dezember (Zeile 49, Kz 39), nur wenn anzumelden. */
  credit: { period: "12"; kz: 39; cents: number | null } | null;
  rounding: { verified: boolean; note: string };
  /** Kanonische Werte der Anmeldung (Cent) und ihr SHA-256 (`report/canonical.ts`). */
  values: Record<string, number>;
  valuesSha256: string;
}

export interface SpecialPrepaymentOptions {
  /** Formularjahr fuer die Vorjahreswerte (Standard: Vorjahr). */
  formYear?: number;
  now?: Date;
}

const yearSchema = z.number().int().min(2000).max(2999);
const inputSchema = z.object({ year: yearSchema, formYear: yearSchema.optional(), now: z.date().optional() });

const CENTS_PER_EURO = BigInt(100);

/** 1/11 von Zeile 8 in Cent, auf volle Euro abgerundet (Kz 38 ohne Cent-Spalte); Ueberschuss (≤ 0) ergibt 0. */
export function oneEleventh(line8Cents: bigint): bigint {
  if (line8Cents <= BigInt(0)) return BigInt(0);
  return (line8Cents / BigInt(SVZ_DIVISOR) / CENTS_PER_EURO) * CENTS_PER_EURO;
}

export const PREPAYMENT_ROUNDING_NOTE = "Rundung des Elftels amtlich nicht belegt; auf volle Euro abgerundet (Kennzahl 38 ohne Cent)";

/** Schlüssel der Sondervorauszahlung: Zeile + Kz 38 der USt 1 H des Formularjahres, ohne Tabelle nur die Kennzahl. */
export function prepaymentValueKey(formYear: number): string {
  const line = ustvaForms(formYear)?.ustva.prepaymentLines.find((l) => l.kz === 38) ?? null;
  return line === null ? "Kz38" : `Z${line.line}.Kz38`;
}

export async function getSpecialPrepayment(orgId: string, year: number, options: SpecialPrepaymentOptions = {}): Promise<SpecialPrepaymentView> {
  return readTransaction((tx) => specialPrepaymentWithinTx(tx, orgId, year, options), REPORT_TX_OPTIONS);
}

/** Wie `getSpecialPrepayment`, aber in der Transaktion des Aufrufers (Meldung markieren rechnet unter Org-Sperre neu). */
export async function specialPrepaymentWithinTx(tx: Prisma.TransactionClient, orgId: string, year: number, options: SpecialPrepaymentOptions = {}): Promise<SpecialPrepaymentView> {
  const parsed = inputSchema.safeParse({ year, formYear: options.formYear, now: options.now });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const formYear = parsed.data.formYear ?? year - 1;
  const now = parsed.data.now ?? new Date();

  const { bookkeepingStart } = await assertReportEnabled(tx, orgId);
  const vat = await readFiscalYearVat(tx, orgId, year);
  const required = vat.vatPeriod === "MONTH" && vat.permanentExtension;
  const priorYear = year - 1;
  const prior = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: priorYear } }, select: { completeness: true } });
  const { from: priorFrom, to: priorTo } = yearRange(priorYear);

  let missing: PrepaymentMissingDetail | null = null;
  let suggestion: SpecialPrepaymentView["suggestion"] = null;
  if (!prior) missing = "PRIOR_YEAR_MISSING";
  else if (prior.completeness !== "COMPLETE") missing = "PRIOR_YEAR_PARTIAL";
  else if (bookkeepingStart === null || bookkeepingStart.getTime() > priorFrom.getTime()) missing = "PRIOR_YEAR_NOT_COVERED";
  else if (now.getTime() < priorTo.getTime()) missing = "PRIOR_YEAR_NOT_ENDED";

  if (missing === null) {
    const priorVat = await readFiscalYearVat(tx, orgId, priorYear);
    const form = ustvaForms(formYear);
    if (priorVat.vatPeriod === "NONE") missing = "PRIOR_YEAR_NO_RETURNS";
    else if (!form) missing = "FORM_YEAR_MISSING";
    else {
      const data = await loadVatPeriodData(tx, orgId, priorFrom, priorTo);
      const { totals, clarifications } = sumVatKzLines(data.lines, form.ustva.lineByKz);
      if (clarifications.length > 0) missing = "PRIOR_YEAR_CLARIFY";
      else {
        // Kz 39 des Vorjahres: angerechnete Sondervorauszahlung (nur monatlich mit Dauerfrist, Dezember).
        const priorKz39 = priorVat.vatPeriod === "MONTH" && priorVat.permanentExtension ? BigInt(priorVat.specialPrepaymentCents ?? 0) : BigInt(0);
        // Jahressumme der Kennzahlen = Summe der Monate (alle Rechenregeln sind linear); Kz 83 des Jahres = Zeile 48 − Kz 39.
        const ev = evaluateUstvaForm(form.ustva.lines, totals, priorKz39);
        const line8 = ev.kz83 + ev.kz39;
        suggestion = { priorYear, formYear, line8Cents: toNumber(line8), cents: toNumber(oneEleventh(line8)) };
      }
    }
  }

  const values: Record<string, number> = required && vat.specialPrepaymentCents !== null ? { [prepaymentValueKey(year)]: vat.specialPrepaymentCents } : {};
  return {
    year,
    vatPeriod: vat.vatPeriod,
    permanentExtension: vat.permanentExtension,
    required,
    storedCents: vat.specialPrepaymentCents,
    suggestion,
    suggestionMissing: missing === null ? null : { text: PREPAYMENT_MISSING_TEXT, detail: missing },
    due: required ? specialPrepaymentDue(year).toISOString().slice(0, 10) : null,
    dueNote: LANDESFEIERTAGE_HINWEIS,
    credit: required ? { period: "12", kz: 39, cents: vat.specialPrepaymentCents } : null,
    rounding: { verified: ROUNDING.verified, note: PREPAYMENT_ROUNDING_NOTE },
    values,
    valuesSha256: valuesSha256(values),
  };
}
