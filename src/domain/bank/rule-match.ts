/**
 * Bankregeln (rein): Abgleich eines Umsatzes mit den Bedingungen und Entscheidung über die Autobuchung (D10).
 *
 * Alle gesetzten Bedingungen gelten zugleich (UND): Richtung, eigene IBAN, Gegenkonto-IBAN (HMAC), Textteil im
 * Verwendungszweck oder Namen des Gegenübers, Betragsspanne (inklusive). Text wird normalisiert verglichen: Kleinschreibung,
 * Umlaute gefaltet (ä -> ae, ß -> ss, übrige Akzente weg), Leerraum zusammengezogen. Treffer: nach Priorität (kleiner =
 * zuerst), dann Anlage, dann Id. Inaktive und archivierte Regeln treffen nie.
 */
import { AUTO_BOOK_HARD_MAX_CENTS } from "@/domain/accounting/constants";
import { normalizeIban } from "@/lib/iban";
import type { IncomingSuggestion } from "./match-incoming";

export interface RuleForMatch {
  id: string;
  priority: number;
  createdAt: Date;
  active: boolean;
  archived: boolean;
  direction: string | null;
  /** Eigene IBAN des Bankkontos (Klartext, wie am Konto gespeichert). */
  accountIban: string | null;
  counterpartyIbanHash: string | null;
  textContains: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  categoryKey: string;
  taxCode: string | null;
  autoBook: boolean;
  autoBookMaxCents: number | null;
  autoBookEnabledAt: Date | null;
}

export interface RuleTransaction {
  direction: string;
  amountCents: number;
  currency: string;
  /** Eigene IBAN des Bankkontos des Umsatzes. */
  accountIban: string | null;
  counterpartyName: string | null;
  remittance: string;
  /** Importzeitpunkt (für `autoBookEnabledAt`). */
  importedAt: Date;
}

/** Textvergleich: klein, Umlaute gefaltet, Leerraum zusammengezogen. */
export function normalizeRuleText(s: string): string {
  return s
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function ruleMatches(tx: RuleTransaction, rule: RuleForMatch, ibanHash: string | null): boolean {
  if (!rule.active || rule.archived) return false;
  if (rule.direction !== null && rule.direction !== tx.direction) return false;
  if (rule.accountIban !== null && (tx.accountIban === null || normalizeIban(tx.accountIban) !== normalizeIban(rule.accountIban))) return false;
  if (rule.counterpartyIbanHash !== null && rule.counterpartyIbanHash !== ibanHash) return false;
  if (rule.textContains !== null) {
    const needle = normalizeRuleText(rule.textContains);
    const haystack = normalizeRuleText(`${tx.remittance} ${tx.counterpartyName ?? ""}`);
    if (needle === "" || !haystack.includes(needle)) return false;
  }
  if (rule.amountMinCents !== null && tx.amountCents < rule.amountMinCents) return false;
  if (rule.amountMaxCents !== null && tx.amountCents > rule.amountMaxCents) return false;
  return true;
}

/** Treffende Regeln, nach Priorität, dann Anlage. `ibanHash` = HMAC der Gegenkonto-IBAN des Umsatzes. */
export function matchRules(tx: RuleTransaction, rules: readonly RuleForMatch[], ibanHash: string | null): RuleForMatch[] {
  return rules
    .filter((r) => ruleMatches(tx, r, ibanHash))
    .sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const AUTO_BOOK_REJECTIONS = [
  "NO_AUTO_RULE",
  "MULTIPLE_AUTO_RULES",
  "RECEIPT_REQUIRED",
  "OVER_LIMIT",
  "BEFORE_ACTIVATION",
  "SUGGESTION_EXISTS",
  "CATEGORY_UNUSABLE",
  "PERIOD_CLOSED",
  "CURRENCY",
] as const;
export type AutoBookRejection = (typeof AUTO_BOOK_REJECTIONS)[number];

export type AutoBookDecision = { ok: true; rule: RuleForMatch } | { ok: false; reason: AutoBookRejection };

export interface AutoBookInput {
  tx: RuleTransaction;
  /** Ergebnis von `matchRules`. */
  matches: readonly RuleForMatch[];
  /** Kategorie der einzigen Autoregel: `usable` nach `bankCategoryUsable` (Richtung, ASSET, archiviert). */
  category: { usable: boolean; receiptRequired: boolean };
  /** Belegvorschläge zum Umsatz; ein Vorschlag mit Betragsgleichheit (Betrag oder Skonto) verhindert die Autobuchung. */
  suggestions: readonly Pick<IncomingSuggestion, "reasons">[];
  /**
   * Konkurriert ein Ausgangsrechnungs-Vorschlag (Rechnungsabgleich, Betrag, Skonto oder Teilbetrag gleich) mit dem Umsatz?
   * Pflichtangabe des Aufrufers: sonst würde ein Umsatz doppelt erfasst.
   */
  outgoingAmountMatch: boolean;
  periodOpen: boolean;
}

/**
 * Autobuchung nur, wenn genau eine passende Autoregel besteht und alle Prüfungen bestehen (D10). Reihenfolge der Gründe:
 * Regel, Währung, Kategorie, Belegpflicht, Obergrenze, Aktivierung, Vorschlag, Periode.
 */
export function autoBookDecision(input: AutoBookInput): AutoBookDecision {
  const autos = input.matches.filter((r) => r.autoBook);
  if (autos.length === 0) return { ok: false, reason: "NO_AUTO_RULE" };
  if (autos.length > 1) return { ok: false, reason: "MULTIPLE_AUTO_RULES" };
  const rule = autos[0]!;
  const { tx } = input;
  if (tx.currency !== "EUR") return { ok: false, reason: "CURRENCY" };
  if (!input.category.usable) return { ok: false, reason: "CATEGORY_UNUSABLE" };
  if (input.category.receiptRequired) return { ok: false, reason: "RECEIPT_REQUIRED" };
  const limit = rule.autoBookMaxCents === null ? 0 : Math.min(rule.autoBookMaxCents, AUTO_BOOK_HARD_MAX_CENTS);
  if (tx.amountCents > limit) return { ok: false, reason: "OVER_LIMIT" };
  if (rule.autoBookEnabledAt === null || tx.importedAt.getTime() < rule.autoBookEnabledAt.getTime()) return { ok: false, reason: "BEFORE_ACTIVATION" };
  if (input.outgoingAmountMatch || input.suggestions.some((s) => s.reasons.includes("AMOUNT") || s.reasons.includes("SKONTO"))) return { ok: false, reason: "SUGGESTION_EXISTS" };
  if (!input.periodOpen) return { ok: false, reason: "PERIOD_CLOSED" };
  return { ok: true, rule };
}
