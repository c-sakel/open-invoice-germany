/**
 * Schon eingetragene Zahlungen auf dem PayPal-Konto: Ein Onlineshop (`recordPayments`) oder ein Zahlungsanbieter hat die Zahlung
 * bereits als bezahlt eingetragen, spaeter kommt derselbe Betrag noch einmal als Umsatz aus PayPal. Hier wird er erkannt und
 * mit der vorhandenen Zahlung verbunden, statt eine zweite anzulegen.
 *
 * Erkennen (`recordedHits`, nur lesend), nur Eingaenge in Euro auf dem PayPal-Konto:
 * 1. Vorgangsnummer: `ShopOrder.transactionId` bzw. `PaymentProviderAttempt.paypalRef` = `endToEndId` des Umsatzes.
 * 2. Sonst Bestellnummer im Text, gleicher Betrag, Zahlungsart PayPal, hoechstens `MATCH_DAYS` Tage Abstand und genau ein Treffer.
 * Nur wenn die Zahlung wirklich eingetragen ist, wird verbunden (READY). Traegt der Shop sie erst noch ein (PENDING) oder weicht
 * der Betrag ab (AMOUNT), bleibt der Umsatz offen, und die Uebernahme als neue Zahlung wird abgelehnt (`assertNotRecordedWithinTx`).
 *
 * Verbinden (`linkRecordedPayments`, beliebig oft): `BankAssignment` mit Ziel RECORDED und `recordedKey`. Mit Buchhaltung bucht es
 * PayPal-Konto an das Geldkonto, auf dem die Zahlung steht (meist Geldtransit); der Geldtransit ist danach ausgeglichen. Steht sie
 * schon auf dem PayPal-Konto, gibt es keine Buchung (`reason` nennt das). Ohne Buchhaltung wird nur verbunden; wird sie spaeter
 * eingeschaltet, holt der naechste Lauf die Buchung nach. Hat ein Mensch eine Verbindung zurueckgenommen, wird dieses Paar nie
 * wieder verbunden und auch nicht mehr gesperrt.
 *
 * Erstattungen (Ausgaenge) werden nicht verbunden; die Zahlung ist trotz Erstattung eingegangen und wird weiter verbunden.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { describeError } from "@/lib/safe-error";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";
import { assertAllocationInvariantWithinTx } from "@/domain/accounting/bank/invariant";
import { resolveBankMoneyAccount } from "@/domain/accounting/bank/money-accounts";
import { assertBookableWithinTx } from "@/domain/accounting/journal/bookable";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { planDay } from "@/domain/accounting/posting/bank";
import { journalText } from "@/domain/accounting/posting/journal-common";
import { paypalRefOf } from "@/lib/payment/types";
import { PAYPAL_ACCOUNT_ID } from "./csv/paypal";
import { orderNumberHit, usableOrderNumber } from "./match";

type Tx = Prisma.TransactionClient;

/** Ziel der Zuordnung; nie ueber Eingaben erreichbar. */
export const RECORDED_TARGET = "RECORDED";
/** Abstand zwischen Bezahltag der Bestellung und Buchungstag bei der Suche ueber die Bestellnummer. */
const MATCH_DAYS = 7;
const DAY_MS = 86_400_000;
const BLOCK = 200;
const MAX_LINK = 2_000;
const MAX_SUPPLEMENT = 1_000;
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
const SAME_ACCOUNT_REASON = "Ohne Buchung: Die Zahlung steht schon auf diesem Konto.";
/** Zahlungsanbieter mit eigener Nummer fuer PayPal-Zahlungen. */
const ONLINE = ["MOLLIE", "STRIPE"];

export type RecordedState = "READY" | "PENDING" | "AMOUNT";

export interface RecordedHit {
  /** `order:<Bestellung>` oder `payment:<Zahlung>`. */
  key: string;
  state: RecordedState;
  /** Anzeige, z. B. „Bestellung 1042, Rechnung RE-2027-0007“. */
  label: string;
  /** Herkunft der vorhandenen Zahlungsbuchung. */
  origin: "PAYMENT" | "INCOME_PAYMENT";
  originIds: string[];
}

