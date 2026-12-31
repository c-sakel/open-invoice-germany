/**
 * Lernen aus den eigenen Buchungen (rein, deterministisch, ohne Datenbank, ohne externen Dienst). Es wird nur vorgeschlagen.
 *
 * - Betrachtet werden die letzten `LEARN_BOOKINGS` Buchungen (neueste zuerst). Je Steuersatz zählt jede Buchung einmal, mit
 *   der Zeile des größten Nettos. Die häufigste Kontierung gewinnt, bei Gleichstand die neueste: eine einzelne Ausnahme
 *   prägt den Vorschlag ab der dritten Buchung nicht mehr.
 * - Bewirtung 70/30 zählt als eine Zeile `BEWIRTUNG_ABZ` (der Vorschlag teilt wieder).
 * - Text nur, wenn derselbe Text mindestens zweimal vorkommt und der einzige häufigste ist; nie bei Bewirtung (Anlass und
 *   Teilnehmer gelten nur für den einen Beleg).
 * - Zahlweg: der häufigste, bei Gleichstand der neueste.
 * - Stichwörter: nur eigene Buchungen, nur Wörter, die in mindestens zwei Buchungen immer dieselbe Kategorie hatten; zeigen
 *   mehrere Wörter auf verschiedene Kategorien, gibt es keinen Vorschlag.
 */
import type { SupplierKeyKind } from "@/domain/incoming/supplier-keys";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { isSelfAssessed } from "@/domain/accounting/posting/incoming";
import { ENTERTAINMENT_KEY, ENTERTAINMENT_NON_DEDUCTIBLE_KEY, FALLBACK_CATEGORY_KEY, invoiceRateOf, isAcquisition, withoutDeduction, type SuggestionResult, type SupplierHistoryLine } from "./suggest-rules";

/** So viele Buchungen zählen für den Vorschlag. */
export const LEARN_BOOKINGS = 5;
const MIN_KEYWORD_BOOKINGS = 2;
const MIN_WORD_LENGTH = 4;

export type PaymentMethod = "OPEN" | "BANK" | "CASH" | "PRIVATE";

export interface LearnedPayment {
  method: PaymentMethod;
  /** Konto der früheren Zahlung; null bei OPEN. */
  accountNumber: number | null;
}

export interface LearnBookingLine {
  categoryKey: string;
  taxCode: string;
  netCents: number;
  text: string | null;
}

export interface LearnBooking {
  lines: readonly LearnBookingLine[];
  payment: LearnedPayment | null;
}

export interface LearnedLine extends SupplierHistoryLine {
  /** Buchungen mit dieser Kontierung. */
  count: number;
  /** Buchungen, die für diesen Steuersatz zählten. */
  total: number;
}

export interface LearnedPostings {
  /** Gewinner je Steuersatz. */
  lines: LearnedLine[];
  /** Gewinner über alle Sätze (Beleg ohne Steueraufteilung); null ohne verwertbare Buchung. */
  main: LearnedLine | null;
}

/** Häufigster Wert, bei Gleichstand der zuerst genannte (neueste zuerst übergeben). */
export function mostFrequent<T>(items: readonly T[], keyOf: (item: T) => string): { item: T; count: number; tied: boolean } | null {
  const groups = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const g = groups.get(keyOf(item));
    if (g) g.count += 1;
    else groups.set(keyOf(item), { item, count: 1 });
  }
  let best: { item: T; count: number } | null = null;
  for (const g of groups.values()) if (best === null || g.count > best.count) best = g;
  if (best === null) return null;
  const { count } = best;
  return { ...best, tied: [...groups.values()].filter((g) => g.count === count).length > 1 };
}

