/**
 * Belegvorschläge für Bankumsätze auf der Eingangsseite (nur lesend): lädt Umsätze und Kandidaten der Firma und überlässt
 * die Auswahl der reinen Regel `suggestIncomingForTransaction` (`src/domain/bank/match-incoming.ts`). Es wird nie gebucht;
 * ein Mensch bestätigt den Vorschlag über die Bankzuordnung (Ziel aus `target`).
 *
 * Umsätze: nur eigene (Org-Filter), OPEN/PARTIAL, `kind` REGULAR, Rest > 0; Belastungen (DBIT) für Rechnung, Quittung und
 * Eigenbeleg, Gutschriften (CRDT) für Lieferanten-Gutschriften. Kandidaten: Belege der Firma, buchbarer Belegtyp, nicht
 * abgelehnt, keine Dublette, und entweder offen gebucht mit offenem Rest > 0 (Ziel INCOMING_PAYMENT, Skonto aus der
 * Zahlungsbedingung) oder ungebucht mit Brutto > 0 (Ziel INCOMING_PAID, nur der volle Betrag, kein Skonto).
 * Lieferanten-IBAN: Zahlungsdaten der Datei bzw. bestätigte IBAN der Erfassung von Hand, dazu die Gegenkonten aktiver
 * Zuordnungen früherer Belege desselben Lieferanten (Kontakt); verglichen wird nur der HMAC (`bankIbanHash`), nie die IBAN.
 * Nur bestätigbare Vorschläge: Belegdatum spätestens am Buchungstag des Umsatzes, INCOMING_PAID nur bei Rest ≥ Brutto
 * (Betrag = Brutto, sonst `RECEIPT_AMOUNT_MISMATCH`; Beleg in Fremdwährung: höchstens 10 % daneben, Kursdifferenz). Buchhaltung aus -> leere Vorschlagslisten (Ziele wären nicht zuordenbar).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { parseDecimalInput } from "@/lib/money";
import { parsedIncomingInvoiceSchema } from "@/schemas/incoming";
import { bankIbanHash } from "@/domain/bank/suggest";
import { issueDayOf, suggestIncomingForTransaction, type IncomingCandidate, type IncomingDocType, type IncomingSuggestion } from "@/domain/bank/match-incoming";
import { ibanOfPayment } from "@/domain/incoming/payment-check";
import { parseSkontoTerms, type SkontoTerm } from "@/domain/incoming/skonto";
import { FX_SUGGEST_MAX_BP } from "../constants";
import { skontoTermsInEur, withinFxTolerance } from "../incoming/fx-amounts";
import { ACTIVE_PAYMENT_WHERE, effectiveHeader, INCOMING_DOC_SELECT, isAccountingEnabled, loadSystemAccounts, settledCentsOf } from "../incoming/read";

export type DebitSuggestionTarget = "INCOMING_PAYMENT" | "INCOMING_PAID";

export interface DebitSuggestion extends IncomingSuggestion {
  /** Ziel der Bankzuordnung: Zahlung zum offen gebuchten Beleg bzw. Beleg sofort bezahlt buchen. */
  target: DebitSuggestionTarget;
  number: string | null;
  supplierName: string | null;
  /** Offener Rest (gebucht) bzw. Brutto (ungebucht) in Cent. */
  openCents: number;
  /** Nur bei Belegen in Fremdwährung: Originalbetrag. */
  original?: { currency: string; grossCents: number };
}

const BLOCK = 500;
const MAX_TX_IDS = 500;
const BOOKABLE_DOC_TYPES = ["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT"] as const;
const INCOMING_TARGETS = ["INCOMING_PAYMENT", "INCOMING_PAID"] as const;

const CANDIDATE_SELECT = { ...INCOMING_DOC_SELECT, paymentJson: true } as const satisfies Prisma.IncomingInvoiceSelect;
type CandidateRow = Prisma.IncomingInvoiceGetPayload<{ select: typeof CANDIDATE_SELECT }>;

