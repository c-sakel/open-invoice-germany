/**
 * Vorschlaege fuer regelmaessige Ausgaben aus Belegen und Bankzahlungen der letzten gut zwei Jahre, und die Vorbelegung des
 * Formulars aus einem Beleg oder einer Zahlung. Nur lesend; schon Erfasstes oder Abgelehntes wird nicht vorgeschlagen.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { normalizeIban } from "@/lib/iban";
import { addIsoDays, anchorDayOf, isoDayDate, isoDayOf } from "@/lib/iso-day";
import { bankIbanHash } from "@/domain/bank/suggest";
import { effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { normalizeName } from "@/domain/incoming/receive";
import { SUPPLIER_KEY_KINDS, supplierKeysOf, type SupplierKeys } from "@/domain/incoming/supplier-keys";
import type { ExpenseInterval, ExpenseSource } from "@/schemas/expense";
import { detectInterval, type PastExpense } from "./detect";
import { EXPENSE_PAYMENT_WHERE, EXPENSE_RECEIPT_WHERE, paymentOfExpense, receiptOfExpense, type SupplierOfExpense } from "./overview";
import { nextDueDay, withinTolerance } from "./schedule";

const LOOK_BACK_DAYS = 800;
const MAX_SUGGESTIONS = 5;

export interface ExpensePrefill {
  source: ExpenseSource;
  name: string;
  interval: ExpenseInterval;
  amountCents: number;
  nextDue: string;
  /** Wie oft schon gefunden; 1 = nur dieser Beleg bzw. diese Zahlung. */
  count: number;
}

interface Entry extends PastExpense {
  source: ExpenseSource;
  name: string;
  keys: SupplierKeys;
  iban: string | null;
  /** Gruppe gleicher Lieferant. */
  group: string;
}

async function loadEntries(orgId: string, today: string): Promise<Entry[]> {
  const from = isoDayDate(addIsoDays(today, -LOOK_BACK_DAYS));
  const [receipts, txs, own] = await Promise.all([
    dbInternal.incomingInvoice.findMany({ where: { orgId, ...EXPENSE_RECEIPT_WHERE, receivedAt: { gte: from } }, select: { ...INCOMING_DOC_SELECT, paymentJson: true, receivedAt: true }, orderBy: { id: "asc" } }),
    dbInternal.bankTransaction.findMany({ where: { orgId, ...EXPENSE_PAYMENT_WHERE, bookingDate: { gte: from } }, select: { id: true, bookingDate: true, amountCents: true, counterpartyName: true, counterpartyIban: true, accountIban: true }, orderBy: { id: "asc" } }),
    dbInternal.ledgerAccount.findMany({ where: { orgId, iban: { not: null } }, select: { iban: true } }),
  ]);
  // Umbuchungen zwischen eigenen Konten sind keine Ausgaben.
  const ownIbans = new Set([...own.map((a) => a.iban!), ...txs.map((t) => normalizeIban(t.accountIban))]);
  const out: Entry[] = [];
  for (const r of receipts) {
    const h = effectiveHeader(r);
    const { keys, name } = supplierKeysOf(r);
    const kind = SUPPLIER_KEY_KINDS.find((k) => keys[k] !== undefined);
    if (kind === undefined || name === null || h.grossCents === null || h.grossCents <= 0 || h.currency !== "EUR") continue;
    out.push({ id: r.id, day: berlinDateKey(h.issueDate ?? r.receivedAt), cents: h.grossCents, source: { kind: "RECEIPT", id: r.id }, name, keys, iban: null, group: `B|${kind}|${keys[kind]}` });
  }
  for (const t of txs) {
    if (t.counterpartyName === null || (t.counterpartyIban !== null && ownIbans.has(normalizeIban(t.counterpartyIban)))) continue;
    const hash = bankIbanHash(t.counterpartyIban);
    const name = normalizeName(t.counterpartyName);
    if (hash === null && name === null) continue;
    out.push({ id: t.id, day: isoDayOf(t.bookingDate), cents: t.amountCents, source: { kind: "PAYMENT", id: t.id }, name: t.counterpartyName, keys: { ...(hash ? { IBAN: hash } : {}), ...(name ? { NAME: name } : {}) }, iban: t.counterpartyIban, group: `Z|${hash ?? name}` });
  }
  return out;
}

