/**
 * Zuordnungsvorschlaege fuer Bankumsaetze. Rein und deterministisch, ohne Datenbankzugriff.
 * Es wird nie gebucht: das Ergebnis sind nur Vorschlaege, die ein Mensch bestaetigt.
 */
import { detectSkonto, type SkontoTerm } from "@/lib/pricing/skonto";
import { adapterFor } from "@/lib/payment/registry";
import { ONLINE_PROVIDERS } from "@/lib/payment/types";

export interface OpenInvoiceForMatch {
  id: string;
  number: string;
  /** Bestellnummer des Kunden oder des Shops (BT-13), falls an der Rechnung eingetragen. */
  orderNumber?: string | null;
  customerId: string;
  customerName: string;
  currency: string;
  /** Offener Rest in Cent, immer > 0. */
  openCents: number;
  issueDate: Date;
  dueDate: Date | null;
  skontoTerms: SkontoTerm[];
  /** HMAC der Mandats-IBAN des Kunden, falls hinterlegt. */
  mandateIbanHash: string | null;
}

export interface MatchTransaction {
  bookingDate: Date;
  amountCents: number;
  allocatedCents: number;
  currency: string;
  direction: string;
  counterpartyName: string | null;
  /** HMAC der normalisierten Gegenkonto-IBAN (nie Klartext). */
  counterpartyIbanHash: string | null;
  remittance: string;
  endToEndId: string | null;
  /** Rueckbuchung/Rueckgabe: nie ein Zahlungsvorschlag, nur Hinweis auf die betroffene Rechnung. */
  isReturn?: boolean;
}

export interface MatchContext {
  invoices: OpenInvoiceForMatch[];
  /** ibanHash -> customerId */
  hints: Map<string, string>;
}

export type SuggestionReason = "NUMBER" | "NUMBER_DIGITS" | "ORDER_NUMBER" | "AMOUNT" | "SKONTO" | "IBAN_HINT" | "MANDATE_IBAN" | "NAME" | "SPLIT";

export interface Suggestion {
  allocations: Array<{ invoiceId: string; number: string; amountCents: number; applySkonto: boolean }>;
  score: number;
  confidence: "SICHER" | "MOEGLICH";
  reasons: SuggestionReason[];
  restCents: number;
}

const SCORE_NUMBER = 100;
const SCORE_DIGITS = 60;
const SCORE_ORDER = 60;
const SCORE_AMOUNT = 30;
const SCORE_SKONTO = 25;
const SCORE_IBAN = 30;
const SCORE_NAME = 10;
const SCORE_SPLIT = 50;
const MIN_DIGITS = 4;
const MIN_NUMBER_LENGTH = 3;
const MAX_SPLIT = 50;
const NAME_THRESHOLD = 0.5;
const NAME_STOPWORDS = new Set(["gmbh", "mbh", "ag", "kg", "ug", "ohg", "gbr", "se", "co", "und", "e", "v", "ev", "inc", "ltd", "the"]);

const REASON_ORDER: readonly SuggestionReason[] = ["SPLIT", "NUMBER", "NUMBER_DIGITS", "ORDER_NUMBER", "AMOUNT", "SKONTO", "IBAN_HINT", "MANDATE_IBAN", "NAME"];

/** Grossbuchstaben und Ziffern, alles andere faellt weg. */
export function normalizeRef(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";

/** Volle Belegnummern im Text; ein Treffer darf im Originaltext nicht von weiteren Ziffern umschlossen sein. */
export function findInvoiceNumbers(text: string, numbers: readonly string[]): string[] {
  const upper = text.toUpperCase();
  let haystack = "";
  const origin: number[] = [];
  for (let i = 0; i < upper.length; i++) {
    const c = upper[i]!;
    if ((c >= "A" && c <= "Z") || (c >= "0" && c <= "9")) {
      haystack += c;
      origin.push(i);
    }
  }
  const found: string[] = [];
  for (const number of numbers) {
    const needle = normalizeRef(number);
    if (needle.length < MIN_NUMBER_LENGTH) continue;
    let from = 0;
    for (;;) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) break;
      const before = upper[origin[at]! - 1];
      const after = upper[origin[at + needle.length - 1]! + 1];
      if (!isDigit(before) && !isDigit(after)) {
        found.push(number);
        break;
      }
      from = at + 1;
    }
  }
  return found;
}