const TX_SELECT = {
  id: true, status: true, amountCents: true, allocatedCents: true, currency: true, bookingDate: true, accountIban: true, remittance: true, endToEndId: true,
} as const satisfies Prisma.BankTransactionSelect;
type TxRow = Prisma.BankTransactionGetPayload<{ select: typeof TX_SELECT }>;

const CANDIDATE = { accountIban: PAYPAL_ACCOUNT_ID, direction: "CRDT", kind: "REGULAR", currency: "EUR" } as const;
const ACTIVE_LINK = { kind: "ASSIGN", target: RECORDED_TARGET, undoneBy: { is: null } } as const satisfies Prisma.BankAssignmentWhereInput;

const ORDER_SELECT = {
  id: true, number: true, grossCents: true, transactionId: true, paidAt: true, orderedAt: true, state: true, paymentAt: true, invoiceId: true, incomeId: true,
  connection: { select: { recordPayments: true, status: true } },
  invoice: { select: { number: true, status: true } },
  income: { select: { number: true, status: true } },
  refunds: { select: { id: true }, take: 1 },
} as const satisfies Prisma.ShopOrderSelect;
type OrderRow = Prisma.ShopOrderGetPayload<{ select: typeof ORDER_SELECT }>;

const orderDay = (o: OrderRow): number => (o.paidAt ?? o.orderedAt).getTime();

/** Bestellungen ueber ihre Nummer: nur wenn genau eine zum Umsatz passt. */
function byOrderNumber(txs: readonly TxRow[], orders: readonly OrderRow[]): Map<string, OrderRow> {
  const out = new Map<string, OrderRow>();
  for (const t of txs) {
    const ref = paypalRefOf(t.endToEndId);
    const hits = orders.filter((o) => {
      if (o.grossCents !== t.amountCents || Math.abs(orderDay(o) - t.bookingDate.getTime()) > MATCH_DAYS * DAY_MS) return false;
      // Die Bestellung nennt eine andere Vorgangsnummer: eine andere Zahlung.
      const own = paypalRefOf(o.transactionId);
      if (own !== null && own !== ref) return false;
      const number = usableOrderNumber(o.number);
      return number !== null && orderNumberHit(t.remittance, number) === "EXACT";
    });
    if (hits.length === 1) out.set(t.id, hits[0]!);
  }
  return out;
}

interface Settled {
  origin: RecordedHit["origin"];
  ids: string[];
}