/** Gleiche Kategorie und gleicher Schlüssel zusammengefasst; Bewirtung 70/30 als eine Zeile. */
export function mergedLines(lines: readonly LearnBookingLine[]): LearnBookingLine[] {
  const deductible = new Set(lines.filter((l) => l.categoryKey === ENTERTAINMENT_KEY).map((l) => l.taxCode));
  const out = new Map<string, LearnBookingLine>();
  for (const l of lines) {
    const categoryKey = l.categoryKey === ENTERTAINMENT_NON_DEDUCTIBLE_KEY && deductible.has(l.taxCode) ? ENTERTAINMENT_KEY : l.categoryKey;
    const key = `${categoryKey}|${l.taxCode}`;
    const cur = out.get(key);
    if (cur) {
      cur.netCents += l.netCents;
      cur.text ??= l.text;
    } else out.set(key, { ...l, categoryKey });
  }
  return [...out.values()];
}

const largest = (lines: readonly LearnBookingLine[]): LearnBookingLine | null =>
  lines.reduce<LearnBookingLine | null>((max, l) => (max === null || l.netCents > max.netCents ? l : max), null);

function winner(votes: readonly LearnBookingLine[]): LearnedLine | null {
  const best = mostFrequent(votes, (v) => `${v.categoryKey}|${v.taxCode}`);
  if (best === null) return null;
  const { categoryKey, taxCode, netCents } = best.item;
  const texts = votes.flatMap((v) => (v.categoryKey === categoryKey && v.taxCode === taxCode && v.text !== null && v.text.trim() !== "" ? [v.text.trim()] : []));
  const text = categoryKey === ENTERTAINMENT_KEY ? null : mostFrequent(texts, (t) => t);
  return {
    categoryKey,
    taxCode,
    netCents,
    count: best.count,
    total: votes.length,
    ...(text !== null && text.count >= 2 && !text.tied ? { text: text.item } : {}),
  };
}

/** Kontierung aus den letzten Buchungen (neueste zuerst). `usable`: nicht archivierte Kategorien der Eingangsseite. */
export function learnPostings(bookings: readonly LearnBooking[], usable: ReadonlySet<string>, smallBusiness: boolean): LearnedPostings {
  const byRate = new Map<number, LearnBookingLine[]>();
  const mains: LearnBookingLine[] = [];
  for (const b of bookings.slice(0, LEARN_BOOKINGS)) {
    const rates = new Map<number, LearnBookingLine[]>();
    for (const l of mergedLines(b.lines)) {
      const taxCode = smallBusiness ? withoutDeduction(l.taxCode) : l.taxCode;
      const code = taxCode === null ? null : taxCodeByValue(taxCode);
      if (code === null || code.side !== "IN" || !usable.has(l.categoryKey)) continue;
      const rate = invoiceRateOf(code);
      rates.set(rate, [...(rates.get(rate) ?? []), { ...l, taxCode: code.code }]);
    }
    for (const [rate, lines] of rates) byRate.set(rate, [...(byRate.get(rate) ?? []), largest(lines)!]);
    const main = largest([...rates.values()].flat());
    if (main !== null) mains.push(main);
  }
  return { lines: [...byRate.values()].map((votes) => winner(votes)!), main: winner(mains) };
}

/** In den letzten Buchungen ig. Erwerb und keine einzige Zeile nach § 13b: Der Lieferant liefert Ware. */
export function onlyAcquisitions(bookings: readonly LearnBooking[]): boolean {
  const codes = bookings.slice(0, LEARN_BOOKINGS).flatMap((b) => b.lines.map((l) => taxCodeByValue(l.taxCode))).filter((c) => c !== null && isSelfAssessed(c));
  return codes.length > 0 && codes.every((c) => c !== null && isAcquisition(c));
}

/** Häufigster Zahlweg der letzten Buchungen, bei Gleichstand der neueste. */
export function learnPayment(bookings: readonly LearnBooking[]): LearnedPayment | null {
  const payments = bookings.slice(0, LEARN_BOOKINGS).flatMap((b) => (b.payment === null ? [] : [b.payment]));
  return mostFrequent(payments, (p) => `${p.method}|${p.accountNumber ?? ""}`)?.item ?? null;
}

