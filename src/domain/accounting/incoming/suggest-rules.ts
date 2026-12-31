/**
 * Kontierungsvorschlag für Eingangsbelege (rein, ohne Datenbank). Ein Vorschlag wird nie ohne Speichern übernommen;
 * alle Zeilen tragen `source: "SUGGESTION"`.
 *
 * Rangfolge:
 * 0. Feste Vorgabe „immer so“: Kategorie für alle Sätze, Steuerschlüssel nur beim passenden Satz.
 * 1. Gelernte Kontierung desselben Lieferanten (`learn.ts`): Kategorie + Steuerschlüssel je Satz (Satz, den der Beleg ausweist).
 *    § 13b und ig. Erwerb des Belegs gehen vor: Sprechen Steuerkategorie AE/K oder 0 % eines Lieferanten im Ausland dafür,
 *    bleibt von der Historie nur die Kategorie. Ausnahme: 0 % eines EU-Lieferanten ohne Steuerkategorie sagt nicht, ob Ware
 *    oder Dienstleistung; war bisher alles ig. Erwerb (`onlyAcquisitions`), bleibt es dabei. Bei `categoryOnly` (nur gleicher Name, gleiche Wörter) kommt der
 *    Steuerschlüssel nie aus der Historie.
 * 2. Steueraufteilung aus E-Rechnung bzw. Auslesen je Satz: 19 -> VST19, 7 -> VST7, 0 -> VST0; E-Rechnung Kategorie AE ->
 *    RC13B_EU bei USt-IdNr. eines anderen EU-Staats, sonst RC13B_OTHER; K -> IGE19 (IGE7 nur bei Satz 7). Kategorie dabei
 *    immer `SONSTIGER_AUFWAND` (keine Branchen-Kategorie raten).
 *    Ohne Steuerkategorie (ausgelesenes PDF, Erfassung von Hand) weist ein Satz von 0 % bei einem Lieferanten im Ausland auf
 *    § 13b hin (EU -> RC13B_EU, Drittland -> RC13B_OTHER); ein fremder Steuersatz eines Lieferanten im Ausland ist keine
 *    deutsche Vorsteuer -> NO_VST über das Brutto.
 * 3. Ohne Daten: eine Zeile über das Brutto mit VST19 zurückgerechnet, bei einem Lieferanten im Ausland § 13b.
 * Beleg eines ausländischen Anbieters (`foreignSupplier`) ohne Historie und ohne ausländische USt-IdNr.: nur ausgewiesene Steuer
 * über 0 wird vorgeschlagen; Regel 3 und Satz 0 ohne Steuerkategorie entfallen, weil offen ist, welcher § 13b-Schlüssel gilt.
 * Kleinunternehmer: VST19/VST7 werden zu VST_NICHT_ABZ/VST_NICHT_ABZ7, EUST zu NO_VST (kein Abzug, § 19 UStG).
 * Bewirtung (`BEWIRTUNG_ABZ`) wird in 70 % abzugsfähig / 30 % nicht abzugsfähig geteilt, Summen exakt.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import { TAX_TOLERANCE_CENTS } from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import { EU_VAT_PREFIXES } from "@/lib/tax";
import { taxCodeByValue, type TaxCode, type TaxCodeValue } from "@/domain/accounting/tax-code/codes";
import { INCOMING_CATEGORY_DIRECTIONS, isSelfAssessed } from "@/domain/accounting/posting/incoming";

export const FALLBACK_CATEGORY_KEY = "SONSTIGER_AUFWAND";
export const ENTERTAINMENT_KEY = "BEWIRTUNG_ABZ";
export const ENTERTAINMENT_NON_DEDUCTIBLE_KEY = "BEWIRTUNG_NICHT_ABZ";
/** Abzugsfähiger Anteil der Bewirtung (§ 4 Abs. 5 Satz 1 Nr. 2 EStG) in Basispunkten. */
export const ENTERTAINMENT_DEDUCTIBLE_BASIS_POINTS = 7000;

/** Steuerzeile aus E-Rechnung oder Auslesen; `category` = Steuerkategorie der E-Rechnung (z. B. S, AE, K), sonst null. */
export interface SuggestionTaxLine {
  rateBasisPoints: number;
  netCents: number;
  taxCents: number;
  category?: string | null;
}

