/**
 * Kopfdaten einer fremden Ausgangsrechnung vorbelegen. Anders als beim Eingangsbeleg ist hier die eigene Firma der
 * Verkaeufer und der gesuchte Partner der Kunde. Quellen: Daten der E-Rechnung (massgeblich), sonst PDF-Text oder
 * Texterkennung auf diesem Server. Der Beleginhalt sind nur Daten; das Ergebnis ist ein Vorschlag, nie eine Buchung.
 */
import { z } from "zod";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import type { ParsedIncomingInvoice } from "@/schemas/incoming";
import { incomeLineSchema, type IncomeLineInput } from "@/schemas/income";
import { docTypeFromTypeCode } from "@/domain/incoming/doc-type";
import { MIN_TEXT_CHARS } from "@/domain/incoming/limits";
import { normalizeName, type ClassifiedReceipt } from "@/domain/incoming/receive";
import { rateBasisPoints } from "@/domain/incoming/extract/from-einvoice";
import { cleanLine, dateAfterLabel, extractHeader, findDate, isOwnLine, type HeuristicContext } from "@/domain/incoming/extract/heuristic";
import { recognizeText } from "@/domain/incoming/extract/ocr";
import { extractPdfJpegs } from "@/domain/incoming/extract/pdf-images";
import { extractPdfText } from "@/domain/incoming/extract/pdf-text";
import { INCOME_TAX_SCHEMES, schemeFromCategory, type IncomeTaxScheme } from "./types";

export const INCOME_HINTS = ["OWN_IS_BUYER", "SELLER_OTHER", "FOREIGN_CURRENCY", "NO_TEXT", "OCR_CHECK", "MIXED_SCHEMES", "AMOUNTS_CHECK"] as const;
export type IncomeHint = (typeof INCOME_HINTS)[number];

export const INCOME_HINT_TEXT: Readonly<Record<IncomeHint, string>> = {
  OWN_IS_BUYER: "Auf diesem Beleg bist du der Kunde. Das ist wohl eine Ausgabe und gehört in den Eingang.",
  SELLER_OTHER: "Der Verkäufer auf diesem Beleg heißt anders als deine Firma. Prüfe, ob es wirklich deine Rechnung ist.",
  FOREIGN_CURRENCY: "Der Beleg ist nicht in Euro. Trage die Beträge umgerechnet in Euro ein.",
  NO_TEXT: "Aus der Datei ließ sich nichts auslesen. Bitte trage die Angaben selbst ein.",
  OCR_CHECK: "Die Angaben stammen aus einem Bild. Vergleiche sie genau mit dem Beleg.",
  MIXED_SCHEMES: "Der Beleg enthält mehrere Steuerfälle. Lege dafür getrennte Einnahmen an.",
  AMOUNTS_CHECK: "Die Beträge waren nicht eindeutig. Bitte prüfe sie.",
};

const short = (max: number) => z.string().max(max).nullable();
export const incomeSuggestionSchema = z.object({
  source: z.enum(["EINVOICE", "PDF_TEXT", "OCR", "NONE"]),
  kind: z.enum(["INVOICE", "CREDIT_NOTE"]),
  number: short(100),
  issueDate: short(10),
  deliveryDate: short(10),
  deliveryEnd: short(10),
  dueDate: short(10),
  buyer: z.object({ name: short(200), vatId: short(30), street: short(200), postalCode: short(20), city: short(100), countryCode: short(2), email: short(200) }),
  taxScheme: z.enum(INCOME_TAX_SCHEMES).nullable(),
  lines: z.array(incomeLineSchema).max(5),
  grossCents: z.number().int().nullable(),
  currency: short(3),
  /** Nummer der korrigierten Rechnung laut E-Rechnung. */
  correctsNumber: short(100),
  hints: z.array(z.enum(INCOME_HINTS)),
});
export type IncomeSuggestion = z.infer<typeof incomeSuggestionSchema>;
type Buyer = IncomeSuggestion["buyer"];

export interface IncomeExtractContext extends HeuristicContext {
  smallBusiness: boolean;
}

const NO_BUYER: Buyer = { name: null, vatId: null, street: null, postalCode: null, city: null, countryCode: null, email: null };
const clip = (v: string | null | undefined, max: number): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t.slice(0, max);
};

export function emptySuggestion(hints: IncomeHint[]): IncomeSuggestion {
  return { source: "NONE", kind: "INVOICE", number: null, issueDate: null, deliveryDate: null, deliveryEnd: null, dueDate: null, buyer: NO_BUYER, taxScheme: null, lines: [], grossCents: null, currency: null, correctsNumber: null, hints };
}

