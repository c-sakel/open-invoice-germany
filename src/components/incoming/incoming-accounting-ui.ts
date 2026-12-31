/**
 * Reine Hilfen der Kontierung am Eingangsbeleg (Formularzustand, Summe, Vorschlag, Bewirtung 70/30, Texte). Keine
 * Server-Abhaengigkeit, damit Komponenten und Tests sie ohne Datenbank nutzen koennen. Geld nur als Integer-Cent;
 * die Steuer rechnet dieselbe Regel wie der Buchungsdienst (`computeLineTax`).
 */
import { parseDecimalInput } from "@/lib/money";
import { TAX_CODE_LABEL } from "@/components/accounting/accounting-ui";
import { AccountingError } from "@/domain/accounting/errors";
import { computeLineTax, payableOf } from "@/domain/accounting/posting/incoming";
import { entertainmentSplitHint, splitEntertainment, ENTERTAINMENT_KEY } from "@/domain/accounting/incoming/suggest-rules";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import type { AllocationSaveInput } from "@/schemas/accounting-incoming";

/** Fester Hinweis (Spec Abschnitt 8) auf der Eingangsseite. */
export const INCOMING_DISCLAIMER = "Vorerfassung, verbindlich ist die Buchführung der Kanzlei.";

export const HINT_TEXT = {
  ENTERTAINMENT_UNSPLIT: "Bewirtung nicht geteilt: nur 70 % der Bewirtungskosten sind abzugsfähig, 30 % gehören auf „Bewirtung nicht abzugsfähig“.",
  RATE_SPLIT_DIFFERS: "Die Aufteilung nach Steuersätzen weicht von der Steueraufteilung der E-Rechnung ab. Bitte prüfen.",
  REVERSE_CHARGE_MISSING: "Die E-Rechnung weist die Steuerschuldnerschaft des Leistungsempfängers aus, die Kontierung enthält aber keine Zeile nach § 13b. Bitte prüfen.",
} as const;

export const NOT_FOUND_TEXT = "Eingangsrechnung nicht gefunden.";
export const PAYMENT_NOT_FOUND_TEXT = "Zahlung nicht gefunden.";

export interface AllocLineState {
  /** Stabiler Schluessel fuer React (nicht gespeichert). */
  key: string;
  categoryKey: string;
  /** Netto als Eingabetext (z. B. 1.234,56). */
  net: string;
  taxCode: string;
  /** Steuer als Eingabetext; leer = vom System gerechnet. */
  tax: string;
  /** true, wenn der Nutzer die Steuer selbst eingetragen hat (nur dann wird sie gesendet; bei Direktbetrag immer). */
  taxTouched: boolean;
  text: string;
}