interface LoadedCandidate {
  candidate: IncomingCandidate;
  target: DebitSuggestionTarget;
  /** HMAC der IBAN aus Zahlungsdaten/Erfassung; null ohne. */
  fileIbanHash: string | null;
  supplierContactId: string | null;
}

function isDocType(v: string): v is IncomingDocType {
  return v === "INVOICE" || v === "RECEIPT" || v === "CREDIT_NOTE" || v === "OWN_RECEIPT" || v === "OTHER";
}

/** Skontostufen aus der Zahlungsbedingung der E-Rechnung (Zahlungsdaten der Datei); ohne lesbare Daten keine. */
function skontoTermsOf(paymentJson: string | null): SkontoTerm[] {
  if (paymentJson === null) return [];
  try {
    const r = parsedIncomingInvoiceSchema.shape.payment.safeParse(JSON.parse(paymentJson));
    return r.success ? parseSkontoTerms(r.data.terms).terms : [];
  } catch {
    return [];
  }
}

async function loadCandidateRows(orgId: string, onlyIds?: readonly string[]): Promise<CandidateRow[]> {
  const out: CandidateRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await dbInternal.incomingInvoice.findMany({
      where: {
        orgId,
        ...(onlyIds !== undefined ? { AND: [{ id: { in: [...onlyIds] } }] } : {}),
        docType: { in: [...BOOKABLE_DOC_TYPES] },
        status: { not: "REJECTED" },
        duplicateOfId: null,
        OR: [{ bookedEntryId: null }, { bookingMode: "OPEN" }],
      },
      select: CANDIDATE_SELECT,
      orderBy: { id: "asc" },
      take: BLOCK,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    out.push(...rows);
    if (rows.length < BLOCK) break;
    cursor = rows[rows.length - 1]!.id;
  }
  return out;
}

/** Kreditorzeile je Belegbuchung (offen gebuchte Belege). */
export async function payableByEntry(orgId: string, entryIds: readonly string[], payables: number | undefined): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (payables === undefined) return out;
  for (let i = 0; i < entryIds.length; i += BLOCK) {
    const rows = await dbInternal.journalLine.findMany({
      where: { orgId, entryId: { in: entryIds.slice(i, i + BLOCK) }, accountNumber: payables },
      select: { entryId: true, amountCents: true },
    });
    for (const r of rows) out.set(r.entryId, (out.get(r.entryId) ?? 0) + r.amountCents);
  }
  return out;
}

/** Summe der aktiven Zahlungen (Betrag, Skonto, Kursdifferenz) und Anzahl je Beleg. */
async function settledByInvoice(orgId: string, ids: readonly string[]): Promise<Map<string, { cents: number; count: number }>> {
  const out = new Map<string, { cents: number; count: number }>();
  for (let i = 0; i < ids.length; i += BLOCK) {
    const rows = await dbInternal.incomingPayment.findMany({
      where: { orgId, incomingInvoiceId: { in: ids.slice(i, i + BLOCK) }, ...ACTIVE_PAYMENT_WHERE },
      select: { incomingInvoiceId: true, amountCents: true, skontoCents: true, fxDifferenceCents: true },
    });
    for (const r of rows) {
      const cur = out.get(r.incomingInvoiceId) ?? { cents: 0, count: 0 };
      out.set(r.incomingInvoiceId, { cents: cur.cents + settledCentsOf(r), count: cur.count + 1 });
    }
  }
  return out;
}

/** IBAN-HMACs der Gegenkonten aktiver Zuordnungen auf Belege, je Lieferant (Kontakt). */
async function historyHashesBySupplier(orgId: string): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const rows = await dbInternal.bankAssignment.findMany({
    where: { orgId, kind: "ASSIGN", target: { in: [...INCOMING_TARGETS] }, undoneBy: { is: null }, incomingInvoice: { is: { orgId, supplierContactId: { not: null } } } },
    select: { incomingInvoice: { select: { supplierContactId: true } }, transaction: { select: { orgId: true, counterpartyIban: true } } },
  });
  for (const r of rows) {
    const supplier = r.incomingInvoice?.supplierContactId ?? null;
    if (supplier === null || r.transaction.orgId !== orgId) continue;
    const hash = bankIbanHash(r.transaction.counterpartyIban);
    if (hash === null) continue;
    const set = out.get(supplier) ?? new Set<string>();
    set.add(hash);
    out.set(supplier, set);
  }
  return out;
}