/** Vom Shop eingetragene Zahlungen je Bestellung. Nach einer Erstattung zaehlt auch die zurueckgenommene: Das Geld war da. */
async function settledOrders(client: Tx, orgId: string, orders: readonly OrderRow[]): Promise<Map<string, Settled>> {
  const out = new Map<string, Settled>();
  const withInvoice = orders.filter((o) => o.invoiceId !== null);
  const withIncome = orders.filter((o) => o.incomeId !== null && o.paymentAt !== null);
  const payments = withInvoice.length === 0 ? [] : await client.payment.findMany({ where: { provider: "SHOP", providerPaymentId: { in: withInvoice.map((o) => o.id) }, kind: "PAYMENT", invoice: { orgId } }, select: { id: true, providerPaymentId: true, amountCents: true } });
  const reversed = payments.length === 0 ? [] : await client.payment.groupBy({ by: ["reversesPaymentId"], where: { kind: "REVERSAL", reversesPaymentId: { in: payments.map((p) => p.id) } }, _sum: { amountCents: true } });
  const back = new Map(reversed.map((r) => [r.reversesPaymentId, Math.abs(r._sum.amountCents ?? 0)]));
  for (const o of withInvoice) {
    const p = payments.find((x) => x.providerPaymentId === o.id);
    if (p && ((back.get(p.id) ?? 0) < p.amountCents || o.refunds.length > 0)) out.set(o.id, { origin: "PAYMENT", ids: [p.id] });
  }
  const incomePayments = withIncome.length === 0 ? [] : await client.externalIncomePayment.findMany({
    where: { orgId, incomeId: { in: withIncome.map((o) => o.incomeId!) }, method: "ONLINE", reversesPaymentId: null, bankAssignment: { is: null } },
    select: { id: true, incomeId: true, reversedBy: { select: { id: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  for (const o of withIncome) {
    const own = incomePayments.filter((p) => p.incomeId === o.incomeId);
    const usable = own.some((p) => p.reversedBy === null) ? own.filter((p) => p.reversedBy === null) : o.refunds.length > 0 ? own : [];
    if (usable.length > 0) out.set(o.id, { origin: "INCOME_PAYMENT", ids: usable.map((p) => p.id) });
  }
  return out;
}

/** Traegt der Shop diese Zahlung noch ein? (Bestellung noch nicht uebernommen oder ihr Beleg noch Entwurf) */
function stillPending(o: OrderRow): boolean {
  if (!o.connection.recordPayments || o.connection.status !== "ACTIVE" || o.paymentAt !== null || o.paidAt === null) return false;
  return o.state === "OPEN" || o.state === "WAITING" || o.invoice?.status === "DRAFT" || o.income?.status === "DRAFT";
}

function orderLabel(o: OrderRow): string {
  const doc = o.invoice?.number ? `, Rechnung ${o.invoice.number}` : o.income?.number ? `, Einnahme ${o.income.number}` : "";
  return `Bestellung ${o.number}${doc}`.slice(0, 200);
}

/** Erkennt unter diesen offenen Umsaetzen der Firma die schon eingetragenen Zahlungen. Nur lesend, hoechstens 1.000 je Aufruf. */
export async function recordedHits(orgId: string, txIds: readonly string[], client: Tx = dbInternal): Promise<Map<string, RecordedHit>> {
  const out = new Map<string, RecordedHit>();
  const ids = [...new Set(txIds)].slice(0, 1_000);
  if (ids.length === 0) return out;
  const txs = await client.bankTransaction.findMany({ where: { orgId, id: { in: ids }, ...CANDIDATE, status: { in: ["OPEN", "PARTIAL"] } }, select: TX_SELECT, orderBy: [{ bookingDate: "asc" }, { id: "asc" }] });
  if (txs.length === 0) return out;

  const refs = [...new Set(txs.flatMap((t) => (t.endToEndId ? [t.endToEndId.trim()] : [])))];
  const [direct, attempts] = await Promise.all([
    refs.length === 0 ? [] : client.shopOrder.findMany({ where: { orgId, currency: "EUR", transactionId: { in: refs } }, select: ORDER_SELECT, orderBy: { id: "asc" } }),
    refs.length === 0 ? [] : client.paymentProviderAttempt.findMany({ where: { orgId, currency: "EUR", provider: { in: ONLINE }, paypalRef: { in: refs } }, select: { provider: true, providerObjectId: true, providerPaymentRef: true, paypalRef: true, amountCents: true }, orderBy: { id: "asc" } }),
  ]);
  const orderOf = new Map<string, OrderRow>();
  for (const t of txs) {
    const own = direct.filter((o) => o.transactionId === t.endToEndId?.trim());
    if (own.length === 1) orderOf.set(t.id, own[0]!);
  }

  const rest = txs.filter((t) => !orderOf.has(t.id) && !attempts.some((a) => a.paypalRef === t.endToEndId?.trim()));
  if (rest.length > 0) {
    const days = rest.map((t) => t.bookingDate.getTime());
    const window = { gte: new Date(Math.min(...days) - MATCH_DAYS * DAY_MS), lte: new Date(Math.max(...days) + (MATCH_DAYS + 1) * DAY_MS) };
    const orders = await client.shopOrder.findMany({
      where: { orgId, currency: "EUR", paymentMethod: "PAYPAL", grossCents: { in: [...new Set(rest.map((t) => t.amountCents))] }, OR: [{ paidAt: window }, { paidAt: null, orderedAt: window }] },
      select: ORDER_SELECT, orderBy: { id: "asc" }, take: 5_000,
    });
    for (const [id, o] of byOrderNumber(rest, orders)) orderOf.set(id, o);
  }

  const settled = await settledOrders(client, orgId, [...new Map([...orderOf.values()].map((o) => [o.id, o])).values()]);
  for (const t of txs) {
    const o = orderOf.get(t.id);
    if (o !== undefined) {
      const s = settled.get(o.id);
      if (s === undefined && !stillPending(o)) continue;
      out.set(t.id, { key: `order:${o.id}`, state: s === undefined ? "PENDING" : o.grossCents === t.amountCents ? "READY" : "AMOUNT", label: orderLabel(o), origin: s?.origin ?? "PAYMENT", originIds: s?.ids ?? [] });
      continue;
    }
    const a = attempts.filter((x) => x.paypalRef === t.endToEndId?.trim());
    if (a.length !== 1) continue;
    const ref = a[0]!.providerPaymentRef ?? a[0]!.providerObjectId;
    const p = ref === null ? null : await client.payment.findFirst({ where: { provider: a[0]!.provider, providerPaymentId: ref, kind: "PAYMENT", invoice: { orgId } }, select: { id: true, invoice: { select: { number: true } } } });
    if (p === null) continue;
    out.set(t.id, { key: `payment:${p.id}`, state: a[0]!.amountCents === t.amountCents ? "READY" : "AMOUNT", label: `Online-Zahlung${p.invoice.number ? `, Rechnung ${p.invoice.number}` : ""}`, origin: "PAYMENT", originIds: [p.id] });
  }
  if (out.size === 0) return out;

  // Schon mit einem anderen Umsatz verbunden, oder von einem Menschen an diesem Umsatz zurueckgenommen.
  const links = await client.bankAssignment.findMany({
    where: { orgId, target: RECORDED_TARGET, kind: "ASSIGN", recordedKey: { in: [...new Set([...out.values()].map((h) => h.key))] } },
    select: { transactionId: true, recordedKey: true, undoneBy: { select: { id: true } } },
  });
  // Passt dieselbe Zahlung zu zwei Umsaetzen, gehoert sie zum ersten; der zweite ist eine weitere Zahlung des Kunden.
  const claimed = new Set<string>();
  for (const [id, h] of out) {
    const taken = links.some((l) => l.recordedKey === h.key && (l.undoneBy === null ? l.transactionId !== id : l.transactionId === id));
    if (taken || claimed.has(h.key)) out.delete(id);
    else claimed.add(h.key);
  }
  return out;
}

/** Warum ein erkannter Umsatz noch nicht verbunden ist (Anzeige). */
export type RecordedWait = "PENDING" | "AMOUNT" | "NOT_POSTED" | "ACCOUNT_UNCLEAR" | "PARTLY" | AccountingErrorCode;

type BookingPlan = { kind: "NONE"; reason: string | null } | { kind: "WAIT"; code: RecordedWait } | { kind: "ENTRY"; debit: number; credit: number; day: Date };

/** Welche Buchung gehoert zur Verbindung? `readOnly` fuer den Hinweis in der Liste. */
async function planBooking(client: Tx, orgId: string, t: Pick<TxRow, "bookingDate" | "accountIban">, hit: Pick<RecordedHit, "origin" | "originIds">, now: Date, readOnly: boolean): Promise<BookingPlan> {
  const s = await client.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  if (!s || !s.enabled || s.setupCompletedAt === null) return { kind: "NONE", reason: null };
  const day = planDay(t.bookingDate.toISOString().slice(0, 10));
  if (s.bookkeepingStart !== null && day.getTime() < s.bookkeepingStart.getTime()) return { kind: "NONE", reason: null };
  const entries = await client.journalEntry.findMany({
    where: { orgId, origin: hit.origin, originId: { in: hit.originIds }, reversesEntryId: null },
    select: { reversedBy: { select: { id: true } }, lines: { where: { side: "D", ledgerAccount: { OR: [{ kind: "MONEY" }, { systemKey: { in: ["BANK", "TRANSIT"] } }] } }, select: { accountNumber: true } } },
    orderBy: [{ fiscalYear: "desc" }, { seq: "desc" }],
  });
  const entry = entries.find((e) => e.reversedBy === null) ?? entries[0];
  if (entry === undefined) return { kind: "WAIT", code: "NOT_POSTED" };
  const accounts = [...new Set(entry.lines.map((l) => l.accountNumber))];
  if (accounts.length !== 1) return { kind: "WAIT", code: "ACCOUNT_UNCLEAR" };
  try {
    const debit = await resolveBankMoneyAccount(client, orgId, t.accountIban);
    if (debit === accounts[0]) return { kind: "NONE", reason: SAME_ACCOUNT_REASON };
    await assertBookableWithinTx(client, orgId, day, "POST", { now, readOnly });
    return { kind: "ENTRY", debit, credit: accounts[0]!, day };
  } catch (e) {
    if (e instanceof AccountingError) return { kind: "WAIT", code: e.code };
    throw e;
  }
}

async function writeEntry(tx: Tx, orgId: string, plan: Extract<BookingPlan, { kind: "ENTRY" }>, assignmentId: string, amountCents: number, label: string, opts: { actor: string; now: Date }): Promise<string> {
  const entry = await writeJournalEntryWithinTx(
    tx,
    orgId,
    {
      origin: "BANK",
      originId: assignmentId,
      documentDate: plan.day,
      bookingDate: plan.day,
      text: journalText(`PayPal ${label}`) || "PayPal",
      lines: [
        { accountNumber: plan.debit, side: "D", amountCents },
        { accountNumber: plan.credit, side: "C", amountCents },
      ],
    },
    opts,
  );
  return entry.id;
}

async function linkOne(orgId: string, txId: string, opts: { actor: string; now: Date }): Promise<boolean> {
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "BankTransaction", txId, orgId);
      const hit = (await recordedHits(orgId, [txId], tx)).get(txId);
      const t = await tx.bankTransaction.findFirst({ where: { id: txId, orgId, status: "OPEN", allocatedCents: 0 }, select: TX_SELECT });
      if (hit?.state !== "READY" || t === null) return false;
      // Gegenumsatz einer Umbuchung gehoert schon zu einem anderen Umsatz.
      if (await tx.bankAssignment.findFirst({ where: { orgId, kind: "ASSIGN", undoneBy: { is: null }, counterpartTransactionId: txId }, select: { id: true } })) return false;
      const plan = await planBooking(tx, orgId, t, hit, opts.now, false);
      if (plan.kind === "WAIT") return false;

      const id = randomUUID();
      const journalEntryId = plan.kind === "ENTRY" ? await writeEntry(tx, orgId, plan, id, t.amountCents, hit.label, opts) : null;
      await tx.bankAssignment.create({
        data: { id, orgId, transactionId: txId, kind: "ASSIGN", target: RECORDED_TARGET, amountCents: t.amountCents, recordedKey: hit.key, text: hit.label, journalEntryId, reason: plan.kind === "NONE" ? plan.reason : null, createdBy: opts.actor },
        select: { id: true },
      });
      const upd = await tx.bankTransaction.updateMany({ where: { id: txId, orgId, status: "OPEN", allocatedCents: 0 }, data: { status: "MATCHED", allocatedCents: t.amountCents } });
      if (upd.count === 0) throw new AccountingError("BANK_CONFLICT");
      await assertAllocationInvariantWithinTx(tx, orgId, txId);
      await appendChangeLog(tx, {
        orgId, entity: "BANK_TRANSACTION", entityId: txId, action: "ASSIGN", actor: opts.actor, at: opts.now,
        diff: { assignmentIds: [id], targets: [RECORDED_TARGET], amountsCents: [t.amountCents], recordedKey: hit.key, journalEntryIds: [journalEntryId], allocatedCents: t.amountCents, status: "MATCHED", channel: "scheduler" },
      });
      await logActivity(tx, { orgId, entityType: "BANK_TRANSACTION", entityId: txId, type: "BANK_MATCH_CONFIRMED", actor: opts.actor, at: opts.now, data: { assignmentIds: [id], targets: [RECORDED_TARGET], amountsCents: [t.amountCents], allocatedCents: t.amountCents } });
      return true;
    }, TX_OPTIONS),
  );
}

/** Buchung einer Verbindung nachholen, die ohne Buchhaltung entstanden ist. */
async function supplementOne(orgId: string, assignmentId: string, opts: { actor: string; now: Date }): Promise<boolean> {
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const a = await tx.bankAssignment.findFirst({ where: { id: assignmentId, orgId, ...ACTIVE_LINK, journalEntryId: null, reason: null }, select: { id: true, amountCents: true, recordedKey: true, text: true, transactionId: true, transaction: { select: { bookingDate: true, accountIban: true } } } });
      if (a === null || a.recordedKey === null) return false;
      const source = await sourceOfKey(tx, orgId, a.recordedKey);
      if (source === null) return false;
      const plan = await planBooking(tx, orgId, a.transaction, source, opts.now, false);
      if (plan.kind === "WAIT" || (plan.kind === "NONE" && plan.reason === null)) return false;
      const journalEntryId = plan.kind === "ENTRY" ? await writeEntry(tx, orgId, plan, a.id, a.amountCents, a.text ?? "", opts) : null;
      await tx.bankAssignment.updateMany({ where: { id: a.id, orgId, journalEntryId: null }, data: journalEntryId !== null ? { journalEntryId } : { reason: SAME_ACCOUNT_REASON } });
      await appendChangeLog(tx, { orgId, entity: "BANK_TRANSACTION", entityId: a.transactionId, action: "ASSIGN", actor: opts.actor, at: opts.now, diff: { assignmentIds: [a.id], targets: [RECORDED_TARGET], journalEntryIds: [journalEntryId], supplemented: true } });
      return journalEntryId !== null;
    }, TX_OPTIONS),
  );
}