/** Wörter ohne Aussage zur Kategorie. */
const STOP_WORDS = new Set(
  ("rechnung rechnungen monat monatlich jahr jährlich januar februar märz april juni juli august september oktober november dezember zeitraum leistung leistungen leistungszeitraum " +
    "stück stunde stunden pauschal pauschale gebühr gebühren grundgebühr position artikel nummer menge einheit preis netto brutto gesamt summe rabatt versand versandkosten lieferung " +
    "diverse sonstige sonstiges eine einer eines einem oder nach vom sowie inkl inklusive laut gemäß über unter this that with from invoice month monthly year service services fee item product").split(" "),
);

/** Aussagekräftige Wörter (nur Buchstaben, ab vier Zeichen, klein, ohne Füllwörter). */
export function keywordsOf(texts: readonly (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    for (const w of (t ?? "").toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(w)) out.add(w);
  }
  return out;
}

export interface KeywordBooking {
  /** Einzige Kategorie der Buchung (Bewirtung zusammengefasst). */
  categoryKey: string;
  words: ReadonlySet<string>;
}

/** Kategorie aus gleichen Wörtern in eigenen Buchungen; null, wenn nicht eindeutig. */
export function keywordCategory(words: ReadonlySet<string>, bookings: readonly KeywordBooking[], usable: ReadonlySet<string>): { categoryKey: string; words: string[] } | null {
  const hits = new Map<string, string[]>();
  for (const w of [...words].sort()) {
    const having = bookings.filter((b) => b.words.has(w));
    const categories = new Set(having.map((b) => b.categoryKey));
    if (having.length < MIN_KEYWORD_BOOKINGS || categories.size !== 1) continue;
    const category = having[0]!.categoryKey;
    hits.set(category, [...(hits.get(category) ?? []), w]);
  }
  const [only] = hits;
  if (hits.size !== 1 || only === undefined || only[0] === FALLBACK_CATEGORY_KEY || !usable.has(only[0])) return null;
  return { categoryKey: only[0], words: only[1] };
}

/** Woran der Vorschlag festgemacht ist. */
export type SuggestionBasis =
  | { type: "PINNED"; kind: SupplierKeyKind }
  | { type: "HISTORY"; kind: SupplierKeyKind; count: number; total: number; taxNote?: SuggestionResult["taxNote"] }
  | { type: "KEYWORDS"; words: readonly string[] };

const lastDocuments = (count: number, total: number): string =>
  count < total ? `wie bei ${count} der letzten ${total} Belege` : count === 1 ? "wie beim letzten Beleg" : `wie bei den letzten ${count} Belegen`;

const TAX_NOTES: Record<NonNullable<SuggestionResult["taxNote"]>, string> = {
  ACQUISITION_AS_BEFORE: "; innergemeinschaftlicher Erwerb wie bisher, bei einer Dienstleistung § 13b wählen",
  TAX_FROM_DOCUMENT: "; Steuer nach den Angaben des Belegs",
};

/** Begründung für die Oberfläche, REST und MCP. */
export function reasonText(b: SuggestionBasis): string {
  if (b.type === "KEYWORDS") return `gleiche Wörter wie in früheren Buchungen (${b.words.slice(0, 3).join(", ")}), bitte prüfen`;
  if (b.kind === "NAME") return b.type === "PINNED" ? "feste Vorgabe, gleicher Name, bitte prüfen" : "gleicher Name, bitte prüfen";
  if (b.type === "PINNED") return "feste Vorgabe für diesen Lieferanten";
  const note = b.taxNote === undefined ? "" : TAX_NOTES[b.taxNote];
  return b.kind === "IBAN" ? `gleiche IBAN, ${lastDocuments(b.count, b.total)}${note}` : `${lastDocuments(b.count, b.total)} dieses Lieferanten${note}`;
}
