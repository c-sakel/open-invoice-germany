/**
 * Laden der Daten fuer Zuordnungsvorschlaege (nur lesend). Die Auswahl selbst steckt in match.ts.
 */
import { dbInternal } from "@/lib/db";
import { hmacWithDerivedKey } from "@/lib/crypto/secrets";
import { normalizeIban } from "@/lib/iban";
import { openAmountCents, skontoTermsForInvoice } from "@/domain/invoice/amounts";
import { ACTIVE_INCOME_PAYMENT, openOf } from "@/domain/income/open";
import { buyerSnapshotSchema } from "@/schemas";
import { recordedHits } from "./recorded";
import { returnHints, suggestMatches, type MatchContext, type MatchTransaction, type OpenInvoiceForMatch, type ReturnHint, type Suggestion } from "./match";

export type { MatchContext, MatchTransaction, OpenInvoiceForMatch, Suggestion } from "./match";
export type { ReturnHint } from "./match";
export { findInvoiceNumbers, normalizeRef, returnHints, suggestMatches } from "./match";

export const BANK_IBAN_PURPOSE = "oig-bank-iban-v1";
const INVOICE_BLOCK = 500;
const OPEN_STATUSES = ["FINALIZED", "SENT", "PARTIALLY_PAID"];

/** HMAC der normalisierten IBAN; ohne Schluessel (AUTH_SECRET) oder ohne IBAN `null`, dann entfaellt der Hinweis. */
export function bankIbanHash(iban: string | null | undefined): string | null {
  if (!iban) return null;
  const normalized = normalizeIban(iban);
  if (!normalized) return null;
  try {
    return hmacWithDerivedKey(normalized, BANK_IBAN_PURPOSE);
  } catch {
    return null;
  }
}

/** Name des Kaeufers aus dem festgeschriebenen Stand der Rechnung, sonst `fallback`. */
export function snapshotName(json: string | null, fallback: string): string {
  if (!json) return fallback;
  try {
    const parsed = buyerSnapshotSchema.safeParse(JSON.parse(json));
    return parsed.success && parsed.data.name ? parsed.data.name : fallback;
  } catch {
    return fallback;
  }
}