async function loadCandidates(orgId: string, onlyIds?: readonly string[], assumeManualJson?: string): Promise<LoadedCandidate[]> {
  const rows = (await loadCandidateRows(orgId, onlyIds)).map((r) => (assumeManualJson !== undefined ? { ...r, manualJson: assumeManualJson } : r));
  const accounts = await loadSystemAccounts(dbInternal, orgId);
  const bookedRows = rows.filter((r) => r.bookedEntryId !== null);
  const payable = await payableByEntry(orgId, bookedRows.map((r) => r.bookedEntryId!), accounts.PAYABLES);
  const settled = await settledByInvoice(orgId, bookedRows.map((r) => r.id));
  const out: LoadedCandidate[] = [];
  for (const r of rows) {
    if (!isDocType(r.docType)) continue;
    const header = effectiveHeader(r);
    if (header.currency === null) continue;
    let openCents: number;
    let target: DebitSuggestionTarget;
    let skontoTerms: SkontoTerm[] = [];
    let hasPayments = true; // ungebucht: nur der volle Betrag (INCOMING_PAID ohne Skonto)
    if (r.bookedEntryId === null) {
      if (header.grossCents === null || header.grossCents <= 0) continue;
      openCents = header.grossCents;
      target = "INCOMING_PAID";
    } else {
      const base = payable.get(r.bookedEntryId);
      if (base === undefined) continue;
      const s = settled.get(r.id);
      openCents = base - (s?.cents ?? 0);
      target = "INCOMING_PAYMENT";
      hasPayments = (s?.count ?? 0) > 0;
      if (r.docType !== "CREDIT_NOTE") skontoTerms = skontoTermsInEur(skontoTermsOf(r.paymentJson), header.fx);
    }
    if (openCents <= 0) continue;
    out.push({
      candidate: {
        id: r.id,
        docType: r.docType,
        number: header.number,
        supplierName: header.supplierName,
        supplierIbanHash: null,
        currency: header.currency,
        openCents,
        issueDate: header.issueDate,
        skontoTerms,
        hasPayments,
        original: header.fx === null ? null : { currency: header.fx.currency, grossCents: header.fx.grossCents },
      },
      target,
      fileIbanHash: bankIbanHash(ibanOfPayment(r.paymentJson, r.manualJson)),
      supplierContactId: r.supplierContactId,
    });
  }
  return out;
}

/**
 * Vorschläge je Bankumsatz der Firma (höchstens fünf je Umsatz, deterministisch). Fremde oder unbekannte Umsatz-Ids fehlen
 * im Ergebnis; eigene, nicht vorschlagsfähige Umsätze erhalten eine leere Liste. `incomingInvoiceId`: nur dieser Beleg, mit
 * `assumeManualJson` so, als wären diese Angaben von Hand schon gespeichert (nur Anzeige).
 * `chosenTxId`: Umsatz, den der Mensch selbst zu diesem Beleg gebracht hat (Kursdifferenz ohne weiteren Hinweis).
 */