async function sourceOfKey(client: Tx, orgId: string, key: string): Promise<Pick<RecordedHit, "origin" | "originIds"> | null> {
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "payment") return { origin: "PAYMENT", originIds: [id] };
  const order = await client.shopOrder.findFirst({ where: { id, orgId }, select: ORDER_SELECT });
  const s = order === null ? undefined : (await settledOrders(client, orgId, [order])).get(order.id);
  return s === undefined ? null : { origin: s.origin, originIds: s.ids };
}

/** Verbindet alle offenen PayPal-Umsaetze der Firma mit schon eingetragenen Zahlungen. Wirft nie; ein Fehler haelt die anderen nicht auf. */
export async function linkRecordedPayments(orgId: string, options: { now?: Date; actor?: string } = {}): Promise<{ linked: number; booked: number }> {
  const opts = { actor: options.actor ?? "system", now: options.now ?? new Date() };
  const result = { linked: 0, booked: 0 };
  const attempt = async (run: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await run();
    } catch (e) {
      console.error("PayPal-Umsatz nicht mit der eingetragenen Zahlung verbunden", describeError(e));
      return false;
    }
  };
  try {
    const open = await dbInternal.bankTransaction.findMany({ where: { orgId, ...CANDIDATE, status: "OPEN", allocatedCents: 0 }, select: { id: true }, orderBy: [{ bookingDate: "desc" }, { id: "desc" }], take: MAX_LINK });
    for (let i = 0; i < open.length; i += BLOCK) {
      const hits = await recordedHits(orgId, open.slice(i, i + BLOCK).map((t) => t.id));
      for (const [id, hit] of hits) if (hit.state === "READY" && (await attempt(() => linkOne(orgId, id, opts)))) result.linked += 1;
    }
    const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, bookkeepingStart: true } });
    if (settings?.enabled && settings.bookkeepingStart !== null) {
      const day = new Date(settings.bookkeepingStart.getTime() - DAY_MS);
      const rows = await dbInternal.bankAssignment.findMany({ where: { orgId, ...ACTIVE_LINK, journalEntryId: null, reason: null, transaction: { bookingDate: { gte: day } } }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: MAX_SUPPLEMENT });
      for (const r of rows) if (await attempt(() => supplementOne(orgId, r.id, opts))) result.booked += 1;
    }
  } catch (e) {
    console.error("PayPal-Umsaetze: Abgleich mit eingetragenen Zahlungen fehlgeschlagen", describeError(e));
  }
  return result;
}

