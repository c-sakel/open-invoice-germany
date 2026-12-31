/**
 * Offene Lieferantenrechnungen, die sich ueberweisen lassen: Betrag, Empfaenger, IBAN, Skontofristen und was dagegen spricht.
 * Alle Pruefungen (IBAN, geaenderte Bankverbindung, Lastschrift) kommen aus der Belegansicht. Nur lesend.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { addIsoDays } from "@/lib/iso-day";
import { isEeaIban, sepaText, MAX_NAME } from "@/lib/sepa-credit-transfer";
import { chunkIds } from "@/lib/id-filter";
import type { SkontoStep } from "@/schemas/transfer";
import { listOpenIncoming, type OpenIncomingRow } from "@/domain/accounting/bank/suggest-debit";
import { getIncomingInvoiceDetail, type IncomingDetail } from "@/domain/incoming/list";
import { skontoSchedule } from "@/domain/incoming/skonto";

/** So viele Belege zeigt die Auswahl hoechstens; die dringendsten zuerst. */
export const MAX_PAYABLES = 60;
const PARALLEL = 5;

export interface Payable {
  id: string;
  supplier: string;
  /** Kontoinhaber laut Rechnung; steht als Empfaenger in der Datei. */
  recipient: string;
  number: string | null;
  issueDay: string | null;
  dueDay: string | null;
  /** Offener Betrag in Cent. */
  amountCents: number;
  currency: string;
  skonto: SkontoStep[];
  iban: string | null;
  remittance: string;
  /** Warum sich der Beleg nicht ueberweisen laesst; null = waehlbar. */
  blocked: string | null;
  /** Bankverbindung weicht von frueheren Belegen ab: frueher genutzte IBAN. */
  ibanChanged: { previousIban: string | null } | null;
  /** Keine fruehere IBAN zum Vergleich. */
  ibanFirst: boolean;
  /** Noch nicht gebucht; mit Skonto passt die Bankzahlung erst nach dem Buchen. */
  booked: boolean;
  /** Schon in einer Datei. */
  preparedOrderId: string | null;
}

const BLOCK_TEXT: Readonly<Record<string, string>> = {
  CURRENCY: "Betrag nicht in Euro. Bitte direkt im Onlinebanking überweisen.",
  NO_IBAN: "Die IBAN fehlt. Bitte am Beleg eintragen.",
  IBAN_INVALID: "Die IBAN ist ungültig. Bitte am Beleg prüfen.",
  IBAN_UNCONFIRMED: "Die IBAN ist noch nicht mit dem Beleg abgeglichen. Bitte dort bestätigen.",
  DIRECT_DEBIT: "Wird per Lastschrift eingezogen.",
  CARD: "Wird mit Karte bezahlt.",
  CREDIT_NOTE: "Gutschrift des Lieferanten.",
  NO_RECIPIENT: "Der Empfänger fehlt. Bitte am Beleg eintragen.",
};

function blockOf(detail: IncomingDetail, currency: string): string | null {
  const p = detail.payment;
  if (currency !== "EUR") return BLOCK_TEXT.CURRENCY!;
  if (p === null || p.iban === null) return BLOCK_TEXT[p?.blockedBy ?? "NO_IBAN"] ?? BLOCK_TEXT.NO_IBAN!;
  // EPC_LIMIT gilt nur fuer den GiroCode, AMOUNT nur fuer den Zahlbetrag der Datei (hier zaehlt der offene Betrag).
  const hit = p.blockedBy === null ? undefined : BLOCK_TEXT[p.blockedBy];
  if (hit !== undefined) return hit;
  if (!p.ibanValid) return BLOCK_TEXT.IBAN_INVALID!;
  if (!isEeaIban(p.iban)) return "Konto außerhalb des Europäischen Wirtschaftsraums. Bitte direkt im Onlinebanking überweisen.";
  if (p.recipient === null || sepaText(p.recipient, MAX_NAME) === "") return BLOCK_TEXT.NO_RECIPIENT!;
  return null;
}