/** Ist der Beteiligte die eigene Firma? null = nicht feststellbar. */
function isOwnParty(p: Pick<ParsedIncomingInvoice["seller"], "name" | "vatId">, ctx: HeuristicContext): boolean | null {
  const own = new Set(ctx.ownVatIds.map(normalizeVatId));
  if (p.vatId !== null && own.size > 0) return own.has(normalizeVatId(p.vatId));
  const name = normalizeName(p.name);
  if (name === null) return null;
  return ctx.ownNames.some((n) => {
    const o = normalizeName(n);
    return o !== null && (o === name || (o.length >= 5 && (name.includes(o) || o.includes(name))));
  });
}

/** Vorschlag aus den Daten der E-Rechnung; Betraege immer positiv, das Vorzeichen folgt aus der Art. */
export function suggestionFromOwnEInvoice(p: ParsedIncomingInvoice, ctx: IncomeExtractContext): IncomeSuggestion {
  const hints = new Set<IncomeHint>();
  const sellerOwn = isOwnParty(p.seller, ctx);
  if (sellerOwn === false) hints.add(isOwnParty(p.buyer, ctx) === true ? "OWN_IS_BUYER" : "SELLER_OTHER");
  if (p.currency !== null && p.currency !== "EUR") hints.add("FOREIGN_CURRENCY");
  const country = clip(p.buyer.address?.countryCode, 2)?.toUpperCase() ?? null;

  const categories = new Set(p.taxes.map((t) => t.category));
  const schemes = new Set([...categories].map((c) => (c === "E" ? (ctx.smallBusiness ? "KLEINUNTERNEHMER" : null) : schemeFromCategory(c, country))));
  if (schemes.size > 1) hints.add("MIXED_SCHEMES");
  const taxScheme = schemes.size === 1 ? ([...schemes][0] ?? null) : null;

  const lines: IncomeLineInput[] = [];
  let complete = p.taxes.length > 0 && p.taxes.length <= 5;
  for (const t of p.taxes.slice(0, 5)) {
    const bp = t.rate === null && t.taxCents === 0 ? 0 : rateBasisPoints(t.rate);
    if (bp === null || t.basisCents === null || t.taxCents === null) complete = false;
    else lines.push({ taxRate: bp / 100, netCents: Math.abs(t.basisCents), taxCents: Math.abs(t.taxCents) });
  }
  const gross = p.totals.grossCents === null ? null : Math.abs(p.totals.grossCents);
  if (!complete || (gross !== null && lines.reduce((s, l) => s + l.netCents + l.taxCents, 0) !== gross)) hints.add("AMOUNTS_CHECK");
  const vat = p.buyer.vatId === null ? null : normalizeVatId(p.buyer.vatId);
  return {
    source: "EINVOICE",
    kind: docTypeFromTypeCode(p.typeCode) === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE",
    number: clip(p.number, 100),
    issueDate: p.issueDate,
    deliveryDate: p.deliveryDate ?? p.period?.start ?? null,
    deliveryEnd: p.deliveryDate !== null ? null : (p.period?.end ?? null),
    dueDate: p.dueDate ?? p.payment.dueDate,
    buyer: {
      name: clip(p.buyer.name, 200),
      vatId: clip(vat, 30),
      street: clip(p.buyer.address?.street, 200),
      postalCode: clip(p.buyer.address?.postalCode, 20),
      city: clip(p.buyer.address?.city, 100),
      countryCode: country,
      email: clip(p.buyer.contact?.email, 200),
    },
    taxScheme,
    lines,
    grossCents: gross,
    currency: p.currency,
    correctsNumber: clip(p.precedingInvoices[0]?.number, 100),
    hints: [...hints],
  };
}

const PLZ_CITY = /^(?:([A-Z]{1,2})[-\s])?(\d{4,5})\s+(\p{L}[\p{L}\s.\-/()]{1,60})$/u;
const BUYER_LABEL = /^(?:rechnung\s+an|rechnungsempfänger|rechnungsadresse|empfänger|kunde|käufer|an|bill(?:ed)?\s+to|customer)\s*:?\s*/i;
/** Ende des Anschriftenblocks. Enger als LABEL_LIKE: Kundennamen duerfen Woerter wie „Steuerberatung“ enthalten. */
const BLOCK_STOP = /:|@|www\.|\btel\b|\biban\b|nummer\b|\bnr\b|^\d+$|^(?:rechnung|gutschrift|invoice|datum|seite|angebot|beleg|lieferschein)\b/i;
const HEAD_LINES = 45;
const VAT_ID = /(?<![A-Z0-9])((?:AT\s?U|BE\s?[01]|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)[\s.]?[0-9A-Z][0-9A-Z\s.]{6,14})(?![0-9A-Z])/g;

