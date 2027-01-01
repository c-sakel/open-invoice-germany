/**
 * Regelmaessige Ausgaben lesen: je Termin, was schon da ist (Beleg, Zahlung) und was fehlt. Gespeicherte Zuordnungen gelten
 * vor gefundenen; gefundene werden vom Benachrichtigungslauf und bei jeder Aenderung festgehalten (`syncExpenses`). Es wird
 * nie gebucht. Eine fehlende Zahlung wird nur gemeldet, wenn der Kontoauszug schon weit genug reicht.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { addIsoDays, isoDayDate, isoDayOf } from "@/lib/iso-day";
import type { Prisma, RecurringExpense } from "@/generated/prisma/client";
import { nameMatches } from "@/domain/bank/match";
import { bankIbanHash } from "@/domain/bank/suggest";
import { ACTIVE_PAYMENT_WHERE, effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { contradictingName, contradictingSupplier, SUPPLIER_KEY_KINDS, supplierKeysOf, type SupplierKeys } from "@/domain/incoming/supplier-keys";
import type { ExpenseInterval, ExpenseStatus } from "@/schemas/expense";
import { dueDays, MATCH_WINDOW_DAYS, matchCandidates, MISSING_AFTER_DAYS, nextDueDay, type MatchCandidate, type MatchExpense } from "./schedule";

export type OccurrenceState = "UPCOMING" | "WAITING" | "DONE" | "SKIPPED" | "MISSING_RECEIPT" | "MISSING_PAYMENT" | "MISSING_BOTH";
export const MISSING_STATES: ReadonlySet<OccurrenceState> = new Set(["MISSING_RECEIPT", "MISSING_PAYMENT", "MISSING_BOTH"]);

export interface LinkedReceipt {
  id: string;
  number: string | null;
  day: string;
  cents: number;
  /** Als bezahlt vermerkt oder gebucht. */
  paid: boolean;
}

export interface LinkedPayment {
  id: string;
  day: string;
  cents: number;
}

export interface ExpenseOccurrence {
  due: string;
  state: OccurrenceState;
  receipt: LinkedReceipt | null;
  payment: LinkedPayment | null;
}

export interface ExpenseView {
  id: string;
  name: string;
  status: ExpenseStatus;
  interval: ExpenseInterval;
  amountCents: number;
  receiptExpected: boolean;
  cancelNote: string | null;
  costCenterId: string | null;
  remindOn: string | null;
  /** Erinnerungstag erreicht und noch nicht erledigt. */
  reminderDue: boolean;
  /** Naechster Termin ab heute; null, wenn pausiert oder beendet. */
  nextDue: string | null;
  supplierContactId: string | null;
  /** Aelteste zuerst, bis einschliesslich `until`; pausiert oder beendet: nur gespeicherte. */
  occurrences: ExpenseOccurrence[];
}

const RECEIPT_SELECT = { ...INCOMING_DOC_SELECT, paymentJson: true, receivedAt: true, payments: { where: ACTIVE_PAYMENT_WHERE, select: { id: true }, take: 1 } } as const satisfies Prisma.IncomingInvoiceSelect;
type ReceiptRow = Prisma.IncomingInvoiceGetPayload<{ select: typeof RECEIPT_SELECT }>;
const TX_SELECT = { id: true, bookingDate: true, amountCents: true, counterpartyName: true, counterpartyIban: true } as const satisfies Prisma.BankTransactionSelect;

/** Belege, die eine Ausgabe belegen koennen. */
export const EXPENSE_RECEIPT_WHERE = { docType: { in: ["INVOICE", "RECEIPT", "OWN_RECEIPT"] }, status: { not: "REJECTED" }, duplicateOfId: null } as const satisfies Prisma.IncomingInvoiceWhereInput;
/** Zahlungen, die eine Ausgabe sein koennen (auch ignorierte: das Geld ist geflossen). */
export const EXPENSE_PAYMENT_WHERE = { direction: "DBIT", kind: "REGULAR", currency: "EUR", status: { notIn: ["RETURN", "RETURN_DONE"] } } as const satisfies Prisma.BankTransactionWhereInput;

export type SupplierOfExpense = Pick<RecurringExpense, "name" | "supplierContactId" | "supplierVatId" | "supplierIbanHash" | "supplierName">;

export const expenseKeys = (e: SupplierOfExpense): SupplierKeys => ({
  ...(e.supplierContactId ? { CONTACT: e.supplierContactId } : {}),
  ...(e.supplierVatId ? { VAT: e.supplierVatId } : {}),
  ...(e.supplierIbanHash ? { IBAN: e.supplierIbanHash } : {}),
  ...(e.supplierName ? { NAME: e.supplierName } : {}),
});