export function centsToInput(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

/** Betrag aus Formulareingabe in ganze Cent (>= 0); null bei leer oder mehrdeutig. */
export function parseCentsInput(input: string): number | null {
  const cents = parseDecimalInput(input, 2);
  return cents !== null && Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

let counter = 0;
export function newLineKey(): string {
  counter += 1;
  return `l${counter}`;
}

export function emptyLine(categoryKey = "", taxCode = "VST19"): AllocLineState {
  return { key: newLineKey(), categoryKey, net: "", taxCode, tax: "", taxTouched: false, text: "" };
}

export interface LineSource {
  categoryKey: string;
  netCents: number;
  taxCode: string;
  taxCents?: number | null;
  text?: string | null;
}

/** Formularzeile aus gespeicherter Zeile bzw. Vorschlag. Die Steuer gilt als gesetzt (taxTouched), wenn sie vom System-Wert abweicht oder Direktbetrag ist. */
export function lineFromSource(l: LineSource): AllocLineState {
  const code = taxCodeByValue(l.taxCode);
  let touched = code?.directAmount === true;
  if (!touched && l.taxCents !== undefined && l.taxCents !== null && code !== null) {
    try {
      touched = computeLineTax({ netCents: l.netCents }, code) !== l.taxCents;
    } catch {
      touched = true;
    }
  }
  return {
    key: newLineKey(),
    categoryKey: l.categoryKey,
    net: centsToInput(l.netCents),
    taxCode: l.taxCode,
    tax: l.taxCents !== undefined && l.taxCents !== null ? centsToInput(l.taxCents) : "",
    taxTouched: touched,
    text: l.text ?? "",
  };
}

export interface LineCalc {
  netCents: number | null;
  taxCents: number | null;
  /** zahlungswirksamer Betrag (null, wenn nicht berechenbar) */
  payableCents: number | null;
  error: string | null;
}

/** Rechnet eine Zeile wie der Dienst (Steuer vorbelegt, angegebene Steuer innerhalb der Toleranz). */
export function calcLine(l: AllocLineState): LineCalc {
  const code = taxCodeByValue(l.taxCode);
  const net = l.net.trim() === "" ? null : parseCentsInput(l.net);
  if (l.taxCode === "") return { netCents: net, taxCents: null, payableCents: null, error: null };
  if (code === null || code.side !== "IN") return { netCents: net, taxCents: null, payableCents: null, error: "Steuerschlüssel ungültig." };
  if (net === null) return { netCents: null, taxCents: null, payableCents: null, error: l.net.trim() === "" ? null : "Netto: Betrag prüfen (z. B. 1.234,56)." };
  let given: number | undefined;
  if (l.taxTouched && l.tax.trim() !== "") {
    const t = parseCentsInput(l.tax);
    if (t === null) return { netCents: net, taxCents: null, payableCents: null, error: "Steuer: Betrag prüfen (z. B. 19,00)." };
    given = t;
  }
  try {
    const tax = computeLineTax({ netCents: net, taxCents: given }, code);
    return { netCents: net, taxCents: tax, payableCents: payableOf({ netCents: net, taxCents: tax }, code), error: null };
  } catch (e) {
    if (e instanceof AccountingError) return { netCents: net, taxCents: null, payableCents: null, error: e.code === "TAX_MISMATCH" ? "Die Steuer weicht vom Nettobetrag ab." : "Zeile ungültig." };
    throw e;
  }
}

export interface AllocationTotals {
  /** Summe der zahlungswirksamen Beträge; null, solange eine Zeile nicht berechenbar ist. */
  sumCents: number | null;
  /** Belegbrutto minus Summe (0 = stimmt); null, wenn Brutto oder Summe fehlen. */
  differenceCents: number | null;
  allValid: boolean;
}

export function totalsOf(lines: readonly AllocLineState[], grossCents: number | null): AllocationTotals {
  let sum = 0;
  let allValid = lines.length > 0;
  for (const l of lines) {
    const c = calcLine(l);
    if (c.payableCents === null || c.error !== null || l.categoryKey === "") {
      allValid = false;
      if (c.payableCents === null) continue;
    }
    sum += c.payableCents ?? 0;
  }
  const complete = lines.length > 0 && lines.every((l) => calcLine(l).payableCents !== null);
  return { sumCents: complete ? sum : null, differenceCents: complete && grossCents !== null ? grossCents - sum : null, allValid };
}

export type BuiltAllocation = { ok: true; input: AllocationSaveInput } | { ok: false; error: string };

/** Eingabe fuer den Speichern-Dienst (Cent, nur eingetragene Steuer). Unvollstaendiges ergibt einen deutschen Hinweis. */
export function buildAllocationInput(lines: readonly AllocLineState[]): BuiltAllocation {
  if (lines.length === 0) return { ok: false, error: "Mindestens eine Zeile." };
  const out: AllocationSaveInput["lines"] = [];
  for (const [i, l] of lines.entries()) {
    const no = i + 1;
    if (l.categoryKey === "") return { ok: false, error: `Zeile ${no}: Bitte eine Kategorie wählen.` };
    const c = calcLine(l);
    if (c.error !== null) return { ok: false, error: `Zeile ${no}: ${c.error}` };
    if (l.taxCode === "") return { ok: false, error: `Zeile ${no}: Bitte die Umsatzsteuer wählen.` };
    if (c.netCents === null) return { ok: false, error: `Zeile ${no}: Bitte das Netto angeben.` };
    const code = taxCodeByValue(l.taxCode);
    if (code === null) return { ok: false, error: `Zeile ${no}: Steuerschlüssel ungültig.` };
    const send = code.directAmount || (l.taxTouched && l.tax.trim() !== "");
    if (code.directAmount && l.tax.trim() === "") return { ok: false, error: `Zeile ${no}: Bitte den Steuerbetrag angeben.` };
    const text = l.text.trim();
    out.push({
      categoryKey: l.categoryKey,
      netCents: c.netCents,
      taxCode: code.code,
      ...(send && c.taxCents !== null ? { taxCents: c.taxCents } : {}),
      ...(text !== "" ? { text } : {}),
    });
  }
  return { ok: true, input: { lines: out } };
}

/** Inhaltsgleichheit zweier Formularstaende (Speichern nur bei Aenderung, Buchen nur nach Speichern). */
export function linesSignature(lines: readonly AllocLineState[]): string {
  return JSON.stringify(lines.map((l) => [l.categoryKey, l.net.trim(), l.taxCode, l.taxTouched ? l.tax.trim() : "", l.text.trim()]));
}

/** Hinweis „Bewirtung nicht geteilt“ live aus dem Formular. */
export function formEntertainmentHint(lines: readonly AllocLineState[]): boolean {
  const parsed = lines.flatMap((l) => {
    const n = parseCentsInput(l.net);
    return n === null ? [] : [{ categoryKey: l.categoryKey, netCents: n }];
  });
  return entertainmentSplitHint(parsed) !== null;
}

/** Teilt eine Bewirtungszeile in 70 % / 30 % (Netto und Steuer exakt, Rest auf den nicht abzugsfaehigen Teil). */
export function splitEntertainmentLine(l: AllocLineState): AllocLineState[] {
  if (l.categoryKey !== ENTERTAINMENT_KEY) return [l];
  const c = calcLine(l);
  if (c.netCents === null || c.error !== null) return [l];
  const parts = splitEntertainment({ categoryKey: l.categoryKey, netCents: c.netCents, taxCode: l.taxCode, taxCents: c.taxCents });
  return parts.map((p) => ({
    key: newLineKey(),
    categoryKey: p.categoryKey,
    net: centsToInput(p.netCents),
    taxCode: p.taxCode,
    tax: p.taxCents !== undefined && p.taxCents !== null ? centsToInput(p.taxCents) : "",
    taxTouched: p.taxCents !== undefined && p.taxCents !== null && taxCodeByValue(p.taxCode)?.rateBasisPoints !== 0,
    text: l.text,
  }));
}

/** Zahlungsformular: Betrag, Skonto, Zahltag, Geldkonto -> Eingabe des Zahlungsdienstes. */
export interface PaymentFormState {
  amount: string;
  skonto: string;
  paidAt: string;
  moneyAccountNumber: string;
  note: string;
  /** Beleg in Fremdwaehrung: Mit dieser Zahlung ist er bezahlt, der Unterschied ist Kursdifferenz. */
  fxSettled?: boolean;
}

export type BuiltPayment =
  | { ok: true; input: { amountCents: number; skontoCents: number; paidAt: string; moneyAccountNumber: number; fxSettled?: true; note?: string } }
  | { ok: false; error: string };

export function buildPaymentInput(f: PaymentFormState): BuiltPayment {
  const amount = f.amount.trim() === "" ? 0 : parseCentsInput(f.amount);
  if (amount === null) return { ok: false, error: "Betrag: bitte prüfen (z. B. 1.234,56)." };
  const skonto = f.skonto.trim() === "" ? 0 : parseCentsInput(f.skonto);
  if (skonto === null) return { ok: false, error: "Skonto: bitte prüfen (z. B. 12,00)." };
  if (amount + skonto <= 0) return { ok: false, error: "Betrag oder Skonto angeben." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.paidAt)) return { ok: false, error: "Bitte den Zahltag angeben." };
  const account = Number(f.moneyAccountNumber);
  if (!Number.isInteger(account) || account < 1) return { ok: false, error: "Bitte das Geldkonto wählen." };
  const note = f.note.trim();
  return { ok: true, input: { amountCents: amount, skontoCents: skonto, paidAt: f.paidAt, moneyAccountNumber: account, ...(f.fxSettled ? { fxSettled: true as const } : {}), ...(note !== "" ? { note } : {}) } };
}

/** Anzeigenamen der Steuerschlüssel: eine Quelle (accounting-ui), hier nur der Zugriff per freiem Text. */
export function taxCodeLabel(code: string): string {
  const labels: Readonly<Record<string, string>> = TAX_CODE_LABEL;
  return Object.hasOwn(labels, code) ? labels[code] : code;
}

export const BOOKING_MODE_LABEL = { OPEN: "offen (Verbindlichkeit)", PAID: "sofort bezahlt" } as const;
