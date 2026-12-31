/**
 * Belegvorschläge für Bankumsätze auf der Eingangsseite (rein, deterministisch, ohne Datenbank). Es wird nie gebucht:
 * das Ergebnis sind höchstens fünf Vorschläge, die ein Mensch bestätigt.
 *
 * Punkte: Betrag = offener Rest +50; Betrag = Rest abzüglich Skonto +40 (Frist am Buchungstag nach `skontoSchedule`; ohne
 * Skontostufen in der Zahlungsbedingung genügt ein Abschlag bis `SKONTO_SUGGEST_MAX_BP`); Belegnummer im Verwendungszweck +40;
 * IBAN-HMAC des Gegenkontos = Lieferanten-HMAC +30; Namenstoken +10; Belegdatum weiter als `RECEIPT_SUGGEST_DAYS` vom
 * Buchungstag entfernt -30. Nur Kandidaten mit positiver Punktzahl, gleiche Währung. DBIT: Rechnung/Quittung/Eigenbeleg,
 * CRDT: Gutschrift (Erstattung des Lieferanten). Reihenfolge bei Gleichstand: Belegnummer, dann Id.
 */
import { RECEIPT_SUGGEST_DAYS, SKONTO_SUGGEST_MAX_BP } from "@/domain/accounting/constants";
import { skontoSchedule, type SkontoTerm } from "@/domain/incoming/skonto";
import { berlinDateKey } from "@/lib/berlin-time";
import { findInvoiceNumbers, nameMatches } from "./match";

export type IncomingDocType = "INVOICE" | "RECEIPT" | "CREDIT_NOTE" | "OWN_RECEIPT" | "OTHER";

export interface IncomingCandidate {
  id: string;
  docType: IncomingDocType;
  number: string | null;
  supplierName: string | null;
  /** HMAC der Lieferanten-IBAN (Zahlungsdaten der Rechnung oder Zuordnungshistorie). */
  supplierIbanHash: string | null;
  currency: string;
  /** Offener Rest in Cent (Brutto abzüglich aktiver Zahlungen und Skonto), > 0. */
  openCents: number;
  /** Belegdatum; null = unbekannt (kein Abstandsabzug, keine Skontostufen). */
  issueDate: Date | null;
  skontoTerms: readonly SkontoTerm[];
  /** Mit Zahlungen: kein Skonto-Vorschlag (Skonto gilt nur für den vollen Rest, wie die Eingangsbuchung). */
  hasPayments: boolean;
}

export interface IncomingTx {
  bookingDate: Date;
  /** Betrag des Umsatzes (oder noch freier Rest), > 0. */
  amountCents: number;
  currency: string;
  direction: "DBIT" | "CRDT";
  counterpartyName: string | null;
  /** HMAC der normalisierten Gegenkonto-IBAN. */
  counterpartyIbanHash: string | null;
  remittance: string;
}

export type IncomingReason = "AMOUNT" | "SKONTO" | "NUMBER" | "IBAN" | "NAME" | "DATE_FAR";

export interface IncomingSuggestion {
  incomingInvoiceId: string;
  score: number;
  reasons: IncomingReason[];
  /** Betrag des Umsatzes, der auf den Beleg gebucht würde (bei Skonto: Rest minus Skonto; der Skonto kommt als `skontoCents` dazu). */
  paymentCents: number;
  skontoCents: number;
}

const SCORE_AMOUNT = 50;
const SCORE_SKONTO = 40;
const SCORE_NUMBER = 40;
const SCORE_IBAN = 30;
const SCORE_NAME = 10;
const PENALTY_FAR = 30;
const MAX_SUGGESTIONS = 5;
const REASON_ORDER: readonly IncomingReason[] = ["NUMBER", "IBAN", "AMOUNT", "SKONTO", "NAME", "DATE_FAR"];

function dayNumber(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000;
}

