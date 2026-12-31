/**
 * Kopfdaten aus dem Text eines Belegs (Regeln, kein Modell). Rein: Zeilen rein, Vorschlag raus.
 * Der Belegtext sind nur Daten: nichts daraus wird als Anweisung gelesen, es gibt keine Auswertung
 * ausser den festen Mustern unten. Das Ergebnis geht immer durch `checkSuggestion`.
 */
import { isValidIban, normalizeIban } from "@/lib/iban";
import type { ExtractionSuggestion } from "@/schemas/extraction";
import { isValidIsoDay } from "@/schemas/incoming";
import { findAmountsDe } from "./amount-de";
import { checkSuggestion, type PlausibilityContext, type PlausibilityResult } from "./plausibility";

export interface HeuristicContext extends PlausibilityContext {
  /** Eigene Firmennamen (Firma, Kurzname): solche Zeilen sind nie der Lieferant. */
  ownNames: string[];
}

const MAX_LINES = 2_000;
const MAX_LINE_CHARS = 300;
const HEAD_LINES = 30;

const MONTHS: Record<string, number> = {
  januar: 1, jan: 1, februar: 2, feb: 2, maerz: 3, marz: 3, "märz": 3, mrz: 3, april: 4, apr: 4, mai: 5,
  juni: 6, jun: 6, juli: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, november: 11, nov: 11, dezember: 12, dez: 12,
  january: 1, february: 2, march: 3, mar: 3, may: 5, june: 6, july: 7, october: 10, oct: 10, december: 12, dec: 12,
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function cleanLine(raw: string): string {
  return raw
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LINE_CHARS);
}

/** Erstes Datum ab `from` in der Zeile als ISO-Tag; null wenn keines (oder ungueltig). */
export function findDate(line: string, from = 0): string | null {
  const s = line.slice(from);
  const candidates: { at: number; iso: string }[] = [];
  const add = (at: number, y: number, m: number, d: number): void => {
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    if (isValidIsoDay(iso)) candidates.push({ at, iso });
  };
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/g)) {
    const yy = Number(m[3]);
    add(m.index, m[3].length === 2 ? 2000 + yy : yy, Number(m[2]), Number(m[1]));
  }
  for (const m of s.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) add(m.index, Number(m[1]), Number(m[2]), Number(m[3]));
  // JJJJ/MM/TT (2026/12/23), nie als Teil einer laengeren Nummer mit Schraegstrichen.
  for (const m of s.matchAll(/(?<![\d/])(\d{4})\/(\d{2})\/(\d{2})(?![\d/])/g)) add(m.index, Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})\.?\s+(\p{L}{3,9})\.?\s+(\d{4})(?!\d)/gu)) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon !== undefined) add(m.index, Number(m[3]), mon, Number(m[1]));
  }
  for (const m of s.matchAll(/(?<!\p{L})(\p{L}{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,\s?(\d{4})(?!\d)/gu)) {
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon !== undefined) add(m.index, Number(m[3]), mon, Number(m[2]));
  }
  candidates.sort((a, b) => a.at - b.at);
  return candidates[0]?.iso ?? null;
}

/** Datum nach dem ersten Treffer von `label` in der Zeile; sonst in der Folgezeile. */
export function dateAfterLabel(lines: string[], re: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    const same = findDate(lines[i], m.index + m[0].length);
    if (same !== null) return same;
    if (i + 1 < lines.length && lines[i].length - (m.index + m[0].length) < 3) {
      const next = findDate(lines[i + 1]);
      if (next !== null) return next;
    }
  }
  return null;
}

