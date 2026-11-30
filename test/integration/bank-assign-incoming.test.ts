/**
 * Bankzuordnung auf der Eingangsseite: Belastung bezahlt offen gebuchte Eingangsbelege (voll, Teil, Skonto mit
 * Vorsteuerkorrektur, mehrere Belege je Umsatz), Gutschrift-Erstattung (CRDT), ungebuchter Beleg sofort bezahlt (D7),
 * Rücknahme, Sperren direkter Korrekturen (BOOKED_VIA_BANK), Geldkonto einer Kasse/mit IBAN, Wiederholung.
 * Je Zuordnung genau eine Geldbuchung, nie zusätzlich BANK (A5). Testjahr 2463.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { checkAllocationInvariantWithinTx } from "@/domain/accounting/bank/invariant";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice, MONEY_ACCOUNT_VIA_BANK_HINT, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { suggestDebitMatches } from "@/domain/accounting/bank/suggest-debit";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { bookedIncomingFixture, mkIncoming, systemAccount } from "../helpers/accounting-incoming";
import { TEST_IBANS, assignmentsOf, linesOf, mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2463;
const NOW = new Date("2463-06-01T08:00:00.000Z");
const opts = { now: NOW, createdBy: "user" as const };
const key = () => `k-${randomUUID()}`;
const REASON = "Zuordnung war falsch, bitte neu";
const LINES: AllocationLineInput[] = [
  { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" },
  { categoryKey: "FACHLITERATUR", netCents: 5000, taxCode: "VST7" },
];
const GROSS = 11900 + 5350;
const SMALL: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19" }];
const SMALL_GROSS = 5950;

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let payables: number;
let vst19: number;
let vst7: number;
let office: number;
let books: number;

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    throw e;
  }
  return "OK";
};

const payLine = (incomingInvoiceId: string, amountCents: number, skontoCents = 0) => ({ target: "INCOMING_PAYMENT", incomingInvoiceId, amountCents, skontoCents });
const paidLine = (incomingInvoiceId: string, amountCents: number) => ({ target: "INCOMING_PAID", incomingInvoiceId, amountCents });

async function assign(txId: string, expected: number, lines: unknown[], idem = key(), orgId = o.orgId) {
  return assignBankTransaction(orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: idem, assignments: lines }, "tester", opts);
}
const undo = (txId: string, assignmentId: string, idem = key()) => undoBankAssignment(o.orgId, txId, { assignmentId, reason: REASON, idempotencyKey: idem }, "tester", { now: NOW });
const booked = (extra: Partial<Parameters<typeof bookedIncomingFixture>[0]> = {}) => bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: NOW, ...extra });

/** Ungebuchter, kontierter Beleg (für INCOMING_PAID). */
async function allocated(lines: AllocationLineInput[] = LINES, gross = GROSS, extra: { docType?: "INVOICE" | "CREDIT_NOTE"; orgId?: string } = {}): Promise<string> {
  const orgId = extra.orgId ?? o.orgId;
  const id = await mkIncoming(orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: gross, docType: extra.docType ?? "INVOICE" });
  await saveIncomingAllocation(orgId, id, { lines }, "tester", { now: NOW });
  return id;
}

async function categoryAccount(orgId: string, k: string): Promise<number> {
  const c = await dbInternal.bookingCategory.findFirstOrThrow({ where: { orgId, key: k }, select: { ledgerAccount: { select: { number: true } } } });
  if (!c.ledgerAccount) throw new Error(`Kategorie ${k} ohne Konto`);
  return c.ledgerAccount.number;
}

/** Saldo (Soll − Haben) eines Kontos über die Belegbuchung und alle sie ausgleichenden Buchungen. */
async function docBalance(entryId: string, accountNumber: number): Promise<number> {
  const lines = await dbInternal.journalLine.findMany({ where: { accountNumber, OR: [{ entryId }, { settlesEntryId: entryId }] }, select: { side: true, amountCents: true } });
  return lines.reduce((s, l) => s + (l.side === "D" ? l.amountCents : -l.amountCents), 0);
}