function digitsReference(text: string, number: string): boolean {
  const digits = number.replace(/\D/g, "");
  if (digits.length < MIN_DIGITS) return false;
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(text.toUpperCase());
}

/** Bestellnummern mit weniger als vier Zeichen, ohne Ziffer („telefonisch“) oder aus lauter gleichen Ziffern sagen nichts aus. */
export function usableOrderNumber(orderNumber: string | null | undefined): string | null {
  const raw = orderNumber?.trim() ?? "";
  const key = normalizeRef(raw);
  if (key.length < MIN_DIGITS || !/\d/.test(key) || /^(\d)\1*$/.test(key)) return null;
  return raw;
}

/**
 * Bestellnummer im Text: EXACT = steht fuer sich allein (nicht Teil eines Betrags, Datums oder laengeren Worts) und ist keine
 * blosse Jahreszahl, LOOSE = kommt nur irgendwie vor. Nur EXACT reicht fuer einen sicheren Vorschlag.
 */
export function orderNumberHit(text: string, orderNumber: string): "EXACT" | "LOOSE" | null {
  const literal = orderNumber.toUpperCase().replace(/^#/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alone = new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\p{N}[.,/:-])${literal}(?![\\p{L}\\p{N}])(?![.,/:-]\\p{N})`, "u");
  if (alone.test(text.toUpperCase()) && !/^(?:19|20)\d\d$/.test(normalizeRef(orderNumber))) return "EXACT";
  return findInvoiceNumbers(text, [orderNumber]).length > 0 ? "LOOSE" : null;
}

function nameTokens(s: string | null): Set<string> {
  if (!s) return new Set();
  const tokens = s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2 && !NAME_STOPWORDS.has(t));
  return new Set(tokens);
}

export function nameMatches(a: string | null, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.size === 0 || tb.size === 0) return false;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.min(ta.size, tb.size) >= NAME_THRESHOLD;
}

interface Candidate {
  invoice: OpenInvoiceForMatch;
  level: "NUMBER" | "NUMBER_DIGITS" | null;
  order: "EXACT" | "LOOSE" | null;
  amount: boolean;
  skonto: boolean;
  iban: "IBAN_HINT" | "MANDATE_IBAN" | null;
  name: boolean;
}

function compareDue(a: Date | null, b: Date | null): number {
  if (a && b) return a.getTime() - b.getTime();
  if (a) return -1;
  if (b) return 1;
  return 0;
}

function reasonsOf(set: Set<SuggestionReason>): SuggestionReason[] {
  return REASON_ORDER.filter((r) => set.has(r));
}

function rankKey(s: Suggestion): string {
  return s.allocations.map((a) => a.invoiceId).join(",");
}

export const PROVIDER_PAYOUT_HINT = "Auszahlung des Zahlungsanbieters \u2014 Zahlungen wurden einzeln gebucht";

/** Auszahlung eines Online-Zahlungsanbieters (Gegenpartei/Verwendungszweck): einzeln gebuchte Zahlungen, keine Rechnungsvorschlaege. */
export function providerPayoutHint(tx: Pick<MatchTransaction, "counterpartyName" | "remittance">): string | null {
  const text = `${tx.counterpartyName ?? ""} ${tx.remittance}`;
  return ONLINE_PROVIDERS.some((p) => adapterFor(p).payoutPattern.test(text)) ? PROVIDER_PAYOUT_HINT : null;
}

/**
 * Vorschlaege fuer einen Umsatz, bestes zuerst. Nur Gutschriften (CRDT) mit Restbetrag und nur offene
 * Rechnungen gleicher Waehrung. "SICHER" nur bei genau einer vollen Belegnummer mit passendem Betrag
 * (offener Rest oder Skontobetrag), bei genau einer Bestellnummer mit passendem Betrag (sie steht an genau einer offenen
 * Rechnung und der Text nennt keine andere Rechnung) oder bei einer Sammelzahlung aus lauter vollen Nummern.
 */