export async function loadMatchContext(orgId: string): Promise<MatchContext> {
  const invoices: OpenInvoiceForMatch[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await dbInternal.invoice.findMany({
      where: { orgId, status: { in: OPEN_STATUSES }, type: { not: "CREDIT_NOTE" }, number: { not: null } },
      select: {
        id: true,
        number: true,
        orderNumber: true,
        customerId: true,
        currency: true,
        issueDate: true,
        dueDate: true,
        grossTotalCents: true,
        payableCents: true,
        skontoBaseCents: true,
        paidAmountCents: true,
        skonto1Permille: true,
        skonto1Days: true,
        skonto2Permille: true,
        skonto2Days: true,
        buyerSnapshotJson: true,
        customer: { select: { name: true, sepaDebitIban: true } },
      },
      orderBy: { id: "asc" },
      take: INVOICE_BLOCK,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of rows) {
      const openCents = openAmountCents(r);
      if (!r.number || openCents <= 0) continue;
      invoices.push({
        id: r.id,
        number: r.number,
        orderNumber: r.orderNumber,
        customerId: r.customerId,
        customerName: snapshotName(r.buyerSnapshotJson, r.customer.name),
        currency: r.currency,
        openCents,
        issueDate: r.issueDate,
        dueDate: r.dueDate,
        skontoTerms: skontoTermsForInvoice(r, openCents),
        mandateIbanHash: bankIbanHash(r.customer.sepaDebitIban),
      });
    }
    if (rows.length < INVOICE_BLOCK) break;
    cursor = rows[rows.length - 1]!.id;
  }

  const hintRows = await dbInternal.bankCounterpartyHint.findMany({ where: { orgId }, select: { ibanHash: true, customerId: true } });
  return { invoices, hints: new Map(hintRows.map((h) => [h.ibanHash, h.customerId])) };
}

const TX_SELECT = {
  id: true,
  bookingDate: true,
  amountCents: true,
  allocatedCents: true,
  currency: true,
  direction: true,
  kind: true,
  status: true,
  counterpartyName: true,
  counterpartyIban: true,
  remittance: true,
  endToEndId: true,
} as const;

function toMatchTransaction(t: {
  bookingDate: Date;
  amountCents: number;
  allocatedCents: number;
  currency: string;
  direction: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  remittance: string;
  endToEndId: string | null;
}): MatchTransaction {
  return {
    bookingDate: t.bookingDate,
    amountCents: t.amountCents,
    allocatedCents: t.allocatedCents,
    currency: t.currency,
    direction: t.direction,
    counterpartyName: t.counterpartyName,
    counterpartyIbanHash: bankIbanHash(t.counterpartyIban),
    remittance: t.remittance,
    endToEndId: t.endToEndId,
  };
}

/** Nur Gutschriften (CRDT) ohne Rueckgabeinfo erhalten Rechnungsvorschlaege; Belastungen und Rueckgaben eigener Zahlungen nie. */
function invoiceSuggestable(t: { status: string; direction: string; kind: string }): boolean {
  return (t.status === "OPEN" || t.status === "PARTIAL") && t.direction === "CRDT" && t.kind === "REGULAR";
}

/**
 * Vorschlaege fuer mehrere Umsaetze mit einmal geladenem Kontext; nur OPEN/PARTIAL-Gutschriften der Organisation
 * (Belastungen, Rueckgaben eigener Zahlungen und schon eingetragene Zahlungen erhalten eine leere Liste; die
 * Sammelbestaetigung ueberspringt sie damit).
 */
export async function suggestionsForPage(orgId: string, transactionIds: string[]): Promise<Map<string, Suggestion[]>> {
  const out = new Map<string, Suggestion[]>();
  const ids = [...new Set(transactionIds)];
  if (ids.length === 0) return out;
  const ctx = await loadMatchContext(orgId);
  const recorded = await recordedHits(orgId, ids);
  for (let i = 0; i < ids.length; i += INVOICE_BLOCK) {
    const rows = await dbInternal.bankTransaction.findMany({
      where: { orgId, id: { in: ids.slice(i, i + INVOICE_BLOCK) } },
      select: TX_SELECT,
    });
    for (const row of rows) {
      out.set(row.id, invoiceSuggestable(row) && !recorded.has(row.id) ? suggestMatches(toMatchTransaction(row), ctx) : []);
    }
  }
  return out;
}

/** Offene Einnahmen ohne eigene Rechnung in der Form der Rechnungen (`invoiceId` = Id der Einnahme, ohne Nummer `""`). */
export async function loadIncomeMatchContext(orgId: string): Promise<MatchContext> {
  const invoices: OpenInvoiceForMatch[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await dbInternal.externalIncome.findMany({
      where: { orgId, status: "CONFIRMED", kind: { not: "CREDIT_NOTE" } },
      select: {
        id: true, kind: true, status: true, number: true, customerId: true, buyerName: true, issueDate: true, dueDate: true, grossCents: true,
        payments: { where: ACTIVE_INCOME_PAYMENT, select: { amountCents: true, skontoCents: true } },
        corrections: { where: { status: "CONFIRMED" }, select: { grossCents: true } },
        customer: { select: { name: true, sepaDebitIban: true } },
      },
      orderBy: { id: "asc" },
      take: INVOICE_BLOCK,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of rows) {
      const openCents = openOf(r);
      if (openCents <= 0 || r.issueDate === null) continue;
      invoices.push({
        id: r.id,
        number: r.number ?? "",
        customerId: r.customerId ?? "",
        customerName: r.buyerName ?? r.customer?.name ?? "",
        currency: "EUR",
        openCents,
        issueDate: r.issueDate,
        dueDate: r.dueDate,
        skontoTerms: [],
        mandateIbanHash: bankIbanHash(r.customer?.sepaDebitIban),
      });
    }
    if (rows.length < INVOICE_BLOCK) break;
    cursor = rows[rows.length - 1]!.id;
  }
  if (invoices.length === 0) return { invoices, hints: new Map() };
  const hintRows = await dbInternal.bankCounterpartyHint.findMany({ where: { orgId }, select: { ibanHash: true, customerId: true } });
  return { invoices, hints: new Map(hintRows.map((h) => [h.ibanHash, h.customerId])) };
}

/**
 * Vorschlaege zu offenen Einnahmen ohne eigene Rechnung, nach denselben Regeln. Bewusst getrennt von `suggestionsForPage`: die
 * automatische Bestaetigung sicherer Treffer bucht nur eigene Rechnungen. `only` = nur diese Einnahme.
 */
export async function incomeSuggestionsForPage(orgId: string, transactionIds: string[], only?: string): Promise<Map<string, Suggestion[]>> {
  const out = new Map<string, Suggestion[]>();
  const ids = [...new Set(transactionIds)];
  if (ids.length === 0) return out;
  const ctx = await loadIncomeMatchContext(orgId);
  const invoices = only === undefined ? ctx.invoices : ctx.invoices.filter((i) => i.id === only);
  if (invoices.length === 0) return out;
  const recorded = await recordedHits(orgId, ids);
  for (let i = 0; i < ids.length; i += INVOICE_BLOCK) {
    const rows = await dbInternal.bankTransaction.findMany({ where: { orgId, id: { in: ids.slice(i, i + INVOICE_BLOCK) } }, select: TX_SELECT });
    for (const row of rows) if (invoiceSuggestable(row) && !recorded.has(row.id)) out.set(row.id, suggestMatches(toMatchTransaction(row), { ...ctx, invoices }));
  }
  return out;
}

export async function suggestionsFor(orgId: string, transactionId: string): Promise<Suggestion[]> {
  return (await suggestionsForPage(orgId, [transactionId])).get(transactionId) ?? [];
}

/** Hinweise fuer Rueckbuchungen (Status RETURN): betroffene bereits bezahlte Rechnung; nie ein Buchungsvorschlag. */
export async function returnHintsForPage(orgId: string, transactionIds: string[]): Promise<Map<string, ReturnHint[]>> {
  const out = new Map<string, ReturnHint[]>();
  const ids = [...new Set(transactionIds)];
  if (ids.length === 0) return out;
  const rows = await dbInternal.bankTransaction.findMany({
    where: { orgId, id: { in: ids.slice(0, INVOICE_BLOCK) }, status: "RETURN" },
    select: { id: true, currency: true, remittance: true, endToEndId: true },
  });
  if (rows.length === 0) return out;
  const paid: Array<{ id: string; number: string; currency: string }> = [];
  let cursor: string | undefined;
  for (;;) {
    const block = await dbInternal.invoice.findMany({
      where: { orgId, status: { in: ["PAID", "PARTIALLY_PAID"] }, type: { not: "CREDIT_NOTE" }, number: { not: null } },
      select: { id: true, number: true, currency: true },
      orderBy: { id: "asc" },
      take: INVOICE_BLOCK,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of block) if (r.number) paid.push({ id: r.id, number: r.number, currency: r.currency });
    if (block.length < INVOICE_BLOCK) break;
    cursor = block[block.length - 1]!.id;
  }
  for (const r of rows) out.set(r.id, returnHints(r, paid));
  return out;
}

export interface OpenInvoiceHit {
  id: string;
  number: string;
  customerName: string;
  currency: string;
  openCents: number;
}

const SEARCH_MAX = 20;

/** Manuelle Auswahl: offene Rechnungen der Organisation nach Belegnummer, Bestellnummer oder Kundenname (ohne Gross-/Kleinschreibung), hoechstens 20. */
export async function searchOpenInvoices(orgId: string, query: string): Promise<OpenInvoiceHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [];
  const ctx = await loadMatchContext(orgId);
  return ctx.invoices
    .filter((i) => i.number.toLowerCase().includes(q) || i.customerName.toLowerCase().includes(q) || (i.orderNumber ?? "").toLowerCase().includes(q))
    .slice(0, SEARCH_MAX)
    .map((i) => ({ id: i.id, number: i.number, customerName: i.customerName, currency: i.currency, openCents: i.openCents }));
}