const NUMBER_LABEL =
  /(?:rechnungs?\s?-?\s?(?:nummer|nr)\.?|rechnung\s+nr\.?|beleg\s?-?\s?(?:nummer|nr)\.?|bon\s?-?\s?(?:nummer|nr)\.?|invoice\s+(?:no\.?|number|#))\s*[:.#]?\s*/i;
const NUMBER_VALUE = /^([A-Za-z0-9][A-Za-z0-9/_\-.]{0,38})/;

function findNumber(lines: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = NUMBER_LABEL.exec(lines[i]);
    if (!m) continue;
    let rest = lines[i].slice(m.index + m[0].length);
    if (rest === "" && i + 1 < lines.length) rest = lines[i + 1];
    const v = NUMBER_VALUE.exec(rest);
    const value = v?.[1].replace(/[.\-/]+$/, "") ?? "";
    if (value !== "" && /\d/.test(value)) return value;
  }
  return null;
}

const ISSUE_LABELS: RegExp[] = [
  /\brechnungs\s?datum\b/i,
  /\brechnung\s+vom\b/i,
  /\bbelegdatum\b/i,
  /\b(?:invoice\s+date|issue\s+date|date\s+of\s+issue|date\s+paid)\b/i,
  /\bdatum\b/i,
];
const DUE_LABEL = /(?:\bf(?:ä|ae)llig(?:keit(?:sdatum)?)?(?:\s+am)?|\bzahlbar\s+bis|\bzahlungsziel|\bdue\s+date|\bdate\s+due)\s*[:.]?\s*/i;

const GROSS_STRONG =
  /\b(?:gesamtbetrag|rechnungsbetrag|endbetrag|zahlbetrag|bruttobetrag|gesamtsumme|zu\s+zahlen(?:der)?(?:\s+betrag)?|endsumme|zahlsumme|amount\s+due|total\s+due|balance\s+due|grand\s+total)\b/i;
const GROSS_WEAK = /\b(?:summe|total|gesamt|brutto|amount\s+paid)\b/i;
const NET_LABEL = /(?:\bnetto|nettobetrag|nettosumme|zwischensumme\s+netto|\bzwischensumme\b|\bsumme\s+netto|\bgesamt\s?netto|\bsub-?total\b)/i;
const TAX_WORD = /(?:\bmwst|\bust\b|umsatzsteuer|mehrwertsteuer|\bsteuer\b)/i;
const EXCLUDE_TAX_LINE = /(?:skonto|rabatt|zinsen|discount|nachlass)/i;

function lastAmount(line: string): number | null {
  const a = findAmountsDe(line);
  return a.length === 0 ? null : a[a.length - 1];
}

function percentToBp(raw: string): number | null {
  const m = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(raw);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

const roundDiv = (a: number, b: number): number => Math.floor((a * 2 + b) / (2 * b));
const taxOf = (net: number, bp: number): number => roundDiv(net * bp, 10_000);

interface RawTax {
  bp: number;
  net: number | null;
  tax: number;
}

/** Netto/Steuer aus den Betraegen einer Steuerzeile; (Netto, Steuer[, Brutto]) muss rechnerisch zusammenpassen. */
function resolveTaxAmounts(bp: number, amounts: number[]): { net: number | null; tax: number } | null {
  const abs = amounts.map(Math.abs);
  if (abs.length === 1) return { net: null, tax: abs[0] };
  if (abs.length === 2) {
    if (Math.abs(taxOf(abs[0], bp) - abs[1]) <= 1) return { net: abs[0], tax: abs[1] };
    return null;
  }
  if (abs.length === 3) {
    for (const [n, t, g] of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 2, 0],
      [2, 1, 0],
      [1, 0, 2],
      [2, 0, 1],
    ] as const) {
      if (abs[n] + abs[t] === abs[g] && Math.abs(taxOf(abs[n], bp) - abs[t]) <= 1) return { net: abs[n], tax: abs[t] };
    }
  }
  return null;
}

const TAX_PERCENT = /(?<![\d.,])(\d{1,2}(?:[.,]\d{1,2})?)\s?%/;

/** Steuerzeile: Wort „MwSt“ o. ae. oder das Kuerzel der Steuertabelle auf dem Kassenbon („A 19,0%“, „B= 7%“, „1: 19%“) bzw. der Satz am Zeilenanfang. */
function lineLooksLikeTax(line: string): boolean {
  return TAX_WORD.test(line) || /^[A-D]\s/.test(line) || /^(?:[A-E1-4]\s?[=:)]?\s*)?\d{1,2}(?:[.,]\d{1,2})?\s?%/.test(line);
}

const LEGAL_FORM =
  /(?:\b(?:GmbH|mbH|AG|KG|OHG|GbR|UG|SE|Ltd|Inc|LLC|e\.\s?K\.|e\.\s?V\.|eG)\b|\bGmbH\s*&\s*Co\.?\s*KG\b)/;