/** Gleicher Name bis auf Zusaetze; ein einzelnes gemeinsames Wort reicht nicht. */
const sameName = (theirs: string | null, mine: string): boolean => nameMatches(theirs, mine) && !contradictingName(mine, theirs);

/** Beleg desselben Lieferanten: ein gemeinsames Merkmal oder derselbe Name, kein Widerspruch. */
export function receiptOfExpense(e: SupplierOfExpense, theirs: { keys: SupplierKeys; name: string | null }): boolean {
  const mine = expenseKeys(e);
  if (contradictingSupplier(mine, theirs.keys)) return false;
  const kind = SUPPLIER_KEY_KINDS.find((k) => mine[k] !== undefined && mine[k] === theirs.keys[k]);
  if (kind === undefined) return sameName(theirs.name, e.name);
  return kind !== "IBAN" || !contradictingName(e.name, theirs.name);
}

/** Zahlung an denselben Lieferanten: gleiches Konto, sonst derselbe Name. */
export const paymentOfExpense = (e: SupplierOfExpense, tx: { counterpartyName: string | null; counterpartyIban: string | null }): boolean =>
  (e.supplierIbanHash !== null && bankIbanHash(tx.counterpartyIban) === e.supplierIbanHash) || sameName(tx.counterpartyName, e.name);

function receiptOf(r: ReceiptRow): LinkedReceipt | null {
  const h = effectiveHeader(r);
  if (h.grossCents === null || h.grossCents <= 0) return null;
  const booked = r.bookedEntryId !== null && r.bookingMode !== "OPEN";
  return { id: r.id, number: h.number, day: berlinDateKey(h.issueDate ?? r.receivedAt), cents: h.grossCents, paid: r.status === "PAID" || booked || r.payments.length > 0 };
}

const paymentOf = (t: { id: string; bookingDate: Date; amountCents: number }): LinkedPayment => ({ id: t.id, day: isoDayOf(t.bookingDate), cents: t.amountCents });

/** Bis zu diesem Tag kennt das Programm die Ausgaben auf dem Konto; null = kein Kontoauszug mit Ausgaben. */
async function bankKnownUntil(orgId: string): Promise<string | null> {
  const [tx, imp] = await Promise.all([
    dbInternal.bankTransaction.findFirst({ where: { orgId, import: { is: { debitsIncluded: true } } }, orderBy: { bookingDate: "desc" }, select: { bookingDate: true } }),
    dbInternal.bankStatementImport.findFirst({ where: { orgId, debitsIncluded: true, periodTo: { not: null } }, orderBy: { periodTo: "desc" }, select: { periodTo: true } }),
  ]);
  const days = [tx?.bookingDate, imp?.periodTo].flatMap((d) => (d ? [berlinDateKey(d)] : []));
  return days.sort().at(-1) ?? null;
}

interface Computed {
  views: ExpenseView[];
  /** Neu gefundene, noch nicht gespeicherte Zuordnungen. */
  found: { expenseId: string; due: string; incomingInvoiceId?: string; transactionId?: string }[];
}