const openOf = async (incomingId: string) => (await getIncomingAccounting(o.orgId, incomingId)).openCents;
const bankEntries = (originId: string) => dbInternal.journalEntry.count({ where: { origin: "BANK", originId } });
const invariant = (txId: string) => dbInternal.$transaction((tx) => checkAllocationInvariantWithinTx(tx, o.orgId, txId));
const docState = (id: string) => dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { bookedEntryId: true, bookingMode: true } });

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: YEAR, name: "Bank Eingang" });
  other = await mkBankAccountingOrg({ year: YEAR, name: "Bank Eingang Fremd" });
  payables = await systemAccount(o.orgId, "PAYABLES");
  vst19 = await systemAccount(o.orgId, "INPUT_VAT_19");
  vst7 = await systemAccount(o.orgId, "INPUT_VAT_7");
  office = await categoryAccount(o.orgId, "BUEROBEDARF");
  books = await categoryAccount(o.orgId, "FACHLITERATUR");
}, 120_000);

describe("INCOMING_PAYMENT", () => {
  it("Vollzahlung: offen 0, Kreditor ausgeglichen, eine Zahlungsbuchung, keine BANK-Buchung", async () => {
    const { incomingId, entryId, supplierContactId } = await booked();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-20", direction: "DBIT" });
    const r = await assign(txId, 0, [payLine(incomingId, GROSS)]);
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: GROSS, restCents: 0 });
    const a = r.assignments[0]!;
    expect(await openOf(incomingId)).toBe(0);
    expect(await docBalance(entryId, payables)).toBe(0);

    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: a.journalEntryId! }, select: { origin: true, originId: true, bookingDate: true } });
    expect(entry).toEqual({ origin: "INCOMING_PAYMENT", originId: a.id, bookingDate: berlinMidnight(YEAR, 3, 20) });
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [payables, "D", GROSS],
      [o.bank, "C", GROSS],
    ]);
    const line = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId: a.journalEntryId!, accountNumber: payables }, select: { customerId: true, settlesEntryId: true } });
    expect(line).toEqual({ customerId: supplierContactId, settlesEntryId: entryId });
    expect(await bankEntries(a.id)).toBe(0);

    const payment = await dbInternal.incomingPayment.findUniqueOrThrow({ where: { id: a.id }, select: { incomingInvoiceId: true, amountCents: true, skontoCents: true, paidAt: true, moneyAccountNumber: true, journalEntryId: true } });
    expect(payment).toEqual({ incomingInvoiceId: incomingId, amountCents: GROSS, skontoCents: 0, paidAt: berlinMidnight(YEAR, 3, 20), moneyAccountNumber: o.bank, journalEntryId: a.journalEntryId });
    const rows = await dbInternal.bankAssignment.findMany({ where: { transactionId: txId }, select: { target: true, incomingInvoiceId: true, incomingPaymentId: true, journalEntryId: true, amountCents: true } });
    expect(rows).toEqual([{ target: "INCOMING_PAYMENT", incomingInvoiceId: incomingId, incomingPaymentId: a.id, journalEntryId: a.journalEntryId, amountCents: GROSS }]);
    expect(await invariant(txId)).toMatchObject({ ok: true });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entityId: incomingId, action: "PAYMENT" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ paymentId: a.id, amountCents: GROSS, moneyAccountNumber: o.bank, openCents: 0, via: "BANK" });
  });

  it("Skonto 2 %: vorgeschlagen und gebucht, Aufwand und Vorsteuer anteilig gemindert", async () => {
    const { incomingId, entryId } = await booked();
    await dbInternal.incomingInvoice.update({
      where: { id: incomingId },
      data: { paymentJson: JSON.stringify({ means: [], terms: "#SKONTO#TAGE=14#PROZENT=2.00#\n", dueDate: null, remittance: null }) },
      select: { id: true },
    });
    const skonto = 345;
    const txId = await mkAccountingTx(o, { amountCents: GROSS - skonto, day: "2463-03-20", direction: "DBIT" });
    const s = (await suggestDebitMatches(o.orgId, [txId])).get(txId) ?? [];
    const mine = s.find((x) => x.incomingInvoiceId === incomingId);
    expect(mine).toMatchObject({ target: "INCOMING_PAYMENT", paymentCents: GROSS - skonto, skontoCents: skonto });
    expect(mine?.reasons).toContain("SKONTO");

    const r = await assign(txId, 0, [payLine(incomingId, mine!.paymentCents, mine!.skontoCents)]);
    expect(r.transaction.status).toBe("MATCHED");
    expect(await openOf(incomingId)).toBe(0);
    expect(await docBalance(entryId, payables)).toBe(0);
    expect(await docBalance(entryId, o.bank)).toBe(-(GROSS - skonto));
    expect(await docBalance(entryId, office)).toBe(10000 - 200);
    expect(await docBalance(entryId, books)).toBe(5000 - 100);
    expect(await docBalance(entryId, vst19)).toBe(1900 - 38);
    expect(await docBalance(entryId, vst7)).toBe(350 - 7);
    expect(await dbInternal.incomingPayment.findUniqueOrThrow({ where: { id: r.assignments[0]!.id }, select: { amountCents: true, skontoCents: true } })).toEqual({ amountCents: GROSS - skonto, skontoCents: skonto });
    expect(await invariant(txId)).toMatchObject({ ok: true });
  });

  it("zwei Belege mit einer Belastung: je Beleg eine Zahlung und Buchung", async () => {
    const a = await booked();
    const b = await booked({ lines: SMALL });
    const txId = await mkAccountingTx(o, { amountCents: GROSS + SMALL_GROSS, day: "2463-03-21", direction: "DBIT" });
    const r = await assign(txId, 0, [payLine(a.incomingId, GROSS), payLine(b.incomingId, SMALL_GROSS)]);
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: GROSS + SMALL_GROSS });
    expect(r.assignments.map((x) => x.target)).toEqual(["INCOMING_PAYMENT", "INCOMING_PAYMENT"]);
    expect(new Set(r.assignments.map((x) => x.journalEntryId)).size).toBe(2);
    expect([await openOf(a.incomingId), await openOf(b.incomingId)]).toEqual([0, 0]);
    expect(await docBalance(b.entryId, payables)).toBe(0);
    expect(await invariant(txId)).toMatchObject({ ok: true });
  });

  it("Teilzahlung: Beleg bleibt offen, Rest später; Umsatz teils zugeordnet bleibt PARTIAL; Überzahlung abgelehnt", async () => {
    const { incomingId, entryId } = await booked();
    const t1 = await mkAccountingTx(o, { amountCents: 10000, day: "2463-03-22", direction: "DBIT" });
    await assign(t1, 0, [payLine(incomingId, 10000)]);
    expect(await openOf(incomingId)).toBe(GROSS - 10000);
    expect(await txState(t1)).toEqual({ status: "MATCHED", allocatedCents: 10000 });

    const t2 = await mkAccountingTx(o, { amountCents: 20000, day: "2463-03-23", direction: "DBIT" });
    expect(await code(assign(t2, 0, [payLine(incomingId, GROSS - 10000 + 1)]))).toBe("OVERPAYMENT");
    expect(await txState(t2)).toEqual({ status: "OPEN", allocatedCents: 0 });
    const r = await assign(t2, 0, [payLine(incomingId, GROSS - 10000)]);
    expect(r.transaction).toMatchObject({ status: "PARTIAL", allocatedCents: GROSS - 10000 });
    expect(await openOf(incomingId)).toBe(0);
    expect(await docBalance(entryId, payables)).toBe(0);
    expect(await invariant(t2)).toMatchObject({ ok: true });
  });

  it("Gutschrift: Erstattung per Gutschrift (CRDT) gleicht die Forderung aus; falsche Richtung abgelehnt", async () => {
    const { incomingId, entryId } = await booked({ docType: "CREDIT_NOTE" });
    const debit = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-24", direction: "DBIT" });
    expect(await code(assign(debit, 0, [payLine(incomingId, GROSS)]))).toBe("BANK_DIRECTION_MISMATCH");
    const credit = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-24", direction: "CRDT" });
    expect(await code(assign(credit, 0, [payLine(incomingId, GROSS - 10, 10)]))).toBe("SKONTO_NOT_ALLOWED");
    const r = await assign(credit, 0, [payLine(incomingId, GROSS)]);
    expect(await linesOf(r.assignments[0]!.journalEntryId!)).toEqual([
      [payables, "C", GROSS],
      [o.bank, "D", GROSS],
    ]);
    expect(await docBalance(entryId, payables)).toBe(0);
    expect(await openOf(incomingId)).toBe(0);

    const invoice = await booked();
    const credit2 = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-24", direction: "CRDT" });
    expect(await code(assign(credit2, 0, [payLine(invoice.incomingId, GROSS)]))).toBe("BANK_DIRECTION_MISMATCH");
    const ownReturn = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-24", direction: "CRDT", kind: "OWN_RETURN" });
    expect(await code(assign(ownReturn, 0, [payLine(incomingId, 1)]))).toBe("BANK_DIRECTION_MISMATCH");
  });

  it("ungebuchter oder fremder Beleg: INCOMING_NOT_BOOKED bzw. NOT_FOUND, nichts geschrieben", async () => {
    const unbooked = await allocated();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-25", direction: "DBIT" });
    expect(await code(assign(txId, 0, [payLine(unbooked, GROSS)]))).toBe("INCOMING_NOT_BOOKED");
    const foreign = await bookedIncomingFixture({ orgId: other.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: NOW });
    expect(await code(assign(txId, 0, [payLine(foreign.incomingId, GROSS)]))).toBe("NOT_FOUND");
    expect(await code(assign(txId, 0, [paidLine(foreign.incomingId, GROSS)]))).toBe("NOT_FOUND");
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: foreign.incomingId } })).toBe(0);
  });

  it("Wiederholung: gleicher Schlüssel gleicher Inhalt -> replayed ohne neue Zahlung, anderer Skonto -> IDEMPOTENCY_CONFLICT", async () => {
    const { incomingId } = await booked();
    const txId = await mkAccountingTx(o, { amountCents: 10000, day: "2463-03-26", direction: "DBIT" });
    const idem = key();
    const first = await assign(txId, 0, [payLine(incomingId, 10000)], idem);
    const again = await assign(txId, 0, [payLine(incomingId, 10000)], idem);
    expect(again.replayed).toBe(true);
    expect(again.assignments.map((x) => x.id)).toEqual(first.assignments.map((x) => x.id));
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(1);
    expect(await code(assign(txId, 0, [payLine(incomingId, 10000, 5)], idem))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(assign(txId, 0, [paidLine(incomingId, 10000)], idem))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("Rücknahme: Zahlung gegengebucht, Beleg wieder offen, Umsatz offen; danach direkt bzw. erneut zuordenbar", async () => {
    const { incomingId, entryId } = await booked();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-03-27", direction: "DBIT" });
    const a = (await assign(txId, 0, [payLine(incomingId, GROSS)])).assignments[0]!;
    // Direkter Storno der Zahlung bzw. des Belegs: nur über die Bankzuordnung
    expect(await code(reverseIncomingPayment(o.orgId, a.id, { reason: REASON }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
    expect(await code(reverseIncomingBooking(o.orgId, incomingId, { reason: REASON }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");

    const u = await undo(txId, a.id);
    expect(u.transaction).toMatchObject({ status: "OPEN", allocatedCents: 0 });
    expect(await openOf(incomingId)).toBe(GROSS);
    expect(await docBalance(entryId, payables)).toBe(-GROSS);
    const reversal = await dbInternal.incomingPayment.findFirstOrThrow({ where: { reversesPaymentId: a.id }, select: { id: true, journalEntryId: true } });
    expect(u.reversalEntryId).toBe(reversal.journalEntryId);
    const undoRow = await dbInternal.bankAssignment.findUniqueOrThrow({ where: { id: u.undoAssignmentId }, select: { kind: true, incomingPaymentId: true, incomingInvoiceId: true, journalEntryId: true } });
    expect(undoRow).toEqual({ kind: "UNDO", incomingPaymentId: reversal.id, incomingInvoiceId: incomingId, journalEntryId: reversal.journalEntryId });
    expect(await invariant(txId)).toMatchObject({ ok: true });
    // Zurückgenommene Zahlung ist bereits gegengebucht
    expect(await code(reverseIncomingPayment(o.orgId, a.id, { reason: REASON }, "tester", { now: NOW }))).toBe("ALREADY_REVERSED");
    // Erneut zuordenbar
    const again = await assign(txId, 0, [payLine(incomingId, GROSS)]);
    expect(again.transaction.status).toBe("MATCHED");
    expect(await openOf(incomingId)).toBe(0);
  });
});

describe("INCOMING_PAID (D7)", () => {
  it("ungebuchter Beleg mit 19/7-Kontierung wird sofort bezahlt gegen das Geldkonto der IBAN gebucht", async () => {
    const id = await allocated();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-04-02", direction: "DBIT" });
    const r = await assign(txId, 0, [paidLine(id, GROSS)]);
    const a = r.assignments[0]!;
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: GROSS });
    const doc = await docState(id);
    expect(doc).toEqual({ bookedEntryId: a.journalEntryId, bookingMode: "PAID" });
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: a.journalEntryId! }, select: { origin: true, originId: true, bookingDate: true } });
    expect(entry).toEqual({ origin: "INCOMING", originId: id, bookingDate: berlinMidnight(YEAR, 4, 2) });
    expect((await linesOf(a.journalEntryId!)).sort()).toEqual(
      [
        [office, "D", 10000],
        [vst19, "D", 1900],
        [books, "D", 5000],
        [vst7, "D", 350],
        [o.bank, "C", GROSS],
      ].sort(),
    );
    expect(await bankEntries(a.id)).toBe(0);
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: id } })).toBe(0);
    expect((await dbInternal.bankAssignment.findUniqueOrThrow({ where: { id: a.id }, select: { incomingInvoiceId: true } })).incomingInvoiceId).toBe(id);
    expect(await invariant(txId)).toMatchObject({ ok: true });
    expect((await getIncomingAccounting(o.orgId, id)).openCents).toBe(0);

    // Direkte Korrekturen gesperrt
    expect(await code(reverseIncomingBooking(o.orgId, id, { reason: REASON }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
    const cash = await systemAccount(o.orgId, "CASH");
    expect(await code(recordIncomingPayment(o.orgId, id, { amountCents: 100, paidAt: "2463-04-03", moneyAccountNumber: cash }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
  });

  it("Gutschrift sofort bezahlt per CRDT: Geldkonto im Soll", async () => {
    const id = await allocated(SMALL, SMALL_GROSS, { docType: "CREDIT_NOTE" });
    const debit = await mkAccountingTx(o, { amountCents: SMALL_GROSS, day: "2463-04-03", direction: "DBIT" });
    expect(await code(assign(debit, 0, [paidLine(id, SMALL_GROSS)]))).toBe("BANK_DIRECTION_MISMATCH");
    const credit = await mkAccountingTx(o, { amountCents: SMALL_GROSS, day: "2463-04-03", direction: "CRDT" });
    const a = (await assign(credit, 0, [paidLine(id, SMALL_GROSS)])).assignments[0]!;
    expect((await linesOf(a.journalEntryId!)).find((l) => l[0] === o.bank)).toEqual([o.bank, "D", SMALL_GROSS]);
  });

  it("Brutto ≠ Betrag -> RECEIPT_AMOUNT_MISMATCH, ohne Kontierung -> ALLOCATION_MISSING, nichts geschrieben", async () => {
    const id = await allocated();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-04-04", direction: "DBIT" });
    expect(await code(assign(txId, 0, [paidLine(id, GROSS - 1)]))).toBe("RECEIPT_AMOUNT_MISMATCH");
    const bare = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS });
    expect(await code(assign(txId, 0, [paidLine(bare, GROSS)]))).toBe("ALLOCATION_MISSING");
    expect(await docState(id)).toEqual({ bookedEntryId: null, bookingMode: null });
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await assignmentsOf(txId)).toEqual([]);
    // Bereits gebuchter Beleg
    const { incomingId } = await booked();
    expect(await code(assign(txId, 0, [paidLine(incomingId, GROSS)]))).toBe("INCOMING_BOOKED");
  });

  it("Rücknahme: Belegbuchung storniert, Beleg wieder ungebucht und direkt neu buchbar", async () => {
    const id = await allocated();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-04-05", direction: "DBIT" });
    const a = (await assign(txId, 0, [paidLine(id, GROSS)])).assignments[0]!;
    const u = await undo(txId, a.id);
    expect(u.transaction).toMatchObject({ status: "OPEN", allocatedCents: 0 });
    expect(await docState(id)).toEqual({ bookedEntryId: null, bookingMode: null });
    const storno = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: u.reversalEntryId! }, select: { reversesEntryId: true } });
    expect(storno.reversesEntryId).toBe(a.journalEntryId);
    expect(await invariant(txId)).toMatchObject({ ok: true });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entityId: txId, action: "UNDO" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ incomingInvoiceId: id, reversedEntryId: a.journalEntryId, reversalEntryId: u.reversalEntryId });
    const re = await bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "tester", { now: NOW });
    expect(re.originKey).toBe(`INCOMING:${id}#1`);
  });
});