export async function suggestDebitMatches(orgId: string, txIds: readonly string[], options: { incomingInvoiceId?: string; chosenTxId?: string; assumeManualJson?: string } = {}): Promise<Map<string, DebitSuggestion[]>> {
  const ids = [...new Set(txIds.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64))].slice(0, MAX_TX_IDS);
  const result = new Map<string, DebitSuggestion[]>();
  if (ids.length === 0) return result;
  const txs = await dbInternal.bankTransaction.findMany({
    where: { orgId, id: { in: ids } },
    select: { id: true, bookingDate: true, amountCents: true, allocatedCents: true, currency: true, direction: true, kind: true, status: true, counterpartyName: true, counterpartyIban: true, remittance: true },
    orderBy: { id: "asc" },
  });
  for (const t of txs) result.set(t.id, []);
  const suggestable = txs.filter(
    (t) => (t.status === "OPEN" || t.status === "PARTIAL") && t.kind === "REGULAR" && (t.direction === "DBIT" || t.direction === "CRDT") && t.amountCents - t.allocatedCents > 0,
  );
  if (suggestable.length === 0 || !(await isAccountingEnabled(dbInternal, orgId))) return result;

  const candidates = await loadCandidates(orgId, options.incomingInvoiceId === undefined ? undefined : [options.incomingInvoiceId], options.assumeManualJson);
  if (candidates.length === 0) return result;
  const history = await historyHashesBySupplier(orgId);
  const byId = new Map(candidates.map((c) => [c.candidate.id, c]));

  for (const t of suggestable) {
    const direction = t.direction === "DBIT" ? "DBIT" : "CRDT";
    const ibanHash = bankIbanHash(t.counterpartyIban);
    const restCents = t.amountCents - t.allocatedCents;
    const bookingDay = berlinDateKey(t.bookingDate);
    // Nur bestätigbare Vorschläge: kein Beleg mit Datum nach dem Buchungstag, sofort bezahlt nur, wenn der Rest das Brutto deckt.
    const usable = candidates.filter(
      (c) => (issueDayOf(c.candidate) ?? "") <= bookingDay && (c.target !== "INCOMING_PAID" || restCents >= c.candidate.openCents || (c.candidate.original != null && withinFxTolerance(c.candidate.openCents, restCents, FX_SUGGEST_MAX_BP))),
    );
    const forTx: IncomingCandidate[] = usable.map((c) => {
      const known = ibanHash !== null && (c.fileIbanHash === ibanHash || (c.supplierContactId !== null && (history.get(c.supplierContactId)?.has(ibanHash) ?? false)));
      return { ...c.candidate, supplierIbanHash: known ? ibanHash : c.fileIbanHash };
    });
    const suggestions = suggestIncomingForTransaction(
      { bookingDate: t.bookingDate, amountCents: restCents, currency: t.currency, direction, counterpartyName: t.counterpartyName, counterpartyIbanHash: ibanHash, remittance: t.remittance },
      forTx,
      { ibanHash, fxChosen: options.chosenTxId === t.id },
    );
    result.set(
      t.id,
      suggestions.flatMap((s) => {
        const c = byId.get(s.incomingInvoiceId);
        if (c === undefined) return [];
        // Ohne Betragsgleichheit höchstens den offenen Rest vorschlagen (Rest des Umsatzes kann mehrere Belege decken).
        const paymentCents = s.skontoCents > 0 || s.fxDifferenceCents !== undefined ? s.paymentCents : Math.min(s.paymentCents, c.candidate.openCents);
        return [{ ...s, paymentCents, target: c.target, number: c.candidate.number, supplierName: c.candidate.supplierName, openCents: c.candidate.openCents, ...(c.candidate.original ? { original: c.candidate.original } : {}) }];
      }),
    );
  }
  return result;
}

export interface OpenIncoming {
  docType: string;
  /** Berliner Belegtag (JJJJ-MM-TT) oder null. */
  issueDay: string | null;
  currency: string;
  openCents: number;
  target: DebitSuggestionTarget;
  /** Beleg in Fremdwährung (Beträge hier in Euro). */
  foreign: boolean;
}

export interface OpenIncomingRow {
  id: string;
  docType: string;
  number: string | null;
  supplierName: string | null;
  issueDate: Date | null;
  currency: string;
  openCents: number;
  /** false = noch nicht gebucht, `openCents` ist dann das Brutto. */
  booked: boolean;
  hasPayments: boolean;
}