async function compute(orgId: string, now: Date, until?: string): Promise<Computed> {
  const today = berlinDateKey(now);
  const rows = await dbInternal.recurringExpense.findMany({
    where: { orgId, status: { not: "DISMISSED" } },
    include: { occurrences: { orderBy: { dueOn: "asc" }, include: { incomingInvoice: { select: { ...RECEIPT_SELECT } }, transaction: { select: TX_SELECT } } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const plans = rows.map((e) => {
    const interval = e.interval as ExpenseInterval;
    const terms = { interval, anchorDay: e.anchorDay, firstDue: isoDayOf(e.firstDue) };
    // Rechnungen kommen oft vor dem Termin: so weit wie das Zeitfenster vorausschauen.
    const end = addIsoDays(today, MATCH_WINDOW_DAYS[interval]);
    const stored = new Map(e.occurrences.map((o) => [isoDayOf(o.dueOn), o]));
    const dues = e.status === "ACTIVE" ? dueDays(terms, until !== undefined && until > end ? until : end) : [];
    return { e, interval, terms, stored, dues };
  });
  const active = plans.filter((p) => p.dues.length > 0);

  // Abgelehnte Belege und Dubletten zaehlen nicht mehr; der Termin sucht dann wieder.
  const storedReceipt = (o: (typeof rows)[number]["occurrences"][number] | undefined): LinkedReceipt | null =>
    o?.incomingInvoice && o.incomingInvoice.status !== "REJECTED" && o.incomingInvoice.duplicateOfId === null ? receiptOf(o.incomingInvoice) : null;

  const receipts = new Map<string, LinkedReceipt>();
  const payments = new Map<string, LinkedPayment>();
  let receiptMatches = new Map<string, string>();
  const paymentMatches = new Map<string, string>();
  const bankUntil = active.length > 0 ? await bankKnownUntil(orgId) : null;

  if (active.length > 0) {
    const from = active.map((p) => addIsoDays(p.dues[0], -MATCH_WINDOW_DAYS[p.interval])).sort()[0];
    const [receiptRows, txRows] = await Promise.all([
      // Das Belegdatum von Hand steht nur im Erfassten: ueber den Eingang vorfiltern, genau prueft das Zeitfenster.
      dbInternal.incomingInvoice.findMany({ where: { orgId, ...EXPENSE_RECEIPT_WHERE, expenseOccurrence: { is: null }, receivedAt: { gte: isoDayDate(from) } }, select: RECEIPT_SELECT, orderBy: { id: "asc" } }),
      dbInternal.bankTransaction.findMany({ where: { orgId, ...EXPENSE_PAYMENT_WHERE, expenseOccurrence: { is: null }, bookingDate: { gte: isoDayDate(from) } }, select: TX_SELECT, orderBy: { id: "asc" } }),
    ]);
    const matchable = (has: "receipt" | "payment"): MatchExpense[] =>
      active.map((p) => ({
        ...p.terms,
        id: p.e.id,
        amountCents: p.e.amountCents,
        toleranceBp: p.e.toleranceBp,
        dues: p.dues,
        open: new Set(p.dues.filter((d) => (has === "receipt" ? p.e.receiptExpected && !p.stored.get(d)?.skippedAt && storedReceipt(p.stored.get(d)) === null : !p.stored.get(d)?.skippedAt && !p.stored.get(d)?.transactionId))),
      }));

    const receiptCandidates: MatchCandidate[] = receiptRows.flatMap((r) => {
      const receipt = receiptOf(r);
      if (receipt === null || effectiveHeader(r).currency !== "EUR") return [];
      const supplier = supplierKeysOf(r);
      const expenseIds = new Set(active.filter((p) => receiptOfExpense(p.e, supplier)).map((p) => p.e.id));
      if (expenseIds.size === 0) return [];
      receipts.set(r.id, receipt);
      return [{ id: r.id, day: receipt.day, cents: receipt.cents, expenseIds }];
    });
    receiptMatches = matchCandidates(matchable("receipt"), receiptCandidates);

    // Zuerst: die Zahlung, die im Bankabgleich schon dem Beleg des Termins zugeordnet ist.
    const receiptAt = new Map<string, string>();
    for (const p of active) {
      for (const due of p.dues) {
        const key = `${p.e.id}|${due}`;
        const receiptId = storedReceipt(p.stored.get(due))?.id ?? receiptMatches.get(key);
        if (receiptId !== undefined && !p.stored.get(due)?.transactionId) receiptAt.set(receiptId, key);
      }
    }
    const txById = new Map(txRows.map((t) => [t.id, t]));
    for (const ids of chunkIds([...receiptAt.keys()])) {
      const assigned = await dbInternal.bankAssignment.findMany({ where: { orgId, kind: "ASSIGN", undoneBy: { is: null }, incomingInvoiceId: { in: ids } }, select: { incomingInvoiceId: true, transactionId: true }, orderBy: { id: "asc" } });
      for (const a of assigned) {
        const key = receiptAt.get(a.incomingInvoiceId ?? "");
        const t = txById.get(a.transactionId);
        if (key === undefined || t === undefined || paymentMatches.has(key)) continue;
        paymentMatches.set(key, t.id);
        payments.set(t.id, paymentOf(t));
        txById.delete(t.id);
      }
    }
    const paymentCandidates: MatchCandidate[] = [...txById.values()].flatMap((t) => {
      const expenseIds = new Set(active.filter((p) => paymentOfExpense(p.e, t)).map((p) => p.e.id));
      if (expenseIds.size === 0) return [];
      payments.set(t.id, paymentOf(t));
      return [{ id: t.id, day: isoDayOf(t.bookingDate), cents: t.amountCents, expenseIds }];
    });
    const open = matchable("payment").map((m) => ({ ...m, open: new Set([...m.open].filter((d) => !paymentMatches.has(`${m.id}|${d}`))) }));
    for (const [key, id] of matchCandidates(open, paymentCandidates)) paymentMatches.set(key, id);
  }

  const found: Computed["found"] = [];
  const views = plans.map(({ e, interval, terms, stored, dues }): ExpenseView => {
    const days = [...new Set([...stored.keys(), ...dues])].sort();
    const occurrences = days.map((due): ExpenseOccurrence => {
      const key = `${e.id}|${due}`;
      const o = stored.get(due);
      const newReceipt = receiptMatches.get(key);
      const newPayment = paymentMatches.get(key);
      if (newReceipt !== undefined || newPayment !== undefined) {
        found.push({ expenseId: e.id, due, ...(newReceipt !== undefined ? { incomingInvoiceId: newReceipt } : {}), ...(newPayment !== undefined ? { transactionId: newPayment } : {}) });
      }
      const receipt = storedReceipt(o) ?? (newReceipt === undefined ? null : (receipts.get(newReceipt) ?? null));
      const payment = o?.transaction ? paymentOf(o.transaction) : newPayment === undefined ? null : (payments.get(newPayment) ?? null);
      const late = addIsoDays(due, MISSING_AFTER_DAYS) < today;
      const needsReceipt = e.receiptExpected && receipt === null;
      const needsPayment = payment === null && receipt?.paid !== true;
      const bankCovers = bankUntil !== null && bankUntil > addIsoDays(due, MISSING_AFTER_DAYS);
      const state: OccurrenceState =
        o?.skippedAt ? "SKIPPED"
        : !needsReceipt && !needsPayment ? "DONE"
        : !late ? (due > today ? "UPCOMING" : "WAITING")
        : needsReceipt ? (needsPayment && bankCovers ? "MISSING_BOTH" : "MISSING_RECEIPT")
        : bankCovers ? "MISSING_PAYMENT" : "WAITING";
      return { due, state, receipt, payment };
    });
    const remindOn = e.remindOn ? isoDayOf(e.remindOn) : null;
    return {
      id: e.id,
      name: e.name,
      status: e.status as ExpenseStatus,
      interval,
      amountCents: e.amountCents,
      receiptExpected: e.receiptExpected,
      cancelNote: e.cancelNote,
      costCenterId: e.costCenterId,
      remindOn,
      reminderDue: remindOn !== null && remindOn <= today && e.reminderDoneAt === null && e.status !== "ENDED",
      nextDue: e.status === "ACTIVE" ? nextDueDay(terms, today) : null,
      supplierContactId: e.supplierContactId,
      occurrences,
    };
  });
  return { views, found };
}

/** `until` (JJJJ-MM-TT): Termine bis zu diesem Tag mitliefern (Geldvorschau); sonst nur bis zum naechsten Zeitfenster. */
export async function listExpenses(orgId: string, now: Date = new Date(), until?: string): Promise<ExpenseView[]> {
  return (await compute(orgId, now, until)).views;
}

/** Haelt gefundene Belege und Zahlungen am Termin fest, damit spaetere Aenderungen an Betrag oder Termin sie nicht loesen. */
export async function syncExpenses(orgId: string, now: Date = new Date()): Promise<number> {
  const { found } = await compute(orgId, now);
  let saved = 0;
  for (const f of found) {
    const { expenseId, due, ...links } = f;
    const dueOn = isoDayDate(due);
    try {
      await dbInternal.recurringExpenseOccurrence.upsert({ where: { expenseId_dueOn: { expenseId, dueOn } }, create: { orgId, expenseId, dueOn, ...links }, update: links, select: { id: true } });
      saved++;
    } catch (e) {
      // Gleichzeitig von einem anderen Lauf festgehalten.
      if (!(e instanceof Object && "code" in e && e.code === "P2002")) throw e;
    }
  }
  return saved;
}

/** Fuer "Zu erledigen" und Meldungen: Ausgaben, zu denen etwas fehlt, und erreichte Erinnerungen. */
export function expenseTodos(views: readonly ExpenseView[]): { missing: { expense: ExpenseView; occurrence: ExpenseOccurrence }[]; reminders: ExpenseView[] } {
  return {
    missing: views.flatMap((expense) => (expense.status === "ACTIVE" ? expense.occurrences.filter((o) => MISSING_STATES.has(o.state)).map((occurrence) => ({ expense, occurrence })) : [])),
    reminders: views.filter((v) => v.reminderDue),
  };
}