describe("Sperren und Geldkonten", () => {
  it("Buchungsart BANK|CASH (verknüpfter Beleg): Storno und Zahlung direkt -> BOOKED_VIA_BANK", async () => {
    const { incomingId } = await booked();
    const cash = await systemAccount(o.orgId, "CASH");
    for (const mode of ["BANK", "CASH"]) {
      await dbInternal.incomingInvoice.update({ where: { id: incomingId }, data: { bookingMode: mode }, select: { id: true } });
      expect(await code(reverseIncomingBooking(o.orgId, incomingId, { reason: REASON }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
      expect(await code(recordIncomingPayment(o.orgId, incomingId, { amountCents: 100, paidAt: "2463-04-06", moneyAccountNumber: cash }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
    }
  });

  it("Teilzahlung über die Bank: Restzahlung bar direkt erlaubt, Belegstorno erst nach Rücknahme", async () => {
    const { incomingId } = await booked();
    const txId = await mkAccountingTx(o, { amountCents: 10000, day: "2463-04-07", direction: "DBIT" });
    const a = (await assign(txId, 0, [payLine(incomingId, 10000)])).assignments[0]!;
    const cash = await systemAccount(o.orgId, "CASH");
    const manual = await recordIncomingPayment(o.orgId, incomingId, { amountCents: GROSS - 10000, paidAt: "2463-04-08", moneyAccountNumber: cash }, "tester", { now: NOW });
    expect(manual.openCents).toBe(0);
    // Handzahlung ohne Bankzuordnung direkt stornierbar
    await reverseIncomingPayment(o.orgId, manual.paymentId, { reason: REASON }, "tester", { now: NOW });
    expect(await code(reverseIncomingBooking(o.orgId, incomingId, { reason: REASON }, "tester", { now: NOW }))).toBe("BOOKED_VIA_BANK");
    await undo(txId, a.id);
    await reverseIncomingBooking(o.orgId, incomingId, { reason: REASON }, "tester", { now: NOW });
    expect(await docState(incomingId)).toEqual({ bookedEntryId: null, bookingMode: null });
  });

  it("Kassenkonto (Kassenbuch) -> CASH_VIA_CASHBOOK; Konto mit IBAN direkt -> VALIDATION mit Hinweis", async () => {
    const cashAccount = await mkMoneyAccount(o.orgId, 1110, null);
    const ledger = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId: o.orgId, number: cashAccount } }, select: { id: true } });
    await dbInternal.cashBook.create({ data: { orgId: o.orgId, name: "Hauptkasse", ledgerAccountId: ledger.id, createdBy: "test" }, select: { id: true } });

    const unbooked = await allocated();
    expect(await code(bookIncomingInvoice(o.orgId, unbooked, { mode: "PAID", moneyAccountNumber: cashAccount }, "tester", { now: NOW }))).toBe("CASH_VIA_CASHBOOK");
    const { incomingId } = await booked();
    expect(await code(recordIncomingPayment(o.orgId, incomingId, { amountCents: 100, paidAt: "2463-04-09", moneyAccountNumber: cashAccount }, "tester", { now: NOW }))).toBe("CASH_VIA_CASHBOOK");

    // Nacheinander starten: ein schon laufendes zweites Promise würde vor dem Abfangen abgelehnt (Unhandled Rejection).
    for (const run of [
      () => bookIncomingInvoice(o.orgId, unbooked, { mode: "PAID", moneyAccountNumber: o.bank }, "tester", { now: NOW }),
      () => recordIncomingPayment(o.orgId, incomingId, { amountCents: 100, paidAt: "2463-04-09", moneyAccountNumber: o.bank }, "tester", { now: NOW }),
    ]) {
      const e = await run().then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(AccountingError);
      expect((e as AccountingError).code).toBe("VALIDATION");
      expect((e as AccountingError).details).toEqual([MONEY_ACCOUNT_VIA_BANK_HINT]);
    }
    expect(await docState(unbooked)).toEqual({ bookedEntryId: null, bookingMode: null });
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(0);
    // Systemkonto Kasse ohne Kassenbuch bleibt direkt nutzbar
    const cash = await systemAccount(o.orgId, "CASH");
    expect((await recordIncomingPayment(o.orgId, incomingId, { amountCents: 100, paidAt: "2463-04-09", moneyAccountNumber: cash }, "tester", { now: NOW })).openCents).toBe(GROSS - 100);
  });

  it("Umsatz auf IBAN ohne Geldkonto -> MONEY_ACCOUNT_MISSING; Kette gültig", async () => {
    const { incomingId } = await booked();
    const txId = await mkAccountingTx(o, { amountCents: GROSS, day: "2463-04-10", direction: "DBIT", accountIban: TEST_IBANS.UNMAPPED });
    expect(await code(assign(txId, 0, [payLine(incomingId, GROSS)]))).toBe("MONEY_ACCOUNT_MISSING");
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(0);
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