/** USt-IdNr. des Kunden: erste gueltige, die nicht die eigene ist. */
export function findBuyerVatId(lines: readonly string[], ownVatIds: readonly string[]): string | null {
  const own = new Set(ownVatIds.map(normalizeVatId));
  for (const l of lines) {
    for (const m of l.matchAll(VAT_ID)) {
      // Von lang nach kurz: hinter der Nummer kann Text ohne Trennung stehen.
      const parts = m[1].split(/\s+/);
      for (let n = parts.length; n > 0; n--) {
        const v = normalizeVatId(parts.slice(0, n).join(""));
        if ((v.match(/\d/g) ?? []).length >= 5 && vatIdFormatProblem(v) === null) {
          if (!own.has(v)) return v;
          break;
        }
      }
    }
  }
  return null;
}

/** Anschrift des Kunden: Block ueber einer Zeile „PLZ Ort“, der nicht zur eigenen Firma gehoert. */
export function findBuyerAddress(rawLines: readonly string[], ownNames: string[]): Pick<Buyer, "name" | "street" | "postalCode" | "city" | "countryCode"> | null {
  const head = rawLines.slice(0, HEAD_LINES);
  for (let i = 1; i < head.length; i++) {
    const plz = PLZ_CITY.exec(head[i]!);
    if (!plz) continue;
    const block: string[] = [];
    let own = false;
    for (let k = i - 1; k >= 0 && k >= i - 5; k--) {
      const line = head[k]!;
      if (isOwnLine(line, ownNames)) {
        // Absenderzeile in einer Zeile ("Eigene GmbH · Weg 1 · 12345 Ort") begrenzt den Block, sonst ist es der eigene Block.
        own = !/[·|•,]|\s-\s/.test(line);
        break;
      }
      const labelled = BUYER_LABEL.exec(line);
      if (labelled && labelled[0].length > 2) {
        const rest = line.slice(labelled[0].length).trim();
        const colon = labelled[0].includes(":");
        // Ohne Doppelpunkt und mit Text dahinter ist es ein Name („Kunde Beispiel“), kein Etikett.
        if (rest === "" || colon) {
          if (rest !== "") block.push(rest);
          break;
        }
      }
      if (BLOCK_STOP.test(line) || PLZ_CITY.test(line)) break;
      block.push(line);
    }
    if (own || block.length < 2) continue;
    const ordered = block.reverse();
    return { name: clip(ordered[0], 200), street: clip(ordered[ordered.length - 1], 200), postalCode: plz[2]!, city: clip(plz[3], 100), countryCode: plz[1] === "A" ? "AT" : plz[1]?.length === 2 ? plz[1] : null };
  }
  return null;
}

const DELIVERY_LABELS = [
  /\b(?:leistungs|liefer(?:ungs)?|lieferungs-?\s?\/?\s?(?:und|\/)?\s?leistungs)(?:datum|zeitraum|zeitpunkt)\b/i,
  /\b(?:datum|zeitraum|zeitpunkt)\s+der\s+(?:leistung|lieferung)\b/i,
  /\bdelivery\s+date\b/i,
];

function findDelivery(lines: string[]): { from: string | null; to: string | null } {
  for (const re of DELIVERY_LABELS) {
    const from = dateAfterLabel(lines, re);
    if (from === null) continue;
    const line = lines.find((l) => re.test(l) && findDate(l) !== null);
    const range = line === undefined ? null : /(\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4})\s*(?:bis|-|–)\s*(\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4})/.exec(line);
    const to = range ? findDate(range[2]!) : null;
    return { from, to: to !== null && to > from ? to : null };
  }
  return { from: null, to: null };
}

/** Steuerfall aus den Pflichthinweisen auf der Rechnung (§ 14 Abs. 4 Nr. 8, § 14a UStG). */
function schemeFromText(text: string, hasTax: boolean, smallBusiness: boolean): IncomeTaxScheme | null {
  if (hasTax) return "REGULAR";
  if (/innergemeinschaftliche\s+lieferung|intra-?community\s+supply/i.test(text)) return "IG_LIEFERUNG";
  if (/steuerschuldnerschaft\s+des\s+leistungsempf|reverse\s+charge/i.test(text)) return /\bVAT\b|innergemeinschaftliche\s+(?:sonstige\s+)?leistung/i.test(text) ? "IG_LEISTUNG" : "REVERSE_CHARGE";
  if (/ausfuhrlieferung|steuerfreie\s+ausfuhr/i.test(text)) return "AUSFUHR";
  if (/§\s?19\b|kleinunternehmer/i.test(text) || smallBusiness) return "KLEINUNTERNEHMER";
  return null;
}