const matches = (e: SupplierOfExpense, entry: Entry): boolean =>
  entry.source.kind === "RECEIPT" ? receiptOfExpense(e, { keys: entry.keys, name: entry.name }) : paymentOfExpense(e, { counterpartyName: entry.name, counterpartyIban: entry.iban });

const asSupplier = (e: Entry): SupplierOfExpense => ({ name: e.name, supplierContactId: e.keys.CONTACT ?? null, supplierVatId: e.keys.VAT ?? null, supplierIbanHash: e.keys.IBAN ?? null, supplierName: e.keys.NAME ?? null });

function prefillOf(last: Entry, interval: ExpenseInterval, count: number, today: string): ExpensePrefill {
  const terms = { interval, anchorDay: anchorDayOf(last.day), firstDue: last.day };
  return { source: last.source, name: last.name, interval, amountCents: last.cents, nextDue: nextDueDay(terms, last.day < today ? today : addIsoDays(last.day, 1)), count };
}

export async function suggestExpenses(orgId: string, now: Date = new Date()): Promise<ExpensePrefill[]> {
  const today = berlinDateKey(now);
  const [entries, known] = await Promise.all([loadEntries(orgId, today), dbInternal.recurringExpense.findMany({ where: { orgId } })]);
  const groups = new Map<string, Entry[]>();
  for (const e of entries) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  const taken: SupplierOfExpense[] = [...known];
  const out: ExpensePrefill[] = [];
  // Belege vor Zahlungen: derselbe Lieferant wird nur einmal vorgeschlagen.
  for (const [, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const hit = detectInterval(list, today);
    const last = hit && list.find((e) => e.id === hit.last.id);
    if (!hit || !last || taken.some((k) => matches(k, last))) continue;
    taken.push(asSupplier(last));
    out.push(prefillOf(last, hit.interval, hit.count, today));
  }
  return out.sort((a, b) => b.amountCents - a.amountCents).slice(0, MAX_SUGGESTIONS);
}

/** Vorbelegung aus genau diesem Beleg bzw. dieser Zahlung; ein erkannter Rhythmus gilt, sonst monatlich. Null = passt nicht. */
export async function prefillExpense(orgId: string, source: ExpenseSource, now: Date = new Date()): Promise<ExpensePrefill | null> {
  const today = berlinDateKey(now);
  const entries = await loadEntries(orgId, today);
  const mine = entries.find((e) => e.source.kind === source.kind && e.id === source.id);
  if (!mine) return null;
  const hit = detectInterval(entries.filter((e) => e.group === mine.group && e.day <= mine.day), mine.day);
  return prefillOf(mine, hit?.interval ?? "MONTHLY", hit?.count ?? 1, today);
}

/** Erfasste Ausgabe zu diesem Beleg oder dieser Zahlung: `linked` = einem Termin zugeordnet, sonst gleicher Lieferant mit aehnlichem Betrag. */
export async function expenseForSource(orgId: string, source: ExpenseSource): Promise<{ id: string; name: string; linked: boolean } | null> {
  const linked = await dbInternal.recurringExpenseOccurrence.findFirst({
    where: { orgId, ...(source.kind === "RECEIPT" ? { incomingInvoiceId: source.id } : { transactionId: source.id }) },
    select: { expense: { select: { id: true, name: true } } },
  });
  if (linked) return { ...linked.expense, linked: true };
  const known = await dbInternal.recurringExpense.findMany({ where: { orgId, status: { in: ["ACTIVE", "PAUSED"] } }, orderBy: { id: "asc" } });
  if (known.length === 0) return null;
  let same: (e: (typeof known)[number]) => boolean;
  if (source.kind === "RECEIPT") {
    const row = await dbInternal.incomingInvoice.findFirst({ where: { id: source.id, orgId }, select: { ...INCOMING_DOC_SELECT, paymentJson: true } });
    const cents = row && effectiveHeader(row).grossCents;
    if (!row || cents === null) return null;
    same = (e) => receiptOfExpense(e, supplierKeysOf(row)) && withinTolerance(e.amountCents, cents, e.toleranceBp);
  } else {
    const tx = await dbInternal.bankTransaction.findFirst({ where: { id: source.id, orgId }, select: { amountCents: true, counterpartyName: true, counterpartyIban: true } });
    if (!tx) return null;
    same = (e) => paymentOfExpense(e, tx) && withinTolerance(e.amountCents, tx.amountCents, e.toleranceBp);
  }
  const hit = known.find(same);
  return hit ? { id: hit.id, name: hit.name, linked: false } : null;
}