/** Gelernte Kontierungszeile desselben Lieferanten. */
export interface SupplierHistoryLine {
  categoryKey: string;
  taxCode: string;
  netCents: number;
  /** Wiederkehrender Buchungstext (nur Vorschlag). */
  text?: string;
}

export interface SuggestCategoryRef {
  key: string;
  direction: string;
  archived: boolean;
  /** Kategorien mit Standardschlüssel § 13b/ig. Erwerb werden nie mit einem anderen Schlüssel aus dem Beleg vorgeschlagen. */
  defaultTaxCode?: string | null;
}

export interface SuggestAllocationsInput {
  doc: { grossCents: number | null; supplierVatId: string | null };
  /** Zusammengeführtes Ausleseergebnis bzw. Steueraufteilung der E-Rechnung; null = keine Daten. */
  extraction: { taxes: readonly SuggestionTaxLine[] } | null;
  /** Gelernte Kontierung desselben Lieferanten je Satz; leer/null = keine. */
  supplierHistory: readonly SupplierHistoryLine[] | null;
  /** Gelernte Hauptkontierung (Beleg ohne Steueraufteilung); fehlt sie, zählt die Zeile mit dem größten Netto. */
  historyMain?: SupplierHistoryLine | null;
  /** Feste Vorgabe des Nutzers oder Kategorie aus Stichwörtern: gilt für alle Sätze; `taxCode` null = aus dem Beleg. */
  pinned?: { categoryKey: string; taxCode: string | null } | null;
  /** Beim selben Lieferanten bisher nur ig. Erwerb gebucht, nie § 13b (`learn.ts`). */
  onlyAcquisitions?: boolean;
  /** Schwacher Treffer (nur gleicher Name, gleiche Wörter): nur die Kategorie, nie Steuerschlüssel oder Text. */
  categoryOnly?: boolean;
  categories: readonly SuggestCategoryRef[];
  /** Beleg aus einer Belegquelle im Ausland: Umsatzsteuer nicht raten. */
  foreignSupplier?: boolean;
  /** Kleinunternehmer (§ 19 UStG): statt Vorsteuer „nicht abziehbar“, die Steuer gehört zum Aufwand. */
  smallBusiness?: boolean;
}

export interface SuggestedAllocationLine {
  categoryKey: string;
  netCents: number;
  taxCode: TaxCodeValue;
  /** Nur bei Schlüsseln mit ausgewiesener Steuer (VST19/VST7/VST_NICHT_ABZ, EUST); sonst rechnet das System. */
  taxCents?: number;
  text?: string;
  source: "SUGGESTION";
}

export interface SuggestionResult {
  lines: SuggestedAllocationLine[];
  /** Gelernte Zeile (oder die Vorgabe) hinter dem größten Teilbetrag; null = nichts Gelerntes verwendet. */
  learned: SupplierHistoryLine | "PINNED" | null;
  /**
   * Umgang mit dem Steuerschlüssel der gelernten Zeile: ig. Erwerb wie bisher, obwohl der Beleg auch § 13b bedeuten kann, oder
   * Schlüssel nach den Angaben des Belegs statt wie bisher. Fehlt, wenn es nichts zu sagen gibt.
   */
  taxNote?: "ACQUISITION_AS_BEFORE" | "TAX_FROM_DOCUMENT";
}