function payableOf(open: OpenIncomingRow, detail: IncomingDetail, preparedOrderId: string | null): Payable {
  const { payment, header, manual, ibanWarning } = detail;
  const issueDay = detail.view.issueDate ?? manual?.issueDate ?? null;
  const printed = detail.view.currency ?? manual?.currency ?? open.currency;
  // Anzahlungen in der Datei: nie mehr als deren Zahlbetrag.
  const amountCents = printed === open.currency && header.payableCents !== null && header.payableCents > 0 ? Math.min(open.openCents, header.payableCents) : open.openCents;
  // Nach einer Teilzahlung gilt eine Stufe mit eigener Bemessungsgrundlage nicht mehr (wie `skontoSuggestionFor`).
  const terms = open.hasPayments ? detail.skonto.terms.filter((t) => t.basisCents === null) : detail.skonto.terms;
  const supplier = open.supplierName ?? detail.supplierContact?.name ?? payment?.recipient ?? "Unbekannter Lieferant";
  return {
    id: open.id,
    supplier,
    recipient: payment?.recipient ?? supplier,
    number: open.number,
    issueDay,
    dueDay: header.dueAt ? berlinDateKey(header.dueAt) : (detail.view.dueDate ?? manual?.dueDate ?? null),
    amountCents,
    currency: open.currency,
    skonto: skontoSchedule(terms, issueDay, amountCents).flatMap((s) => (s.discountCents > 0 && s.discountCents < amountCents ? [{ until: s.until, discountCents: s.discountCents }] : [])),
    iban: payment?.iban ?? null,
    remittance: payment?.remittance ?? open.number ?? (issueDay === null ? "Rechnung" : `Rechnung vom ${issueDay.split("-").reverse().join(".")}`),
    // Mit gespeichertem Kurs stehen die Betraege in Euro; ueberwiesen wird trotzdem in der Waehrung des Belegs.
    blocked: blockOf(detail, printed),
    ibanChanged: ibanWarning?.code === "IBAN_CHANGED" ? { previousIban: ibanWarning.previous?.iban ?? null } : null,
    ibanFirst: ibanWarning?.code === "FIRST_IBAN",
    booked: open.booked,
    preparedOrderId,
  };
}

/** Offene Rechnungen mit Faelligkeit, ohne die schon als bezahlt markierten. */
export async function openSupplierInvoices(orgId: string, ids?: readonly string[]): Promise<(OpenIncomingRow & { due: string | null })[]> {
  const wanted = ids === undefined ? null : new Set(ids);
  const open = (await listOpenIncoming(orgId, ids?.length === 1 ? ids[0] : undefined)).filter((r) => r.docType === "INVOICE" && (wanted === null || wanted.has(r.id)));
  const state = new Map<string, { status: string; dueAt: Date | null }>();
  for (const block of chunkIds(open.map((r) => r.id))) {
    for (const r of await dbInternal.incomingInvoice.findMany({ where: { orgId, id: { in: block } }, select: { id: true, status: true, dueAt: true } })) state.set(r.id, r);
  }
  return open.flatMap((r) => {
    const s = state.get(r.id);
    if (s === undefined || s.status === "PAID") return [];
    return [{ ...r, due: s.dueAt ? berlinDateKey(s.dueAt) : null }];
  });
}

export async function preparedOrders(orgId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const block of chunkIds([...ids])) {
    for (const i of await dbInternal.paymentOrderItem.findMany({ where: { orgId, activeKey: { in: block } }, select: { activeKey: true, orderId: true } })) out.set(i.activeKey!, i.orderId);
  }
  return out;
}

/** Auswahl fuer die Seite: dringendste zuerst; `total` nennt alle offenen Rechnungen. `firstId` steht immer oben. */
export async function listPayables(orgId: string, now: Date = new Date(), firstId?: string): Promise<{ rows: Payable[]; total: number }> {
  const all = await openSupplierInvoices(orgId);
  // Ohne Faelligkeit: 14 Tage nach dem Belegdatum einsortieren.
  const sortDay = (r: (typeof all)[number]) => r.due ?? (r.issueDate ? addIsoDays(berlinDateKey(r.issueDate), 14) : "9999");
  const sorted = [...all].sort((a, b) => Number(b.id === firstId) - Number(a.id === firstId) || sortDay(a).localeCompare(sortDay(b)) || a.id.localeCompare(b.id));
  return { rows: await loadPayables(orgId, sorted.slice(0, MAX_PAYABLES), now), total: all.length };
}

/** Genau diese Belege, frisch geprueft. Fehlende sind nicht (mehr) offen oder gehoeren einer anderen Firma. */
export async function payablesById(orgId: string, ids: readonly string[], now: Date = new Date()): Promise<Payable[]> {
  return loadPayables(orgId, await openSupplierInvoices(orgId, ids), now);
}

async function loadPayables(orgId: string, open: readonly OpenIncomingRow[], now: Date): Promise<Payable[]> {
  const prepared = await preparedOrders(orgId, open.map((r) => r.id));
  const rows: Payable[] = [];
  for (let i = 0; i < open.length; i += PARALLEL) {
    const block = open.slice(i, i + PARALLEL);
    rows.push(...(await Promise.all(block.map(async (r) => payableOf(r, await getIncomingInvoiceDetail(orgId, r.id, { ibanMode: "full" }, now), prepared.get(r.id) ?? null)))));
  }
  return rows;
}
