/**
 * Reine Logik der Erfassungsmaske für Belege: Vorbelegung aus den Ausleseergebnissen (nur leere Felder), Herkunftsmarken,
 * Umwandlung der Eingaben in die Kopfdaten von Hand. Kein React; ohne Browser testbar. Ein Vorschlag ist nie eine Übernahme:
 * erst das Speichern der Maske schreibt Kopfdaten.
 */
import { parseDecimalInput } from "@/lib/money";
import { isValidIban, normalizeIban } from "@/lib/iban";
import type { ExtractionOrigin, MergedSuggestion } from "@/domain/incoming/extract/merge";

export const MAX_MASK_TAX_ROWS = 5;

export const ORIGIN_MARK: Record<ExtractionOrigin, string> = {
  EINVOICE: "Vorschlag aus E-Rechnung",
  PDF_TEXT: "Vorschlag aus PDF-Text",
  OCR: "Aus dem Foto gelesen, bitte prüfen",
  AI: "KI-Vorschlag",
};

export const IBAN_UNCONFIRMED_NOTE =
  "Unbestätigt: Zahlungsangaben und GiroCode bleiben gesperrt, bis die IBAN mit dem Beleg abgeglichen ist.";

export interface MaskTaxRow {
  rate: string;
  net: string;
  tax: string;
}

export interface MaskState {
  supplierName: string;
  supplierVatId: string;
  number: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  gross: string;
  net: string;
  tax: string;
  taxes: MaskTaxRow[];
  iban: string;
  ibanConfirmed: boolean;
}

export type MaskField = Exclude<keyof MaskState, "ibanConfirmed">;

/** Gespeicherte Kopfdaten von Hand (wie das Schema, Felder der Ergänzung optional). */
export interface MaskManual {
  supplierName: string;
  number?: string | undefined;
  issueDate: string;
  grossCents: number;
  currency: string;
  dueDate?: string | undefined;
  supplierVatId?: string | undefined;
  netCents?: number | undefined;
  taxCents?: number | undefined;
  taxes?: { rateBasisPoints: number; netCents: number; taxCents: number }[] | undefined;
  iban?: string | undefined;
  ibanConfirmed?: boolean | undefined;
}

export interface MaskInitial {
  state: MaskState;
  /** Herkunft je vorbelegtem Feld (nur Felder, die aus einem Vorschlag stammen). */
  origins: Partial<Record<MaskField, ExtractionOrigin>>;
  /** Ausleseergebnis, aus dem die meisten Felder stammen; wird beim Speichern mitgesendet. */
  extractionId: string | null;
}

export const centsToInput = (c: number): string => (c / 100).toFixed(2).replace(".", ",");
const bpToInput = (bp: number): string => (bp / 100).toFixed(2).replace(".", ",");

function emptyState(): MaskState {
  return {
    supplierName: "",
    supplierVatId: "",
    number: "",
    issueDate: "",
    dueDate: "",
    currency: "EUR",
    gross: "",
    net: "",
    tax: "",
    taxes: [],
    iban: "",
    ibanConfirmed: false,
  };
}

/**
 * Ausgangszustand der Maske. Gespeicherte Werte gewinnen immer; nur leere Felder werden aus dem Vorschlag vorbelegt (und nur,
 * wenn `prefill` gilt, d. h. für Belege ohne E-Rechnung). Eine Vorschlags-IBAN ist nie bestätigt.
 */