export function suggestMatches(tx: MatchTransaction, ctx: MatchContext, max = 5): Suggestion[] {
  const txRest = tx.amountCents - tx.allocatedCents;
  if (tx.isReturn || tx.direction !== "CRDT" || txRest <= 0 || max <= 0) return [];
  if (providerPayoutHint(tx)) return [];

  const invoices = ctx.invoices
    .filter((i) => i.currency === tx.currency && i.openCents > 0)
    .sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (invoices.length === 0) return [];

  const text = `${tx.remittance} ${tx.endToEndId ?? ""}`;
  const fullNumbers = new Set(findInvoiceNumbers(text, invoices.map((i) => i.number)));
  const hintCustomer = tx.counterpartyIbanHash ? ctx.hints.get(tx.counterpartyIbanHash) : undefined;

  const orderUses = new Map<string, number>();
  for (const i of invoices) {
    const key = usableOrderNumber(i.orderNumber);
    if (key) orderUses.set(normalizeRef(key), (orderUses.get(normalizeRef(key)) ?? 0) + 1);
  }

  const candidates: Candidate[] = [];
  for (const invoice of invoices) {
    const orderNumber = usableOrderNumber(invoice.orderNumber);
    const order = orderNumber ? orderNumberHit(text, orderNumber) : null;
    const level = fullNumbers.has(invoice.number) ? "NUMBER" : digitsReference(text, invoice.number) ? "NUMBER_DIGITS" : null;
    const amount = txRest === invoice.openCents;
    const skonto = !amount && detectSkonto(invoice.skontoTerms, tx.bookingDate, txRest, invoice.openCents) !== null;
    let iban: Candidate["iban"] = null;
    if (hintCustomer !== undefined && hintCustomer === invoice.customerId) iban = "IBAN_HINT";
    else if (tx.counterpartyIbanHash && invoice.mandateIbanHash === tx.counterpartyIbanHash) iban = "MANDATE_IBAN";
    const name = nameMatches(tx.counterpartyName, invoice.customerName);
    if (level === null && order === null && !((amount || skonto) && (iban !== null || name))) continue;
    candidates.push({ invoice, level, order, amount, skonto, iban, name });
  }

  const result: Suggestion[] = [];
  const fullCount = candidates.filter((c) => c.level === "NUMBER").length;
  const numberedCount = candidates.filter((c) => c.level !== null).length;
  const orderCount = candidates.filter((c) => c.order !== null).length;

  for (const c of candidates) {
    const reasons = new Set<SuggestionReason>();
    let score = 0;
    if (c.level === "NUMBER") {
      reasons.add("NUMBER");
      score += SCORE_NUMBER;
    } else if (c.level === "NUMBER_DIGITS") {
      reasons.add("NUMBER_DIGITS");
      score += SCORE_DIGITS;
    }
    if (c.order) {
      reasons.add("ORDER_NUMBER");
      // Neben der Rechnungsnummer ist die Bestellnummer nur ein weiterer Grund, kein eigener Treffer.
      if (c.level === null) score += SCORE_ORDER;
    }
    if (c.amount) {
      reasons.add("AMOUNT");
      score += SCORE_AMOUNT;
    } else if (c.skonto) {
      reasons.add("SKONTO");
      score += SCORE_SKONTO;
    }
    if (c.iban) {
      reasons.add(c.iban);
      score += SCORE_IBAN;
    }
    if (c.name) {
      reasons.add("NAME");
      score += SCORE_NAME;
    }
    const amountCents = Math.min(c.invoice.openCents, txRest);
    const byNumber = c.level === "NUMBER" && fullCount === 1;
    const byOrder = c.order === "EXACT" && orderCount === 1 && orderUses.get(normalizeRef(c.invoice.orderNumber!)) === 1 && numberedCount === (c.level === null ? 0 : 1);
    const sure = (byNumber || byOrder) && (c.amount || c.skonto);
    result.push({
      allocations: [{ invoiceId: c.invoice.id, number: c.invoice.number, amountCents, applySkonto: c.skonto }],
      score,
      confidence: sure ? "SICHER" : "MOEGLICH",
      reasons: reasonsOf(reasons),
      restCents: txRest - amountCents,
    });
  }

  const split = buildSplit(candidates, txRest);
  if (split) result.push(split);

  return result
    .sort(
      (a, b) =>
        b.score - a.score ||
        compareDue(dueOf(a, invoices), dueOf(b, invoices)) ||
        (a.allocations[0]!.number < b.allocations[0]!.number ? -1 : a.allocations[0]!.number > b.allocations[0]!.number ? 1 : 0) ||
        (rankKey(a) < rankKey(b) ? -1 : rankKey(a) > rankKey(b) ? 1 : 0),
    )
    .slice(0, max);
}