/** Vorschlag aus dem Text eines Belegs (PDF-Text oder Texterkennung). */
export function suggestionFromText(rawLines: string[], ctx: IncomeExtractContext, ocr: boolean): IncomeSuggestion {
  const lines = rawLines.slice(0, 2_000).map(cleanLine).filter((l) => l !== "");
  const h = extractHeader(lines, ctx, { ocr }).suggestion;
  const text = lines.join("\n");
  const hints = new Set<IncomeHint>();
  if (ocr) hints.add("OCR_CHECK");
  if (h.currency !== null && h.currency !== "EUR") hints.add("FOREIGN_CURRENCY");
  if (ctx.ownNames.length > 0 && !lines.some((l) => isOwnLine(l, ctx.ownNames))) hints.add("SELLER_OTHER");

  const hasTax = h.taxes.some((t) => t.taxCents > 0) || (h.taxCents ?? 0) > 0;
  let lineInputs: IncomeLineInput[] = h.taxes.map((t) => ({ taxRate: t.rateBasisPoints / 100, netCents: t.netCents, taxCents: t.taxCents }));
  if (lineInputs.length === 0 && h.grossCents !== null && !hasTax) lineInputs = [{ taxRate: 0, netCents: h.grossCents, taxCents: 0 }];
  if (lineInputs.length === 0 || (h.grossCents !== null && lineInputs.reduce((s, l) => s + l.netCents + l.taxCents, 0) !== h.grossCents)) hints.add("AMOUNTS_CHECK");
  const vatId = findBuyerVatId(lines, ctx.ownVatIds);
  let taxScheme = schemeFromText(text, hasTax, ctx.smallBusiness);
  if (taxScheme === "REVERSE_CHARGE" && vatId !== null && !vatId.startsWith("DE")) taxScheme = "IG_LEISTUNG";
  const address = findBuyerAddress(lines, ctx.ownNames);
  const delivery = findDelivery(lines);
  const empty = h.number === null && h.issueDate === null && h.grossCents === null && address === null;
  if (empty) hints.add("NO_TEXT");
  return {
    source: empty ? "NONE" : ocr ? "OCR" : "PDF_TEXT",
    kind: /\b(?:rechnungskorrektur|stornorechnung|korrekturrechnung)\b/i.test(lines.slice(0, 30).join("\n")) || h.docType === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE",
    number: clip(h.number, 100),
    issueDate: h.issueDate,
    deliveryDate: delivery.from,
    deliveryEnd: delivery.to,
    dueDate: h.dueDate,
    buyer: { ...NO_BUYER, ...(address ?? { name: clip(h.supplierName, 200) }), vatId },
    taxScheme,
    lines: lineInputs.slice(0, 5),
    grossCents: h.grossCents,
    currency: h.currency,
    correctsNumber: null,
    hints: [...hints],
  };
}

/** Liest eine Belegdatei aus; `null`, wenn der Leser gerade ausgelastet ist (spaeter erneut versuchen). */
export async function extractIncomeFile(bytes: Buffer, cls: Pick<ClassifiedReceipt, "mime" | "parsed">, ctx: IncomeExtractContext): Promise<IncomeSuggestion | null> {
  if (cls.parsed !== null) return suggestionFromOwnEInvoice(cls.parsed, ctx);
  const images = async (list: { mime: "image/jpeg" | "image/png"; data: Buffer | Uint8Array }[]): Promise<IncomeSuggestion | null> => {
    const res = await recognizeText(list.map((i) => ({ mime: i.mime, data: Buffer.from(i.data) })));
    if (res.status === "UNAVAILABLE") return emptySuggestion(["NO_TEXT"]);
    if (res.status === "UNREADABLE") return res.reason === "BUSY" ? null : emptySuggestion(["NO_TEXT"]);
    const lines = res.pages.flat();
    return lines.join("").replace(/\s+/g, "").length < MIN_TEXT_CHARS ? emptySuggestion(["NO_TEXT"]) : suggestionFromText(lines, ctx, true);
  };
  if (cls.mime === "image/jpeg" || cls.mime === "image/png") return images([{ mime: cls.mime, data: bytes }]);
  if (cls.mime !== "application/pdf") return emptySuggestion(["NO_TEXT"]);
  const res = await extractPdfText(bytes);
  if (res.status === "OK") return suggestionFromText(res.pages.flat(), ctx, false);
  if (res.status === "UNREADABLE") return res.reason === "BUSY" ? null : emptySuggestion(["NO_TEXT"]);
  const pages = await extractPdfJpegs(bytes);
  if (pages.status === "UNREADABLE" && pages.reason === "BUSY") return null;
  if (pages.status !== "OK" || pages.images.length === 0) return emptySuggestion(["NO_TEXT"]);
  return images(pages.images.map((data) => ({ mime: "image/jpeg", data })));
}

export function parseIncomeSuggestion(json: string | null): IncomeSuggestion | null {
  if (json === null) return null;
  try {
    const r = incomeSuggestionSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