export function initialMask(manual: MaskManual | null, merged: MergedSuggestion | null, prefill: boolean): MaskInitial {
  const state = emptyState();
  const origins: Partial<Record<MaskField, ExtractionOrigin>> = {};
  const used = new Map<string, number>();
  const sug = prefill ? merged : null;

  function take<K extends keyof MergedSuggestion["fields"]>(key: K, field: MaskField, set: (v: NonNullable<MergedSuggestion["fields"][K]>["value"]) => void): void {
    const f = sug?.fields[key];
    if (!f) return;
    set(f.value);
    origins[field] = f.origin;
    used.set(f.extractionId, (used.get(f.extractionId) ?? 0) + 1);
  }

  if (manual?.supplierName) state.supplierName = manual.supplierName;
  else take("supplierName", "supplierName", (v) => (state.supplierName = v));
  if (manual?.supplierVatId) state.supplierVatId = manual.supplierVatId;
  else take("supplierVatId", "supplierVatId", (v) => (state.supplierVatId = v));
  if (manual?.number) state.number = manual.number;
  else take("number", "number", (v) => (state.number = v));
  if (manual?.issueDate) state.issueDate = manual.issueDate;
  else take("issueDate", "issueDate", (v) => (state.issueDate = v));
  if (manual?.dueDate) state.dueDate = manual.dueDate;
  else take("dueDate", "dueDate", (v) => (state.dueDate = v));
  if (manual?.currency) state.currency = manual.currency;
  else take("currency", "currency", (v) => (state.currency = v));
  if (manual) state.gross = centsToInput(manual.grossCents);
  else take("grossCents", "gross", (v) => (state.gross = centsToInput(v)));
  if (manual?.netCents !== undefined) state.net = centsToInput(manual.netCents);
  else take("netCents", "net", (v) => (state.net = centsToInput(v)));
  if (manual?.taxCents !== undefined) state.tax = centsToInput(manual.taxCents);
  else take("taxCents", "tax", (v) => (state.tax = centsToInput(v)));
  if (manual?.taxes && manual.taxes.length > 0) {
    state.taxes = manual.taxes.map((t) => ({ rate: bpToInput(t.rateBasisPoints), net: centsToInput(t.netCents), tax: centsToInput(t.taxCents) }));
  } else {
    take("taxes", "taxes", (v) => (state.taxes = v.slice(0, MAX_MASK_TAX_ROWS).map((t) => ({ rate: bpToInput(t.rateBasisPoints), net: centsToInput(t.netCents), tax: centsToInput(t.taxCents) }))));
  }
  if (manual?.iban) {
    state.iban = manual.iban;
    state.ibanConfirmed = manual.ibanConfirmed === true;
  } else {
    take("iban", "iban", (v) => (state.iban = v));
    state.ibanConfirmed = false;
  }

  let best: string | null = null;
  let bestN = 0;
  for (const [id, n] of used) {
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  return { state, origins, extractionId: best };
}

/**
 * Wer den Bruttobetrag aendert, ohne Netto und Steuer anzufassen, meint nicht die alte Aufteilung: Sie faellt dann weg, statt
 * als Summenfehler in den eingeklappten Angaben zu haengen.
 */
export function withoutStaleSplit(s: MaskState, { state }: MaskInitial): MaskState {
  const untouched = s.net === state.net && s.tax === state.tax && JSON.stringify(s.taxes) === JSON.stringify(state.taxes);
  if (!untouched || parseDecimalInput(s.gross, 2) === parseDecimalInput(state.gross, 2)) return s;
  return { ...s, net: "", tax: "", taxes: [] };
}

/** Kurzfassung der eingeklappten „Weiteren Angaben“; leer, wenn dort nichts steht. */
export function extraSummary(s: MaskState): string {
  const taxes = s.taxes.filter((t) => t.tax.trim() !== "" || t.net.trim() !== "").map((t) => `${t.rate.trim().replace(/,00$/, "")} % Steuer ${t.tax.trim()}`);
  const iban = s.iban.replace(/\s+/g, "");
  return [
    s.currency.trim() === "EUR" ? null : `Währung ${s.currency.trim()}`,
    s.dueDate === "" ? null : `Fällig ${s.dueDate.split("-").reverse().join(".")}`,
    s.supplierVatId.trim() === "" ? null : `USt-IdNr. ${s.supplierVatId.trim()}`,
    s.net.trim() === "" ? null : `Netto ${s.net.trim()}`,
    ...(taxes.length > 0 ? taxes : [s.tax.trim() === "" ? null : `Steuer ${s.tax.trim()}`]),
    iban === "" ? null : `IBAN ${iban.slice(0, 4)} … ${iban.slice(-4)}${s.ibanConfirmed ? "" : " (unbestätigt)"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const same = (a: string, b: string): boolean => a.trim() === b.trim();

/** Felder, die noch dem Vorschlag entsprechen. Wer ein Feld ändert, verliert dessen Marke. */
export function activeMarks(current: MaskState, initial: MaskInitial): Partial<Record<MaskField, ExtractionOrigin>> {
  const out: Partial<Record<MaskField, ExtractionOrigin>> = {};
  for (const [field, origin] of Object.entries(initial.origins) as [MaskField, ExtractionOrigin][]) {
    const a = current[field];
    const b = initial.state[field];
    const unchanged =
      field === "taxes"
        ? JSON.stringify(a) === JSON.stringify(b)
        : field === "iban"
          ? normalizeIban(String(a)) === normalizeIban(String(b))
          : same(String(a), String(b));
    if (unchanged) out[field] = origin;
  }
  return out;
}

/** Bei eigener Eingabe der IBAN ist sie automatisch abgeglichen; die unveränderte Vorschlags-IBAN bleibt unbestätigt. */
export function ibanConfirmedAfterEdit(newIban: string, initial: MaskInitial): boolean {
  const v = normalizeIban(newIban);
  if (v === "") return false;
  const sug = initial.origins.iban !== undefined ? normalizeIban(initial.state.iban) : null;
  return sug === null || v !== sug;
}

export type MaskResult = { ok: true; manual: Record<string, unknown> } | { ok: false; error: string };

function cents(label: string, v: string): { ok: true; value: number } | { ok: false; error: string } {
  const c = parseDecimalInput(v, 2);
  if (c === null || c < 0) return { ok: false, error: `${label}: Bitte einen Betrag als Zahl angeben, z. B. 119,00.` };
  return { ok: true, value: c };
}

/** Eingaben der Maske als Kopfdaten von Hand (vor der Prüfung durch Schema und Bearbeitung). */
export function maskToManual(s: MaskState): MaskResult {
  const m: Record<string, unknown> = {};
  m.supplierName = s.supplierName.trim();
  m.issueDate = s.issueDate;
  const gross = cents("Bruttobetrag", s.gross);
  if (!gross.ok) return gross;
  m.grossCents = gross.value;
  m.currency = s.currency.trim().toUpperCase();
  if (s.number.trim() !== "") m.number = s.number.trim();
  if (s.dueDate !== "") m.dueDate = s.dueDate;
  const vat = s.supplierVatId.replace(/\s+/g, "").toUpperCase();
  if (vat !== "") m.supplierVatId = vat;
  if (s.net.trim() !== "") {
    const r = cents("Netto", s.net);
    if (!r.ok) return r;
    m.netCents = r.value;
  }
  if (s.tax.trim() !== "") {
    const r = cents("Steuer", s.tax);
    if (!r.ok) return r;
    m.taxCents = r.value;
  }
  const rows = s.taxes.filter((t) => t.rate.trim() !== "" || t.net.trim() !== "" || t.tax.trim() !== "");
  if (rows.length > MAX_MASK_TAX_ROWS) return { ok: false, error: `Höchstens ${MAX_MASK_TAX_ROWS} Steuersätze.` };
  if (rows.length > 0) {
    const taxes: { rateBasisPoints: number; netCents: number; taxCents: number }[] = [];
    for (const [i, t] of rows.entries()) {
      const rate = parseDecimalInput(t.rate, 2);
      if (rate === null || rate < 0 || rate > 10_000) return { ok: false, error: `Steuersatz ${i + 1}: Bitte den Satz in Prozent angeben, z. B. 19.` };
      const net = cents(`Steuersatz ${i + 1} Netto`, t.net);
      if (!net.ok) return net;
      const tax = cents(`Steuersatz ${i + 1} Steuer`, t.tax);
      if (!tax.ok) return tax;
      taxes.push({ rateBasisPoints: rate, netCents: net.value, taxCents: tax.value });
    }
    m.taxes = taxes;
  }
  if (s.iban.trim() !== "") {
    const iban = normalizeIban(s.iban);
    if (!isValidIban(iban)) return { ok: false, error: "Die IBAN ist ungültig (Prüfziffer)." };
    m.iban = iban;
    m.ibanConfirmed = s.ibanConfirmed;
  }
  return { ok: true, manual: m };
}