function isCents(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** Satz, den der Beleg für diesen Schlüssel ausweist (§ 13b, ig. Erwerb, VST0, NO_VST, EUSt: 0). */
export function invoiceRateOf(code: TaxCode): number {
  if (code.directAmount || isSelfAssessed(code)) return 0;
  return code.rateBasisPoints;
}

/** Innergemeinschaftlicher Erwerb (Erwerbssteuer, nicht § 13b). */
export const isAcquisition = (code: TaxCode): boolean => isSelfAssessed(code) && !code.reverseCharge;

/** USt-IdNr. eines anderen EU-Mitgliedstaats (nicht DE). */
export function isForeignEuVatId(vatId: string | null): boolean {
  if (vatId === null) return false;
  const prefix = vatId.replace(/\s+/g, "").toUpperCase().slice(0, 2);
  return prefix !== "DE" && EU_VAT_PREFIXES.has(prefix);
}

/** Präfixe von Lieferanten im Drittland: Großbritannien, Schweiz, Norwegen und das EU-Verfahren für Drittlandsunternehmer („EU…“). */
const THIRD_COUNTRY_PREFIXES = /^(GB|CHE|NO|EU)\d/;

/** § 13b-Schlüssel nach der USt-IdNr. eines Lieferanten im Ausland; deutsch oder unbekannt: null. */
function foreignSupplierCode(vatId: string | null): "RC13B_EU" | "RC13B_OTHER" | null {
  if (vatId === null) return null;
  if (isForeignEuVatId(vatId)) return "RC13B_EU";
  return THIRD_COUNTRY_PREFIXES.test(vatId.replace(/[^A-Za-z0-9]/g, "").toUpperCase()) ? "RC13B_OTHER" : null;
}

/** Steuerschlüssel aus einer Steuerzeile der E-Rechnung bzw. des Auslesens. */
export function taxCodeForRate(rateBasisPoints: number, category: string | null | undefined, supplierVatId: string | null): TaxCodeValue {
  const cat = (category ?? "").trim().toUpperCase();
  if (cat === "AE") return isForeignEuVatId(supplierVatId) ? "RC13B_EU" : "RC13B_OTHER";
  if (cat === "K") return rateBasisPoints === 700 ? "IGE7" : "IGE19";
  if (rateBasisPoints === 700) return "VST7";
  const foreign = foreignSupplierCode(supplierVatId);
  if (rateBasisPoints === 0) return cat === "" && foreign !== null ? foreign : "VST0";
  if (rateBasisPoints !== 1900 && foreign !== null) return "NO_VST";
  return "VST19";
}

/** Zeile aus Netto/Steuer eines Satzes für einen Schlüssel. */
function lineFor(categoryKey: string, code: TaxCode, netCents: number, taxCents: number): SuggestedAllocationLine {
  if (code.directAmount) return { categoryKey, netCents: 0, taxCode: code.code, taxCents: netCents + taxCents, source: "SUGGESTION" };
  if (isSelfAssessed(code) || code.rateBasisPoints === 0) return { categoryKey, netCents: netCents + taxCents, taxCode: code.code, source: "SUGGESTION" };
  return { categoryKey, netCents, taxCode: code.code, taxCents, source: "SUGGESTION" };
}

/** Zeile aus dem Brutto für einen Schlüssel (Steuer zurückgerechnet, Netto + Steuer = Brutto). */
function lineFromGross(categoryKey: string, code: TaxCode, grossCents: number): SuggestedAllocationLine {
  if (code.directAmount || isSelfAssessed(code) || code.rateBasisPoints === 0) return lineFor(categoryKey, code, grossCents, 0);
  const tax = mulDivRoundHalfUp(grossCents, code.rateBasisPoints, 10000 + code.rateBasisPoints);
  return lineFor(categoryKey, code, grossCents - tax, tax);
}

/**
 * Bewirtung: eine Zeile `BEWIRTUNG_ABZ` -> zwei Zeilen 70 % (`BEWIRTUNG_ABZ`) / 30 % (`BEWIRTUNG_NICHT_ABZ`), Netto und
 * Steuer exakt aufgeteilt (Rest auf den nicht abzugsfähigen Teil). Ohne angegebene Steuer wird sie vorher gerechnet, damit
 * die Summe der Teile dem Ganzen entspricht. Andere Zeilen bleiben unverändert.
 */
export function splitEntertainment<T extends { categoryKey: string; netCents: number; taxCode: string; taxCents?: number | null }>(line: T): T[] {
  if (line.categoryKey !== ENTERTAINMENT_KEY) return [line];
  const code = taxCodeByValue(line.taxCode);
  const rate = code !== null && !code.directAmount && !isSelfAssessed(code) ? code.rateBasisPoints : 0;
  const tax = line.taxCents ?? (rate > 0 ? mulDivRoundHalfUp(line.netCents, rate, 10000) : null);
  const netAbz = mulDivRoundHalfUp(line.netCents, ENTERTAINMENT_DEDUCTIBLE_BASIS_POINTS, 10000);
  const taxAbz = tax === null ? null : mulDivRoundHalfUp(tax, ENTERTAINMENT_DEDUCTIBLE_BASIS_POINTS, 10000);
  const deductible: T = { ...line, netCents: netAbz };
  const rest: T = { ...line, categoryKey: ENTERTAINMENT_NON_DEDUCTIBLE_KEY, netCents: line.netCents - netAbz };
  if (tax !== null && taxAbz !== null) {
    deductible.taxCents = taxAbz;
    rest.taxCents = tax - taxAbz;
  }
  return [deductible, rest];
}

/**
 * Hinweis „Bewirtung nicht geteilt“: steht `BEWIRTUNG_ABZ` im Beleg, muss der nicht abzugsfähige Teil (`BEWIRTUNG_NICHT_ABZ`)
 * 30 % des Bewirtungsnettos betragen (Rundung: höchstens 1 Cent je Bewirtungszeile Abweichung). Sonst wäre die Bewirtung
 * zu mehr als 70 % als Betriebsausgabe erfasst (§ 4 Abs. 5 Satz 1 Nr. 2 EStG). Nur Hinweis, kein Fehler.
 */
export function entertainmentSplitHint(lines: readonly { categoryKey: string; netCents: number }[]): "ENTERTAINMENT_UNSPLIT" | null {
  const abz = lines.filter((l) => l.categoryKey === ENTERTAINMENT_KEY);
  if (abz.length === 0) return null;
  const nicht = lines.filter((l) => l.categoryKey === ENTERTAINMENT_NON_DEDUCTIBLE_KEY);
  const a = abz.reduce((s, l) => s + l.netCents, 0);
  const b = nicht.reduce((s, l) => s + l.netCents, 0);
  const total = a + b;
  const expected = total - mulDivRoundHalfUp(total, ENTERTAINMENT_DEDUCTIBLE_BASIS_POINTS, 10000);
  return Math.abs(b - expected) <= abz.length + nicht.length ? null : "ENTERTAINMENT_UNSPLIT";
}

const WITHOUT_DEDUCTION: Partial<Record<TaxCodeValue, TaxCodeValue>> = { VST19: "VST_NICHT_ABZ", VST7: "VST_NICHT_ABZ7", EUST: "NO_VST" };

/** Schlüssel ohne Vorsteuerabzug mit gleichem Satz (Kleinunternehmer); andere Schlüssel bleiben. */
export function withoutDeduction(value: string | null): string | null {
  return value === null ? null : (WITHOUT_DEDUCTION[value as TaxCodeValue] ?? value);
}

/** Kontierungsvorschlag (siehe Kopfkommentar). Leer, wenn weder Steuerzeilen noch Brutto vorliegen. */
export function suggestAllocations(input: SuggestAllocationsInput): SuggestedAllocationLine[] {
  return suggestWithSource(input).lines;
}

interface HistoryEntry {
  line: SupplierHistoryLine;
  code: TaxCode;
}

/** Kontierungsvorschlag und ob Gelerntes darin steckt (für die Begründung). */
export function suggestWithSource(input: SuggestAllocationsInput): SuggestionResult {
  const codeFor = (value: string): TaxCode | null => {
    const effective = input.smallBusiness === true ? withoutDeduction(value) : value;
    return effective === null ? null : taxCodeByValue(effective);
  };
  const categoryOnly = input.categoryOnly === true;
  const usable = new Map(input.categories.filter((c) => !c.archived && INCOMING_CATEGORY_DIRECTIONS.has(c.direction)).map((c) => [c.key, c]));
  const entryOf = (h: SupplierHistoryLine): HistoryEntry | null => {
    const code = codeFor(h.taxCode);
    return code === null || code.side !== "IN" || !usable.has(h.categoryKey) || !isCents(h.netCents) ? null : { line: h, code };
  };

  // (0) Vorgabe, nur mit nutzbarer Kategorie.
  const pinned = input.pinned && usable.has(input.pinned.categoryKey) ? input.pinned : null;
  const pinnedCode = pinned === null || pinned.taxCode === null ? null : codeFor(pinned.taxCode);

  // (1) Lieferantenhistorie: je ausgewiesenem Satz die Zeile mit dem größten Netto (bei Gleichstand die erste).
  const history = new Map<number, HistoryEntry>();
  let historyMain = input.historyMain ? entryOf(input.historyMain) : null;
  for (const h of input.supplierHistory ?? []) {
    const entry = entryOf(h);
    if (entry === null) continue;
    const rate = invoiceRateOf(entry.code);
    const prev = history.get(rate);
    if (!prev || h.netCents > prev.line.netCents) history.set(rate, entry);
    if (input.historyMain === undefined && (historyMain === null || h.netCents > historyMain.line.netCents)) historyMain = entry;
  }

  const taxes = (input.extraction?.taxes ?? []).filter(
    (t) => isCents(t.rateBasisPoints) && t.rateBasisPoints <= 10000 && isCents(t.netCents) && isCents(t.taxCents),
  );
  const originUnclear = input.foreignSupplier === true && foreignSupplierCode(input.doc.supplierVatId) === null;

  type Choice = { categoryKey: string; code: TaxCode; learned: SuggestionResult["learned"]; text?: string; taxNote?: SuggestionResult["taxNote"] };
  /** Schlüssel aus dem Beleg mit gelernter Kategorie; eine § 13b-/Erwerbs-Kategorie passt nur zu einem solchen Schlüssel. */
  const fromDocument = (derived: TaxCode | null, categoryKey: string | null, learned: SuggestionResult["learned"]): Choice | null => {
    if (derived === null) return null;
    const std = categoryKey === null ? null : taxCodeByValue(usable.get(categoryKey)?.defaultTaxCode ?? "");
    if (categoryKey === null || (std !== null && isSelfAssessed(std) && !isSelfAssessed(derived))) return { categoryKey: FALLBACK_CATEGORY_KEY, code: derived, learned: null };
    return { categoryKey, code: derived, learned };
  };
  /** `derived`: Schlüssel aus dem Beleg (null = offen); `explicit`: Steuerkategorie AE/K der E-Rechnung; `rate`: null ohne Aufteilung. */
  const choose = (derived: TaxCode | null, entry: HistoryEntry | null, rate: number | null, explicit: boolean): Choice | null => {
    const contradicts = (code: TaxCode): boolean =>
      derived !== null && isSelfAssessed(derived) && (!isSelfAssessed(code) || code.reverseCharge !== derived.reverseCharge);
    if (pinned !== null && categoryOnly) return fromDocument(derived, pinned.categoryKey, "PINNED");
    if (pinned !== null) {
      const fits = pinnedCode !== null && (rate === null || invoiceRateOf(pinnedCode) === rate) && !(explicit && contradicts(pinnedCode));
      const code = fits ? pinnedCode : derived;
      return code === null ? null : { categoryKey: pinned.categoryKey, code, learned: "PINNED" };
    }
    if (entry === null || categoryOnly) return fromDocument(derived, entry?.line.categoryKey ?? null, entry?.line ?? null);
    const differs = rate !== null && contradicts(entry.code);
    const asBefore = differs && !explicit && derived?.code === "RC13B_EU" && input.onlyAcquisitions === true && isAcquisition(entry.code);
    if (differs && !asBefore) {
      const c = fromDocument(derived, entry.line.categoryKey, entry.line);
      return c === null ? null : { ...c, taxNote: "TAX_FROM_DOCUMENT" };
    }
    return { categoryKey: entry.line.categoryKey, code: entry.code, learned: entry.line, ...(entry.line.text !== undefined ? { text: entry.line.text } : {}), ...(asBefore ? { taxNote: "ACQUISITION_AS_BEFORE" as const } : {}) };
  };

  const out: { line: SuggestedAllocationLine; learned: SuggestionResult["learned"]; taxNote: SuggestionResult["taxNote"]; cents: number }[] = [];
  const push = (c: Choice, line: SuggestedAllocationLine): void => {
    out.push({ line: c.text !== undefined ? { ...line, text: c.text } : line, learned: c.learned, taxNote: c.taxNote, cents: line.netCents + (line.taxCents ?? 0) });
  };
  if (taxes.length > 0) {
    // (2) Steueraufteilung je Satz; Kategorie und Schlüssel aus der Historie, wenn sie den Satz (oder den Schlüssel) kennt.
    for (const t of taxes) {
      const cat = (t.category ?? "").trim().toUpperCase();
      const open = originUnclear && t.rateBasisPoints === 0 && cat === "";
      const derived = open ? null : codeFor(taxCodeForRate(t.rateBasisPoints, cat, input.doc.supplierVatId));
      if (derived === null && !open) throw new AccountingError("VALIDATION");
      const known = history.get(t.rateBasisPoints) ?? null;
      const sameCode = known === null && derived !== null ? ([...history.values()].find((h) => h.code.code === derived.code) ?? null) : known;
      const c = choose(derived, sameCode, t.rateBasisPoints, cat === "AE" || cat === "K");
      if (c !== null) push(c, lineFor(c.categoryKey, c.code, t.netCents, t.taxCents));
    }
  } else if (isCents(input.doc.grossCents) && input.doc.grossCents > 0) {
    // (3) Ohne Daten: eine Zeile Brutto mit VST19 zurückgerechnet, Lieferant im Ausland: § 13b.
    const derived = originUnclear ? null : codeFor(foreignSupplierCode(input.doc.supplierVatId) ?? "VST19");
    if (derived === null && !originUnclear) throw new AccountingError("VALIDATION");
    const c = choose(derived, historyMain, null, false);
    if (c !== null) push(c, lineFromGross(c.categoryKey, c.code, input.doc.grossCents));
  }
  const main = out.reduce<(typeof out)[number] | null>((max, l) => (l.learned !== null && (max === null || l.cents > max.cents) ? l : max), null);
  return { lines: out.flatMap((o) => splitEntertainment(o.line)), learned: main?.learned ?? null, ...(main?.taxNote !== undefined ? { taxNote: main.taxNote } : {}) };
}

/**
 * Hinweis „§ 13b fehlt“: die E-Rechnung weist die Steuerschuld des Empfängers aus (Kategorie AE), aber keine Zeile der
 * Kontierung bucht Steuer nach § 13b. Die Summe stimmt dann trotzdem (0 % Steuer im Beleg). Nur Hinweis, kein Fehler.
 */
export function reverseChargeHint(lines: readonly { taxCode: string }[], taxes: readonly SuggestionTaxLine[] | null): "REVERSE_CHARGE_MISSING" | null {
  if (lines.length === 0 || !(taxes ?? []).some((t) => (t.category ?? "").trim().toUpperCase() === "AE")) return null;
  return lines.some((l) => taxCodeByValue(l.taxCode)?.reverseCharge === true) ? null : "REVERSE_CHARGE_MISSING";
}

/** Kontierungszeile für den Vergleich mit der Steueraufteilung (Steuer = gespeicherte Steuer der Zeile). */
export interface RateSplitLine {
  netCents: number;
  taxCode: string;
  taxCents: number;
}

/**
 * Hinweis „Satzaufteilung weicht ab“: Je Satz, den der Beleg ausweist (`invoiceRateOf`), werden Netto und ausgewiesene Steuer
 * der Kontierung mit der Steueraufteilung der E-Rechnung verglichen (Netto exakt, Steuer mit `TAX_TOLERANCE_CENTS` je
 * Kontierungszeile des Satzes). § 13b/ig. Erwerb und 0 % zählen mit Steuer 0; EUSt-Zeilen stehen nicht auf der Lieferantenrechnung
 * und bleiben außen vor. Nur Hinweis, kein Fehler; ohne Steueraufteilung oder ohne Kontierung null.
 */
export function rateSplitHint(lines: readonly RateSplitLine[], taxes: readonly SuggestionTaxLine[] | null): "RATE_SPLIT_DIFFERS" | null {
  if (taxes === null || taxes.length === 0 || lines.length === 0) return null;
  const mine = new Map<number, { net: number; tax: number; count: number }>();
  for (const l of lines) {
    const code = taxCodeByValue(l.taxCode);
    if (code === null || code.side !== "IN") return "RATE_SPLIT_DIFFERS";
    if (code.directAmount) continue;
    const rate = invoiceRateOf(code);
    const shownTax = rate === 0 ? 0 : l.taxCents;
    const cur = mine.get(rate) ?? { net: 0, tax: 0, count: 0 };
    mine.set(rate, { net: cur.net + l.netCents, tax: cur.tax + shownTax, count: cur.count + 1 });
  }
  const theirs = new Map<number, { net: number; tax: number }>();
  for (const t of taxes) {
    const cur = theirs.get(t.rateBasisPoints) ?? { net: 0, tax: 0 };
    theirs.set(t.rateBasisPoints, { net: cur.net + t.netCents, tax: cur.tax + t.taxCents });
  }
  for (const rate of new Set([...mine.keys(), ...theirs.keys()])) {
    const a = mine.get(rate);
    const b = theirs.get(rate);
    if (!a || !b) return "RATE_SPLIT_DIFFERS";
    if (a.net !== b.net || Math.abs(a.tax - b.tax) > TAX_TOLERANCE_CENTS * a.count) return "RATE_SPLIT_DIFFERS";
  }
  return null;
}