function dueOf(s: Suggestion, invoices: readonly OpenInvoiceForMatch[]): Date | null {
  const first = s.allocations[0];
  return invoices.find((i) => i.id === first?.invoiceId)?.dueDate ?? null;
}

/** Sammelzahlung: mehrere Nummern im Text, deren offene Reste zusammen den Umsatzrest ergeben. */
function buildSplit(candidates: readonly Candidate[], txRest: number): Suggestion | null {
  const sum = (cs: readonly Candidate[]): number => cs.reduce((s, c) => s + c.invoice.openCents, 0);
  const full = candidates.filter((c) => c.level === "NUMBER");
  const numbered = candidates.filter((c) => c.level !== null);
  let members: Candidate[] | null = null;
  let sure = false;
  if (full.length >= 2 && full.length <= MAX_SPLIT && sum(full) === txRest) {
    members = full;
    sure = true;
  } else if (numbered.length >= 2 && numbered.length <= MAX_SPLIT && sum(numbered) === txRest) {
    members = numbered;
  }
  if (!members) return null;
  const reasons = new Set<SuggestionReason>(["SPLIT"]);
  let score = SCORE_SPLIT;
  for (const m of members) {
    score += m.level === "NUMBER" ? SCORE_NUMBER / members.length : SCORE_DIGITS / members.length;
    reasons.add(m.level === "NUMBER" ? "NUMBER" : "NUMBER_DIGITS");
    if (m.iban) reasons.add(m.iban);
    if (m.name) reasons.add("NAME");
  }
  if (sure) reasons.delete("NUMBER_DIGITS");
  return {
    allocations: members.map((m) => ({ invoiceId: m.invoice.id, number: m.invoice.number, amountCents: m.invoice.openCents, applySkonto: false })),
    score: Math.round(score),
    confidence: sure ? "SICHER" : "MOEGLICH",
    reasons: reasonsOf(reasons),
    restCents: 0,
  };
}

export interface PaidInvoiceForMatch {
  id: string;
  number: string;
  currency: string;
}

export interface ReturnHint {
  invoiceId: string;
  number: string;
}

/**
 * Hinweis fuer eine Rueckbuchung: bereits (teil-)bezahlte Rechnungen gleicher Waehrung, deren volle Nummer
 * im Verwendungszweck steht. Es wird nie gebucht; ein Mensch entscheidet ueber die Rueckabwicklung.
 */
export function returnHints(tx: Pick<MatchTransaction, "remittance" | "endToEndId" | "currency">, paid: readonly PaidInvoiceForMatch[], max = 5): ReturnHint[] {
  const sameCurrency = paid.filter((i) => i.currency === tx.currency);
  const found = new Set(findInvoiceNumbers(`${tx.remittance} ${tx.endToEndId ?? ""}`, sameCurrency.map((i) => i.number)));
  return sameCurrency
    .filter((i) => found.has(i.number))
    .sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0))
    .slice(0, max)
    .map((i) => ({ invoiceId: i.id, number: i.number }));
}