const WAIT_TEXT: Partial<Record<RecordedWait, string>> = {
  PENDING: "Der Onlineshop trägt die Zahlung selbst ein, sobald die Bestellung übernommen ist.",
  AMOUNT: "Der Betrag ist aber ein anderer. Prüfe die Bestellung und ordne die Zahlung als „Zwischen eigenen Konten“ zu.",
  NOT_POSTED: "Sie wird verbunden, sobald die eingetragene Zahlung gebucht ist. Dauert das länger, schau unter „Buchungen klären“.",
  ACCOUNT_UNCLEAR: "Ihr Geldkonto ist nicht eindeutig. Ordne die Zahlung als „Zwischen eigenen Konten“ zu.",
  PARTLY: "Ein Teil ist schon zugeordnet. Ordne den Rest als „Zwischen eigenen Konten“ zu.",
  MONEY_ACCOUNT_MISSING: "Für dein PayPal-Konto fehlt noch das Geldkonto in der Buchhaltung. Danach wird sie von selbst verbunden.",
  PERIOD_CLOSED: "Der Monat ist schon abgeschlossen. Öffne ihn wieder, dann wird sie von selbst verbunden.",
  FISCAL_YEAR_MISSING: "Das Geschäftsjahr fehlt noch. Danach wird sie von selbst verbunden.",
};