function docTypeAllowed(direction: "DBIT" | "CRDT", docType: IncomingDocType): boolean {
  if (direction === "CRDT") return docType === "CREDIT_NOTE";
  return docType === "INVOICE" || docType === "RECEIPT" || docType === "OWN_RECEIPT";
}

const issueDays = new WeakMap<Date, string>();

/** Belegtag; je Beleg nur einmal berechnet (Schluessel ist das Date-Objekt), weil jeder Umsatz jeden Beleg prueft. */
export function issueDayOf(c: Pick<IncomingCandidate, "issueDate">): string | null {
  if (c.issueDate === null) return null;
  let day = issueDays.get(c.issueDate);
  if (day === undefined) {
    day = berlinDateKey(c.issueDate);
    issueDays.set(c.issueDate, day);
  }
  return day;
}

/** Skonto-Betrag, wenn `amountCents` dem Rest minus Skonto entspricht; sonst 0. */
function skontoFor(tx: IncomingTx, c: IncomingCandidate, bookingDay: string, issueDay: string | null): number {
  if (c.openCents <= tx.amountCents) return 0;
  if (c.hasPayments) return 0;
  if (c.skontoTerms.length > 0) {
    if (issueDay === null) return 0;
    for (const s of skontoSchedule([...c.skontoTerms], issueDay, c.openCents)) {
      if (bookingDay <= s.until && s.payCents === tx.amountCents) return s.discountCents;
    }
    return 0;
  }
  const discount = c.openCents - tx.amountCents;
  return discount * 10_000 <= c.openCents * SKONTO_SUGGEST_MAX_BP ? discount : 0;
}

export function suggestIncomingForTransaction(tx: IncomingTx, candidates: readonly IncomingCandidate[], opts: { ibanHash: string | null }): IncomingSuggestion[] {
  const bookingDay = berlinDateKey(tx.bookingDate);
  const out: { s: IncomingSuggestion; number: string }[] = [];
  for (const c of candidates) {
    if (!docTypeAllowed(tx.direction, c.docType) || c.currency !== tx.currency || c.openCents <= 0 || tx.amountCents <= 0) continue;
    const issueDay = issueDayOf(c);
    const reasons = new Set<IncomingReason>();
    let score = 0;
    let skontoCents = 0;
    if (tx.amountCents === c.openCents) {
      score += SCORE_AMOUNT;
      reasons.add("AMOUNT");
    } else {
      skontoCents = skontoFor(tx, c, bookingDay, issueDay);
      if (skontoCents > 0) {
        score += SCORE_SKONTO;
        reasons.add("SKONTO");
      }
    }
    if (c.number !== null && findInvoiceNumbers(tx.remittance, [c.number]).length > 0) {
      score += SCORE_NUMBER;
      reasons.add("NUMBER");
    }
    if (opts.ibanHash !== null && c.supplierIbanHash !== null && opts.ibanHash === c.supplierIbanHash) {
      score += SCORE_IBAN;
      reasons.add("IBAN");
    }
    if (c.supplierName !== null && tx.counterpartyName !== null && nameMatches(tx.counterpartyName, c.supplierName)) {
      score += SCORE_NAME;
      reasons.add("NAME");
    }
    if (issueDay !== null && Math.abs(dayNumber(bookingDay) - dayNumber(issueDay)) > RECEIPT_SUGGEST_DAYS) {
      score -= PENALTY_FAR;
      reasons.add("DATE_FAR");
    }
    if (score <= 0) continue;
    out.push({
      s: {
        incomingInvoiceId: c.id,
        score,
        reasons: REASON_ORDER.filter((r) => reasons.has(r)),
        paymentCents: tx.amountCents,
        skontoCents,
      },
      number: c.number ?? "",
    });
  }
  out.sort((a, b) => b.s.score - a.s.score || (a.number < b.number ? -1 : a.number > b.number ? 1 : 0) || (a.s.incomingInvoiceId < b.s.incomingInvoiceId ? -1 : 1));
  return out.slice(0, MAX_SUGGESTIONS).map((x) => x.s);
}
