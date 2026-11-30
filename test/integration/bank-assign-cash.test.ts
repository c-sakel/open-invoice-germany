/**
 * Bankziel Kasse: Abhebung (DBIT) und Einzahlung (CRDT) zwischen Bankkonto und Kassenbuch. Eine Buchung je Zuordnung,
 * Kassenbucheintrag verweist darauf, Bestandsprüfung, Rücknahme storniert beides. Testjahr 2465.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { createCashBook, archiveCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { listCashBook } from "@/domain/accounting/cash/read";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { accountBalance, assignmentsOf, linesOf, mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2465-06-01T08:00:00.000Z");
const opts = { now: NOW, createdBy: "user" as const };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let book: string;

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

const cashLine = (cashBookId: string, amountCents: number) => ({ target: "CASH", cashBookId, amountCents });
const assign = (txId: string, lines: unknown[], expected = 0, idem = key(), org = o) =>
  assignBankTransaction(org.orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: idem, assignments: lines }, "tester", opts);

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2465, name: "Bankkasse Haupt" });
  other = await mkBankAccountingOrg({ year: 2465, name: "Bankkasse Fremd" });
  book = (await createCashBook(o.orgId, { name: "Ladenkasse" }, "tester", { now: NOW })).id;
}, 120_000);

describe("Abhebung (DBIT) und Einzahlung (CRDT)", () => {
  it("Abhebung: eine Buchung D Kasse / C Bank, Kassenbucheintrag IN kind BANK mit Zuordnung, Umsatz MATCHED", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 20000, day: "2465-03-10", direction: "DBIT" });
    const r = await assign(txId, [cashLine(book, 20000)]);
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: 20000, restCents: 0 });
    const a = r.assignments[0]!;
    expect(await linesOf(a.journalEntryId ?? "")).toEqual([[1000, "D", 20000], [o.bank, "C", 20000]]);
    // genau eine Buchung je Zuordnung, Herkunft BANK
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK", originId: a.id } })).toBe(1);
    const ce = await dbInternal.cashEntry.findFirstOrThrow({ where: { bankAssignmentId: a.id }, select: { kind: true, direction: true, amountCents: true, seq: true, journalEntryId: true, cashBookId: true, categoryKey: true, text: true } });
    expect(ce).toMatchObject({ kind: "BANK", direction: "IN", amountCents: 20000, seq: 1, journalEntryId: a.journalEntryId, cashBookId: book, categoryKey: null, text: "Bargeldabhebung" });
    expect(await accountBalance(o.orgId, 1000)).toBe(20000);
    const list = await listCashBook(o.orgId, book, { year: 2465, month: 3 });
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ cashNumber: 1, kind: "BANK", inCents: 20000, balanceCents: 20000 });
  });

  it("Einzahlung: D Bank / C Kasse, Eintrag OUT; mit Bestandsprüfung", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 5000, day: "2465-03-12", direction: "CRDT" });
    const r = await assign(txId, [cashLine(book, 5000)]);
    const a = r.assignments[0]!;
    expect(await linesOf(a.journalEntryId ?? "")).toEqual([[o.bank, "D", 5000], [1000, "C", 5000]]);
    expect(await dbInternal.cashEntry.findFirstOrThrow({ where: { bankAssignmentId: a.id }, select: { direction: true, seq: true } })).toEqual({ direction: "OUT", seq: 2 });
    expect(await accountBalance(o.orgId, 1000)).toBe(15000);

    // Einzahlung über den Bestand: abgelehnt, Umsatz bleibt offen, keine Buchung
    const big = await mkAccountingTx(o, { amountCents: 99_000, day: "2465-03-13", direction: "CRDT" });
    const journals = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await code(assign(big, [cashLine(book, 99_000)]))).toBe("CASH_NEGATIVE");
    expect(await txState(big)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(journals);
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: book } })).toBe(2); // Nummern lückenlos
  });

  it("Teilbetrag neben einer Kategorie; Replay schreibt nichts neu; Konflikt bei anderer Kasse", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 3000, day: "2465-03-14", direction: "DBIT" });
    const idem = key();
    const first = await assign(txId, [cashLine(book, 1000), { target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 2000 }], 0, idem);
    expect(first.transaction.status).toBe("MATCHED");
    const cashRows = await dbInternal.cashEntry.count({ where: { cashBookId: book } });
    const again = await assign(txId, [cashLine(book, 1000), { target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 2000 }], 0, idem);
    expect(again.replayed).toBe(true);
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: book } })).toBe(cashRows);
    const second = await createCashBook(o.orgId, { name: "Zweite Kasse", accountNumber: await mkMoneyAccount(o.orgId, 1011, null) }, "t", { now: NOW });
    expect(await code(assign(txId, [cashLine(second.id, 1000), { target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 2000 }], 0, idem))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("fremde Kasse -> 404, Kasse ohne Konto-IBAN-Zuordnung ändert nichts; archivierte Kasse abgelehnt; Rückgabe eigener Zahlung abgelehnt", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 100, day: "2465-03-15", direction: "DBIT" });
    const foreignBook = (await createCashBook(other.orgId, { name: "Fremdkasse" }, "t", { now: NOW })).id;
    expect(await code(assign(txId, [cashLine(foreignBook, 100)]))).toBe("NOT_FOUND");
    const acc = await mkMoneyAccount(o.orgId, 1012, null);
    const empty = await createCashBook(o.orgId, { name: "Leere Kasse", accountNumber: acc }, "t", { now: NOW });
    await archiveCashBook(o.orgId, empty.id, "t", { now: NOW });
    expect(await code(assign(txId, [cashLine(empty.id, 100)]))).toBe("CASH_BOOK_ARCHIVED");
    const ret = await mkAccountingTx(o, { amountCents: 100, day: "2465-03-15", direction: "CRDT", kind: "OWN_RETURN" });
    expect(await code(assign(ret, [cashLine(book, 100)]))).toBe("BANK_TX_NOT_ASSIGNABLE");
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });
});

describe("Rücknahme", () => {
  it("storniert Buchung und Kasseneintrag (neue Nummer, Gegeneintrag), Umsatz wieder offen, erneut zuordenbar", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1013, null);
    const b = await createCashBook(o.orgId, { name: "Rücknahme", accountNumber: acc }, "t", { now: NOW });
    const txId = await mkAccountingTx(o, { amountCents: 8000, day: "2465-04-02", direction: "DBIT" });
    const r = await assign(txId, [cashLine(b.id, 8000)]);
    const a = r.assignments[0]!;
    const undoKey = key();
    const u = await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Falsch zugeordnet Test", idempotencyKey: undoKey }, "tester", { now: NOW });
    expect(u.transaction).toMatchObject({ status: "OPEN", allocatedCents: 0 });
    expect(await accountBalance(o.orgId, 1013)).toBe(0);
    const entries = await dbInternal.cashEntry.findMany({ where: { cashBookId: b.id }, orderBy: { seq: "asc" }, select: { seq: true, kind: true, direction: true, reversesCashEntryId: true, bankAssignmentId: true, journalEntryId: true } });
    expect(entries.map((e) => [e.seq, e.kind, e.direction])).toEqual([[1, "BANK", "IN"], [2, "REVERSAL", "OUT"]]);
    expect(entries[1]!.reversesCashEntryId).toBeTruthy();
    expect(entries[1]!.bankAssignmentId).toBe(u.undoAssignmentId);
    expect(entries[1]!.journalEntryId).toBe(u.reversalEntryId);
    // Replay der Rücknahme schreibt nichts neu
    const again = await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Falsch zugeordnet Test", idempotencyKey: undoKey }, "tester", { now: NOW });
    expect(again.replayed).toBe(true);
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: b.id } })).toBe(2);
    expect((await assignmentsOf(txId)).map((x) => x.kind)).toEqual(["ASSIGN", "UNDO"]);
    // erneut zuordnen
    const r2 = await assign(txId, [cashLine(b.id, 8000)]);
    expect(r2.transaction.status).toBe("MATCHED");
    expect(await accountBalance(o.orgId, 1013)).toBe(8000);
  });

  it("Rücknahme einer Abhebung, deren Bargeld ausgegeben ist -> CASH_NEGATIVE; nichts ändert sich", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1014, null);
    const b = await createCashBook(o.orgId, { name: "Ausgegeben", accountNumber: acc }, "t", { now: NOW });
    const txId = await mkAccountingTx(o, { amountCents: 5000, day: "2465-04-03", direction: "DBIT" });
    const a = (await assign(txId, [cashLine(b.id, 5000)])).assignments[0]!;
    await addCashEntry(o.orgId, { cashBookId: b.id, date: "2465-04-04", direction: "OUT", amountCents: 4000, categoryKey: "PRIVATENTNAHME", text: "Entnahme Test", idempotencyKey: key() }, "t", { now: NOW });
    expect(await code(undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Zurücknehmen Test", idempotencyKey: key() }, "t", { now: NOW }))).toBe("CASH_NEGATIVE");
    expect(await txState(txId)).toEqual({ status: "MATCHED", allocatedCents: 5000 });
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: b.id } })).toBe(2);
  });

  it("Eintrag aus der Bank lässt sich im Kassenbuch nicht stornieren (nur über die Bankrücknahme)", async () => {
    const e = await dbInternal.cashEntry.findFirstOrThrow({ where: { cashBookId: book, kind: "BANK", direction: "IN" }, select: { id: true } });
    expect(await code(reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Direkt stornieren Test", idempotencyKey: key() }, "t", { now: NOW }))).toBe("ASSIGNMENT_STATE");
  });
});

describe("Kette", () => {
  it("ChangeLog-Kette gültig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