export interface RecordedNote {
  label: string;
  /** Warum noch nicht verbunden; `null` = wird beim naechsten Lauf verbunden. */
  text: string | null;
}

/** Hinweise fuer offene Zeilen der Bankliste. */
export async function recordedNotes(orgId: string, txIds: readonly string[], now: Date = new Date()): Promise<Map<string, RecordedNote>> {
  const out = new Map<string, RecordedNote>();
  const hits = await recordedHits(orgId, txIds);
  if (hits.size === 0) return out;
  const rows = await dbInternal.bankTransaction.findMany({ where: { orgId, id: { in: [...hits.keys()] } }, select: TX_SELECT });
  for (const t of rows) {
    const hit = hits.get(t.id)!;
    let code: RecordedWait | null = hit.state === "READY" ? (t.allocatedCents > 0 ? "PARTLY" : null) : hit.state;
    if (code === null) {
      const plan = await planBooking(dbInternal, orgId, t, hit, now, true);
      if (plan.kind === "WAIT") code = plan.code;
    }
    out.set(t.id, { label: hit.label, text: code === null ? null : (WAIT_TEXT[code] ?? "Sie lässt sich gerade nicht verbinden. Ordne sie als „Zwischen eigenen Konten“ zu.") });
  }
  return out;
}

export function recordedText(label: string): string {
  return `Diese Zahlung ist schon eingetragen (${label}). Sie wird von selbst verbunden und kann nicht noch einmal gebucht werden.`;
}

/** Sperre vor jeder neuen Zahlung aus einem Bankumsatz: `null` = frei, sonst der Hinweis mit Bestellung oder Rechnung. */
export async function recordedLockWithinTx(tx: Tx, orgId: string, txId: string): Promise<string | null> {
  const hit = (await recordedHits(orgId, [txId], tx)).get(txId);
  return hit === undefined ? null : recordedText(hit.label);
}