/** Alle Belege der Firma mit offenem Rest (gebucht) bzw. noch nicht gebucht; auch ohne eingeschaltete Buchhaltung. */
export async function listOpenIncoming(orgId: string, onlyId?: string): Promise<OpenIncomingRow[]> {
  return (await loadCandidates(orgId, onlyId === undefined ? undefined : [onlyId])).map(({ candidate: c, target }) => ({
    id: c.id,
    docType: c.docType,
    number: c.number,
    supplierName: c.supplierName,
    issueDate: c.issueDate,
    currency: c.currency,
    openCents: c.openCents,
    booked: target === "INCOMING_PAYMENT",
    hasPayments: target === "INCOMING_PAYMENT" && c.hasPayments,
  }));
}

/** Offener Betrag eines zuordenbaren Belegs der Firma; null, wenn er (noch) nicht zugeordnet werden kann. */
export async function openIncoming(orgId: string, incomingInvoiceId: string, assumeManualJson?: string): Promise<OpenIncoming | null> {
  const c = (await loadCandidates(orgId, [incomingInvoiceId], assumeManualJson))[0];
  if (c === undefined) return null;
  const { docType, issueDate, currency, openCents, original } = c.candidate;
  return { docType, issueDay: issueDate === null ? null : berlinDateKey(issueDate), currency, openCents, target: c.target, foreign: original != null };
}

/** Offener Betrag offen gebuchter Belege der Firma (höchstens eine Listenseite); bezahlte fehlen im Ergebnis. */
export async function openBookedCents(orgId: string, incomingInvoiceIds: readonly string[]): Promise<Map<string, number>> {
  if (incomingInvoiceIds.length === 0) return new Map();
  return new Map((await loadCandidates(orgId, incomingInvoiceIds)).flatMap((c) => (c.target === "INCOMING_PAYMENT" ? [[c.candidate.id, c.candidate.openCents]] : [])));
}

export interface AssignableIncomingHit {
  incomingInvoiceId: string;
  target: DebitSuggestionTarget;
  number: string | null;
  supplierName: string | null;
  docType: string;
  /** Offener Rest (gebucht) bzw. Brutto (ungebucht). */
  openCents: number;
  /** Nur bei Belegen in Fremdwährung: Originalbetrag. */
  original?: { currency: string; grossCents: number };
}

const SEARCH_MAX = 20;

/**
 * Freie Belegsuche für die Zuordnung (Teilzahlung, Sammelüberweisung): offene bzw. ungebuchte Eingangsbelege der Firma nach
 * Belegnummer, Lieferant oder Betrag (Cent genau). `direction` DBIT: Rechnung/Quittung/Eigenbeleg, CRDT: Gutschriften.
 * Höchstens 20 Treffer, nur eigene Firma, nur lesend.
 */
export async function searchAssignableIncoming(orgId: string, rawQuery: string, direction: "DBIT" | "CRDT"): Promise<AssignableIncomingHit[]> {
  const q = typeof rawQuery === "string" ? rawQuery.trim().slice(0, 100).toLowerCase() : "";
  if (q.length === 0 || !(await isAccountingEnabled(dbInternal, orgId))) return [];
  const cents = parseDecimalInput(q, 2);
  const out: AssignableIncomingHit[] = [];
  for (const c of await loadCandidates(orgId)) {
    const credit = c.candidate.docType === "CREDIT_NOTE";
    if ((direction === "CRDT") !== credit) continue;
    const hit =
      (c.candidate.number ?? "").toLowerCase().includes(q) || (c.candidate.supplierName ?? "").toLowerCase().includes(q) || (cents !== null && c.candidate.openCents === cents);
    if (!hit) continue;
    out.push({ incomingInvoiceId: c.candidate.id, target: c.target, number: c.candidate.number, supplierName: c.candidate.supplierName, docType: c.candidate.docType, openCents: c.candidate.openCents, ...(c.candidate.original ? { original: c.candidate.original } : {}) });
    if (out.length >= SEARCH_MAX) break;
  }
  return out;
}