const PLZ_LINE = /(?<!\d)\d{5}\s+\p{L}{2,}/u;
// Kurze Woerter nur am Wortanfang: „ust“ steckt auch in „Industrie“ und „August“.
export const LABEL_LIKE =
  /(?:rechnung|invoice|datum|\bseite|kunde|beleg|\bbon\b|\btel|www\.|@|\biban|\bbic\b|\bust|steuer|angebot|lieferschein|zahlung|betrag|^\d+$)/i;

function norm(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function isOwnLine(line: string, ownNames: string[]): boolean {
  const l = norm(line);
  return ownNames.some((n) => {
    const o = norm(n);
    return o.length >= 3 && l.includes(o);
  });
}

/** Beschriftung vor dem Namen ("Verkauft von Muster GmbH", "Lieferant: Muster GmbH"). */
const SUPPLIER_LABEL = /^(?:(?:verkauft|versandt|geliefert)\s+(?:von|durch)\b|sold\s+by\b|(?:verkäufer|lieferant|rechnungssteller|seller|vendor)\s*:)\s*:?\s*/i;

/** Name ohne Beschriftung davor und Anschrift-Zusaetze danach ("Muster GmbH · Musterstr. 1 · 12345 Ort"). */
function trimSupplier(line: string): string {
  let t = line.replace(SUPPLIER_LABEL, "").split(/\s[·|•]\s/)[0];
  const comma = t.indexOf(", ");
  if (comma > 0 && /\d/.test(t.slice(comma))) t = t.slice(0, comma);
  return t.trim().slice(0, 200);
}

function findSupplier(lines: string[], ownNames: string[]): string | null {
  const head = lines.slice(0, HEAD_LINES);
  const withForm = head.find((l) => LEGAL_FORM.test(l) && !isOwnLine(l, ownNames) && !/^(?:an|rechnung an|kunde)\b/i.test(l));
  if (withForm !== undefined) {
    const v = trimSupplier(withForm);
    if (v.length >= 2) return v;
  }
  const firstAddr = head.findIndex((l) => PLZ_LINE.test(l));
  const above = (firstAddr < 0 ? head.slice(0, 8) : head.slice(0, firstAddr)).slice(0, 8);
  const plain = above.find((l) => trimSupplier(l).length >= 2 && l.length <= 80 && !LABEL_LIKE.test(l) && !isOwnLine(l, ownNames) && /\p{L}/u.test(l));
  return plain === undefined ? null : trimSupplier(plain);
}

function findIban(lines: string[], ownIbans: string[]): string | null {
  const own = new Set(ownIbans.map(normalizeIban));
  for (const l of lines) {
    for (const m of l.matchAll(/(?<![A-Z0-9])DE\d{2}(?: ?\d{4}){4} ?\d{2}(?!\d)/g)) {
      const iban = normalizeIban(m[0]);
      if (isValidIban(iban) && !own.has(iban)) return iban;
    }
  }
  return null;
}

function findVatId(lines: string[], ownVatIds: string[]): string | null {
  const own = new Set(ownVatIds.map((v) => v.toUpperCase().replace(/[\s.-]+/g, "")));
  for (const l of lines) {
    for (const m of l.matchAll(/(?<![A-Z0-9])DE ?\d{9}(?!\d)/g)) {
      const id = m[0].replace(/\s/g, "");
      if (!own.has(id)) return id;
    }
  }
  return null;
}

function findCurrency(text: string): string | null {
  if (/€|\bEUR\b/.test(text)) return "EUR";
  const m = /\b(USD|CHF|GBP|DKK|SEK|NOK|PLN|CZK|HUF)\b/.exec(text);
  if (m !== null) return m[1];
  // „$“ ohne Kuerzel davor (CA$, A$ …) gilt als US-Dollar.
  if (/(?<!\p{L})(?:US)?\$/u.test(text) && !/(?!US)\p{L}{1,2}\$|\b(?:CAD|AUD|NZD|HKD|SGD)\b/u.test(text)) return "USD";
  return text.includes("£") ? "GBP" : null;
}

function findDocType(lines: string[]): ExtractionSuggestion["docType"] {
  const head = lines.slice(0, HEAD_LINES).join("\n");
  if (/\bgutschrift\b|\bcredit\s+note\b/i.test(head)) return "CREDIT_NOTE";
  if (/\bkassenbon\b|\bkassenzettel\b|\bquittung\b|\bbon-?\s?nr\b/i.test(head)) return "RECEIPT";
  if (/\brechnung\b|\binvoice\b/i.test(head)) return "INVOICE";
  if (RECEIPT_WORDS.test(lines.join("\n"))) return "RECEIPT";
  return null;
}

/** Woerter, die nur auf Kassenbons stehen; gelten nur, wenn der Kopf den Beleg nicht selbst Rechnung nennt. */
const RECEIPT_WORDS = /\b(?:r(?:ü|ue?)ckgeld|gegeben|geg\.|kassenbeleg|kartenzahlung|girocard|kassierer(?:in)?|tse[- ]?(?:signatur|transaktion))/i;

/** Kassenbons nennen das Datum oft ohne Beschriftung: Datum mit Uhrzeit in derselben Zeile, sonst das einzige Datum des Bons. */
function receiptDate(lines: string[]): string | null {
  const all = new Set<string>();
  for (const l of lines) {
    const d = findDate(l);
    if (d === null) continue;
    if (/(?<!\d)\d{1,2}:\d{2}(?!\d)/.test(l)) return d;
    all.add(d);
  }
  return all.size === 1 ? [...all][0]! : null;
}

/** Belege nur mit Betraegen in englischer Schreibweise („$1,234.50“): in die deutsche umschreiben. Mit deutschen Betraegen bleibt alles. */
function germanAmounts(lines: string[]): string[] {
  if (lines.some((l) => findAmountsDe(l).length > 0)) return lines;
  return lines.map((l) => l.replace(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,7})\.(\d{2})(?!\d|[.,]\d)/g, (_m, whole: string, cents: string) => `${whole.replace(/,/g, "")},${cents}`));
}

export interface ExtractHeaderOptions {
  /** Text aus der Texterkennung: einzelne Ziffern koennen falsch sein, Summen werden gegen die Steuertabelle geprueft. */
  ocr?: boolean;
}

export function extractHeader(rawLines: string[], ctx: HeuristicContext, opts: ExtractHeaderOptions = {}): PlausibilityResult {
  const lines = germanAmounts(rawLines.slice(0, MAX_LINES).map(cleanLine).filter((l) => l !== ""));
  const text = lines.join("\n");

  let issueDate: string | null = null;
  for (const re of ISSUE_LABELS) {
    issueDate = dateAfterLabel(lines, re);
    if (issueDate !== null) break;
  }
  const dueDate = dateAfterLabel(lines, DUE_LABEL);
  const foundType = findDocType(lines);
  if (issueDate === null && foundType === "RECEIPT") issueDate = receiptDate(lines);

  // Summen: staerkstes Bruttolabel gewinnt, dort die letzte Fundstelle (Summen stehen unten).
  let strong: number | null = null;
  let weak: number | null = null;
  let net: number | null = null;
  let subtotal: number | null = null;
  let grossLine = "";
  const grossSeen: number[] = [];
  const rawTaxes: RawTax[] = [];
  for (const line of lines) {
    // Steuertabelle mit Satz, Netto und Steuer in einer Zeile, auch wenn dort „Netto“ oder „Brutto“ steht.
    const table = TAX_PERCENT.exec(line);
    if (table && lineLooksLikeTax(line) && !EXCLUDE_TAX_LINE.test(line)) {
      const bp = percentToBp(table[1].replace(",", "."));
      const amounts = findAmountsDe(line.slice(0, table.index) + " " + line.slice(table.index + table[0].length));
      const row = bp === null || amounts.length < 2 ? null : resolveTaxAmounts(bp, amounts);
      if (bp !== null && row !== null) {
        rawTaxes.push({ bp, net: row.net, tax: row.tax });
        continue;
      }
    }
    const isNet = NET_LABEL.test(line);
    const isStrong = GROSS_STRONG.test(line);
    const isWeak = GROSS_WEAK.test(line);
    if (isNet) {
      const v = lastAmount(line);
      if (v !== null) {
        if (/netto/i.test(line)) net = Math.abs(v);
        else subtotal = Math.abs(v);
      }
      continue;
    }
    if (isStrong || isWeak) {
      const v = lastAmount(line);
      if (v !== null) {
        grossSeen.push(v);
        // „Amount due 0.00“ auf einer bezahlten Rechnung ist nicht der Rechnungsbetrag.
        if (isStrong && (v !== 0 || strong === null)) strong = v;
        else if (!isStrong) weak = v;
        if (v !== 0) grossLine = line;
      }
      continue;
    }
    const pct = TAX_PERCENT.exec(line);
    if (pct && lineLooksLikeTax(line) && !EXCLUDE_TAX_LINE.test(line)) {
      const bp = percentToBp(pct[1].replace(",", "."));
      if (bp === null) continue;
      const amounts = findAmountsDe(line.slice(0, pct.index) + " " + line.slice(pct.index + pct[0].length));
      const r = amounts.length === 0 ? null : resolveTaxAmounts(bp, amounts);
      if (r !== null) rawTaxes.push({ bp, net: r.net, tax: r.tax });
    }
  }
  const tableGross = rawTaxes.length > 0 && rawTaxes.every((t) => t.net !== null) ? rawTaxes.reduce((s, t) => s + t.net! + t.tax, 0) : null;
  let grossSigned = strong === 0 ? (weak ?? strong) : (strong ?? weak);
  // Texterkennung: stimmt eine der gelesenen Summen mit der Steuertabelle ueberein, gilt sie; ohne lesbare Summe gilt die Tabelle.
  if (opts.ocr && tableGross !== null && (grossSigned === null || grossSeen.includes(tableGross))) grossSigned = tableGross;
  // „Zwischensumme“ zaehlt als Netto, ausser sie ist schon der Gesamtbetrag (Kassenbon).
  if (net === null && subtotal !== null && !(tableGross !== null && subtotal === grossSigned)) net = subtotal;
  // Summenzeile unleserlich, aber Netto und genau eine Steuerzeile passen rechnerisch zusammen.
  if (opts.ocr && grossSigned === null && net !== null && rawTaxes.length === 1 && Math.abs(Math.round((net * rawTaxes[0].bp) / 10_000) - rawTaxes[0].tax) <= 1) {
    grossSigned = net + rawTaxes[0].tax;
  }
  const negative = grossSigned !== null && grossSigned < 0;
  const gross = grossSigned === null ? null : Math.abs(grossSigned);

  // Nettobetraege fehlender Zeilen nur ableiten, wenn eindeutig (genau ein Satz).
  if (rawTaxes.length === 1 && rawTaxes[0].net === null) {
    if (net !== null) rawTaxes[0].net = net;
    else if (gross !== null && gross >= rawTaxes[0].tax) rawTaxes[0].net = gross - rawTaxes[0].tax;
  }
  const taxes = rawTaxes
    .filter((t): t is RawTax & { net: number } => t.net !== null)
    .slice(0, 5)
    .map((t) => ({ rateBasisPoints: t.bp, netCents: t.net, taxCents: t.tax }));
  const allResolved = rawTaxes.length > 0 && taxes.length === rawTaxes.length && rawTaxes.length <= 5;
  const taxSum = allResolved ? taxes.reduce((s, t) => s + t.taxCents, 0) : null;
  let netCents = net;
  if (netCents === null && allResolved) netCents = taxes.reduce((s, t) => s + t.netCents, 0);
  let taxCents = taxSum;
  if (taxCents === null && netCents !== null && gross !== null && gross >= netCents) taxCents = gross - netCents;

  const docType = negative ? "CREDIT_NOTE" : foundType;
  const suggestion: ExtractionSuggestion = {
    supplierName: findSupplier(lines, ctx.ownNames),
    supplierVatId: findVatId(lines, ctx.ownVatIds),
    number: findNumber(lines),
    issueDate,
    dueDate,
    currency: findCurrency(grossLine) ?? findCurrency(text),
    grossCents: gross,
    netCents,
    taxCents,
    taxes: allResolved ? taxes : [],
    iban: findIban(lines, ctx.ownIbans),
    docType,
  };
  return checkSuggestion(suggestion, ctx);
}
