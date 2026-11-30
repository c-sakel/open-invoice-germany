/**
 * Bankzuordnung Kern: Kategorie, Privat, Steuer, Umbuchung ueber Geldtransit, Rueckgabe eigener Zahlung, Ruecknahme per
 * Storno, Idempotenz, Perioden und Geldkonto. Je Zuordnung genau eine Geldbuchung (A5). Testjahr 2462.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { getBankTransactionAccounting } from "@/domain/accounting/bank/assign-read";
import { getBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import {
  TEST_IBANS,
  accountBalance,
  assignmentsOf,
  closeMonth,
  linesOf,
  mkAccountingTx,
  mkBankAccountingOrg,
  mkMoneyAccount,
  reopenMonth,
  txState,
  type BankAccountingOrg,
} from "../helpers/bank-accounting";

const NOW = new Date("2462-06-01T08:00:00.000Z");
const opts = { now: NOW, createdBy: "user" as const };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let other: BankAccountingOrg;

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

const category = (categoryKey: string, amountCents: number, extra: Record<string, unknown> = {}) => ({ target: "CATEGORY", categoryKey, amountCents, ...extra });

async function assign(txId: string, expected: number, lines: unknown[], idem = key()) {
  return assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: idem, assignments: lines }, "tester", opts);
}

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2462, name: "Bankzuordnung Kern" });
  other = await mkBankAccountingOrg({ year: 2462, name: "Bankzuordnung Fremd" });
}, 120_000);

describe("Kategorien, Privat, Steuer", () => {
  it("Gebuehr DBIT: D Bankgebuehren / C Bank, MATCHED, eine BANK-Buchung je Zuordnung", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 490, day: "2462-03-10", direction: "DBIT" });
    const r = await assign(txId, 0, [category("BANKGEBUEHREN", 490)]);
    expect(r.replayed).toBe(false);
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: 490 });
    expect(r.assignments).toHaveLength(1);
    const a = r.assignments[0]!;
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [4970, "D", 490],
      [o.bank, "C", 490],
    ]);
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: a.journalEntryId! }, select: { origin: true, originId: true, bookingDate: true, actor: true } });
    expect(entry).toMatchObject({ origin: "BANK", originId: a.id, actor: "tester" });
    expect(entry.bookingDate.toISOString()).toBe("2462-03-09T23:00:00.000Z"); // Berliner Mitternacht des Buchungstags
    const rows = await assignmentsOf(txId);
    expect(rows).toEqual([expect.objectContaining({ id: a.id, kind: "ASSIGN", target: "CATEGORY", amountCents: 490, categoryKey: "BANKGEBUEHREN", taxCode: "NO_VST", journalEntryId: a.journalEntryId, createdBy: "tester" })]);
    expect(await txState(txId)).toEqual({ status: "MATCHED", allocatedCents: 490 });

    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: txId, action: "ASSIGN" }, select: { diffJson: true } });
    expect(log.diffJson).not.toContain("Verwendungszweck");
    expect(log.diffJson).not.toContain("DE89");
    expect(log.diffJson).not.toContain("GB82");
    expect(log.diffJson).toContain(a.id);
    expect(await dbInternal.activityLog.count({ where: { orgId: o.orgId, entityId: txId, type: "BANK_MATCH_CONFIRMED" } })).toBe(1);
  });

  it("Zinsertrag CRDT: D Bank / C Zinsertraege", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 1234, day: "2462-03-11", direction: "CRDT" });
    const r = await assign(txId, 0, [category("ZINSERTRAG", 1234)]);
    expect(await linesOf(r.assignments[0]!.journalEntryId!)).toEqual([
      [o.bank, "D", 1234],
      [2650, "C", 1234],
    ]);
  });

  it("Privatentnahme DBIT und Privateinlage CRDT", async () => {
    const out = await mkAccountingTx(o, { amountCents: 50_000, day: "2462-03-12", direction: "DBIT" });
    const inn = await mkAccountingTx(o, { amountCents: 20_000, day: "2462-03-12", direction: "CRDT" });
    const a = await assign(out, 0, [category("PRIVATENTNAHME", 50_000)]);
    const b = await assign(inn, 0, [category("PRIVATEINLAGE", 20_000)]);
    expect(await linesOf(a.assignments[0]!.journalEntryId!)).toEqual([
      [1800, "D", 50_000],
      [o.bank, "C", 50_000],
    ]);
    expect(await linesOf(b.assignments[0]!.journalEntryId!)).toEqual([
      [o.bank, "D", 20_000],
      [1890, "C", 20_000],
    ]);
  });

  it("USt-Zahlung DBIT und USt-Erstattung CRDT ohne Kennzahl", async () => {
    const pay = await mkAccountingTx(o, { amountCents: 81_000, day: "2462-03-13", direction: "DBIT" });
    const refund = await mkAccountingTx(o, { amountCents: 12_000, day: "2462-03-13", direction: "CRDT" });
    const a = await assign(pay, 0, [category("UST_ZAHLUNG", 81_000)]);
    const b = await assign(refund, 0, [category("UST_ZAHLUNG", 12_000)]);
    expect(await linesOf(a.assignments[0]!.journalEntryId!)).toEqual([
      [1780, "D", 81_000],
      [o.bank, "C", 81_000],
    ]);
    expect(await linesOf(b.assignments[0]!.journalEntryId!)).toEqual([
      [o.bank, "D", 12_000],
      [1780, "C", 12_000],
    ]);
    const kz = await dbInternal.journalLine.count({ where: { entryId: { in: [a.assignments[0]!.journalEntryId!, b.assignments[0]!.journalEntryId!] }, vatKz: { not: null } } });
    expect(kz).toBe(0);
  });

  it("Aufteilung auf zwei Kategorien: PARTIAL, dann MATCHED; zwei Zeilen in einem Aufruf je eigene Buchung", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 10_000, day: "2462-03-14", direction: "DBIT" });
    const first = await assign(txId, 0, [category("BANKGEBUEHREN", 3_000)]);
    expect(first.transaction).toMatchObject({ status: "PARTIAL", allocatedCents: 3_000 });
    const second = await assign(txId, 3_000, [category("ZINSAUFWAND", 7_000)]);
    expect(second.transaction).toMatchObject({ status: "MATCHED", allocatedCents: 10_000 });

    const both = await mkAccountingTx(o, { amountCents: 1_500, day: "2462-03-14", direction: "DBIT" });
    const r = await assign(both, 0, [category("BANKGEBUEHREN", 500), category("ZINSAUFWAND", 1_000)]);
    expect(r.assignments.map((a) => a.amountCents)).toEqual([500, 1_000]);
    expect(new Set(r.assignments.map((a) => a.journalEntryId)).size).toBe(2);
    expect(r.transaction.status).toBe("MATCHED");
  });

  it("Ueberzuordnung, falsche Richtung, Waehrung, Status: abgelehnt ohne Reste", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 1_000, day: "2462-03-15", direction: "CRDT" });
    const before = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await code(assign(txId, 0, [category("ZINSERTRAG", 1_001)]))).toBe("BANK_OVERALLOCATION");
    expect(await code(assign(txId, 0, [category("ZINSERTRAG", 600), category("ZINSERTRAG", 600)]))).toBe("BANK_OVERALLOCATION");
    expect(await code(assign(txId, 0, [category("BANKGEBUEHREN", 1_000)]))).toBe("BANK_DIRECTION_MISMATCH");
    // Zweite Zeile scheitert: auch die erste darf nicht stehen bleiben (eine Transaktion).
    expect(await code(assign(txId, 0, [category("ZINSERTRAG", 400), category("BANKGEBUEHREN", 600)]))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await code(assign(txId, 0, [category("UNBEKANNT", 1_000)]))).toBe("CATEGORY_UNUSABLE");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(before);
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });

    const usd = await mkAccountingTx(o, { amountCents: 1_000, day: "2462-03-15", direction: "CRDT", currency: "USD" });
    expect(await code(assign(usd, 0, [category("ZINSERTRAG", 1_000)]))).toBe("CURRENCY_UNSUPPORTED");
    const ignored = await mkAccountingTx(o, { amountCents: 1_000, day: "2462-03-15", direction: "CRDT", status: "IGNORED" });
    expect(await code(assign(ignored, 0, [category("ZINSERTRAG", 1_000)]))).toBe("BANK_TX_NOT_ASSIGNABLE");
    const ret = await mkAccountingTx(o, { amountCents: 1_000, day: "2462-03-15", direction: "DBIT", status: "RETURN" });
    expect(await code(assign(ret, 0, [category("BANKGEBUEHREN", 1_000)]))).toBe("BANK_TX_NOT_ASSIGNABLE");
    expect(await code(assign(txId, 0, []))).toBe("VALIDATION");
  });

  it("fremder Umsatz -> 404; veralteter Erwartungswert -> BANK_CONFLICT", async () => {
    const foreign = await mkAccountingTx(other, { amountCents: 490, day: "2462-03-16", direction: "DBIT" });
    expect(await code(assign(foreign, 0, [category("BANKGEBUEHREN", 490)]))).toBe("NOT_FOUND");
    expect(await code(assign("gibt-es-nicht", 0, [category("BANKGEBUEHREN", 490)]))).toBe("NOT_FOUND");
    const txId = await mkAccountingTx(o, { amountCents: 1_000, day: "2462-03-16", direction: "DBIT" });
    await assign(txId, 0, [category("BANKGEBUEHREN", 400)]);
    expect(await code(assign(txId, 0, [category("BANKGEBUEHREN", 100)]))).toBe("BANK_CONFLICT");
    expect(await txState(txId)).toEqual({ status: "PARTIAL", allocatedCents: 400 });
  });

  it("geschlossener Monat -> PERIOD_CLOSED, vor Beginn -> BEFORE_START, IBAN ohne Geldkonto -> MONEY_ACCOUNT_MISSING", async () => {
    await closeMonth(o.orgId, 2462, 2);
    const feb = await mkAccountingTx(o, { amountCents: 490, day: "2462-02-10", direction: "DBIT" });
    expect(await code(assign(feb, 0, [category("BANKGEBUEHREN", 490)]))).toBe("PERIOD_CLOSED");
    await reopenMonth(o.orgId, 2462, 2);
    expect((await assign(feb, 0, [category("BANKGEBUEHREN", 490)])).transaction.status).toBe("MATCHED");

    const early = await mkAccountingTx(o, { amountCents: 490, day: "2461-12-30", direction: "DBIT" });
    expect(await code(assign(early, 0, [category("BANKGEBUEHREN", 490)]))).toBe("BEFORE_START");
    const unmapped = await mkAccountingTx(o, { amountCents: 490, day: "2462-03-17", direction: "DBIT", accountIban: TEST_IBANS.UNMAPPED });
    expect(await code(assign(unmapped, 0, [category("BANKGEBUEHREN", 490)]))).toBe("MONEY_ACCOUNT_MISSING");
    expect(await txState(unmapped)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Buchhaltung AUS -> NOT_ENABLED", async () => {
    const off = await mkBankAccountingOrg({ year: 2462, enabled: false, name: "Bankzuordnung Aus" });
    const txId = await mkAccountingTx(off, { amountCents: 490, day: "2462-03-10", direction: "DBIT" });
    const r = assignBankTransaction(off.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [category("BANKGEBUEHREN", 490)] }, "tester", opts);
    expect(await code(r)).toBe("NOT_ENABLED");
    expect(await code(undoBankAssignment(off.orgId, txId, { assignmentId: "x", reason: "Grund fuer die Ruecknahme", idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_ENABLED");
  });
});

describe("Umbuchung ueber Geldtransit", () => {
  let accA: number;
  let accB: number;

  beforeAll(async () => {
    accA = await mkMoneyAccount(o.orgId, 1211, TEST_IBANS.C);
    accB = await mkMoneyAccount(o.orgId, 1212, TEST_IBANS.D);
  });

  it("A -> B: je Umsatz eine Geldbuchung, Transit-Saldo 0, Saldo-Abgleich beider Konten 0", async () => {
    const out = await mkAccountingTx(o, { amountCents: 5_000, day: "2462-04-02", direction: "DBIT", accountIban: TEST_IBANS.C });
    const inn = await mkAccountingTx(o, { amountCents: 5_000, day: "2462-04-03", direction: "CRDT", accountIban: TEST_IBANS.D });
    const transitBefore = await accountBalance(o.orgId, 1360);

    const view = await getBankTransactionAccounting(o.orgId, out);
    expect(view.counterpartSuggestions.map((s) => s.id)).toContain(inn);
    expect(view.moneyAccount?.number).toBe(accA);

    const a = await assign(out, 0, [category("UMBUCHUNG", 5_000, { counterpartTransactionId: inn })]);
    expect(await linesOf(a.assignments[0]!.journalEntryId!)).toEqual([
      [1360, "D", 5_000],
      [accA, "C", 5_000],
    ]);
    expect(await accountBalance(o.orgId, 1360)).toBe(transitBefore + 5_000);
    const b = await assign(inn, 0, [category("UMBUCHUNG", 5_000, { counterpartTransactionId: out })]);
    expect(await linesOf(b.assignments[0]!.journalEntryId!)).toEqual([
      [accB, "D", 5_000],
      [1360, "C", 5_000],
    ]);
    expect(await accountBalance(o.orgId, 1360)).toBe(transitBefore);

    for (const [iban, cents, ref] of [
      [TEST_IBANS.C, -5_000, "SA"],
      [TEST_IBANS.D, 5_000, "SB"],
    ] as const) {
      await dbInternal.bankStatementBalance.create({
        data: { orgId: o.orgId, importId: o.importId, accountIban: iban, statementRef: ref, code: "CLBD", balanceDate: new Date("2462-04-30T00:00:00.000Z"), amountCents: cents, currency: "EUR" },
        select: { id: true },
      });
    }
    const check = await getBalanceCheck(o.orgId, { now: NOW });
    for (const nr of [accA, accB]) {
      expect(check.accounts.find((x) => x.accountNumber === nr)).toMatchObject({ status: "OK", differenceCents: 0, openTransit: { count: 0, cents: 0 } });
    }
    // Ein Gegenumsatz ist nur einmal verwendbar.
    const third = await mkAccountingTx(o, { amountCents: 5_000, day: "2462-04-03", direction: "DBIT", accountIban: TEST_IBANS.A });
    expect(await code(assign(third, 0, [category("UMBUCHUNG", 5_000, { counterpartTransactionId: inn })]))).toBe("COUNTERPART_INVALID");
  });

  it("ungeeignete Gegenumsaetze -> COUNTERPART_INVALID, fremder -> 404", async () => {
    const out = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "DBIT", accountIban: TEST_IBANS.C });
    const sameDir = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "DBIT", accountIban: TEST_IBANS.D });
    const otherAmount = await mkAccountingTx(o, { amountCents: 6_999, day: "2462-04-05", direction: "CRDT", accountIban: TEST_IBANS.D });
    const sameAccount = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "CRDT", accountIban: TEST_IBANS.C });
    const noMoney = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "CRDT", accountIban: TEST_IBANS.UNMAPPED });
    const foreign = await mkAccountingTx(other, { amountCents: 7_000, day: "2462-04-05", direction: "CRDT", accountIban: TEST_IBANS.B });
    for (const cp of [sameDir, otherAmount, sameAccount, noMoney, out]) {
      expect(await code(assign(out, 0, [category("UMBUCHUNG", 7_000, { counterpartTransactionId: cp })]))).toBe("COUNTERPART_INVALID");
    }
    expect(await code(assign(out, 0, [category("UMBUCHUNG", 7_000, { counterpartTransactionId: foreign })]))).toBe("NOT_FOUND");
    // Gegenumsatz nur bei Umbuchung
    const fee = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "DBIT" });
    const cp = await mkAccountingTx(o, { amountCents: 7_000, day: "2462-04-05", direction: "CRDT", accountIban: TEST_IBANS.D });
    expect(await code(assign(fee, 0, [category("BANKGEBUEHREN", 7_000, { counterpartTransactionId: cp })]))).toBe("COUNTERPART_INVALID");
    // Umbuchung ohne Gegenseite bleibt moeglich (offener Transit)
    expect((await assign(out, 0, [category("UMBUCHUNG", 7_000)])).transaction.status).toBe("MATCHED");
  });

  it("Paarung beidseitig: X -> Y, danach Y -> W abgelehnt, Y -> X erlaubt", async () => {
    const x = await mkAccountingTx(o, { amountCents: 4_100, day: "2462-04-15", direction: "DBIT", accountIban: TEST_IBANS.C });
    const y = await mkAccountingTx(o, { amountCents: 4_100, day: "2462-04-15", direction: "CRDT", accountIban: TEST_IBANS.D });
    const w = await mkAccountingTx(o, { amountCents: 4_100, day: "2462-04-15", direction: "DBIT", accountIban: TEST_IBANS.A });
    await assign(x, 0, [category("UMBUCHUNG", 4_100, { counterpartTransactionId: y })]);
    // Y ist Gegenumsatz der aktiven Umbuchung X: nur deren Gegenseite zulässig (R-E3).
    expect(await code(assign(y, 0, [category("UMBUCHUNG", 4_100, { counterpartTransactionId: w })]))).toBe("COUNTERPART_RESERVED");
    expect((await getBankTransactionAccounting(o.orgId, y)).counterpartSuggestions.map((s) => s.id)).toEqual([x]);
    // W ist frei, aber Y als Gegenumsatz von W ist schon mit X gepaart.
    expect(await code(assign(w, 0, [category("UMBUCHUNG", 4_100, { counterpartTransactionId: y })]))).toBe("COUNTERPART_INVALID");
    expect((await assign(y, 0, [category("UMBUCHUNG", 4_100, { counterpartTransactionId: x })])).transaction.status).toBe("MATCHED");
  });

  it("Gegenumsatz: nicht zweimal je Aufruf, nicht ignoriert, nicht Rueckbuchung, nicht anderweitig belegt", async () => {
    const own = await mkAccountingTx(o, { amountCents: 6_000, day: "2462-04-16", direction: "DBIT", accountIban: TEST_IBANS.C });
    const cp = await mkAccountingTx(o, { amountCents: 3_000, day: "2462-04-16", direction: "CRDT", accountIban: TEST_IBANS.D });
    expect(await code(assign(own, 0, [category("UMBUCHUNG", 3_000, { counterpartTransactionId: cp }), category("UMBUCHUNG", 3_000, { counterpartTransactionId: cp })]))).toBe("COUNTERPART_INVALID");

    const out = await mkAccountingTx(o, { amountCents: 2_200, day: "2462-04-16", direction: "DBIT", accountIban: TEST_IBANS.C });
    const ignored = await mkAccountingTx(o, { amountCents: 2_200, day: "2462-04-16", direction: "CRDT", accountIban: TEST_IBANS.D, status: "IGNORED" });
    const returned = await mkAccountingTx(o, { amountCents: 2_200, day: "2462-04-16", direction: "CRDT", accountIban: TEST_IBANS.D, status: "RETURN" });
    const booked = await mkAccountingTx(o, { amountCents: 2_200, day: "2462-04-16", direction: "CRDT", accountIban: TEST_IBANS.D });
    await assign(booked, 0, [category("ZINSERTRAG", 2_200)]);
    for (const c of [ignored, returned, booked]) {
      expect(await code(assign(out, 0, [category("UMBUCHUNG", 2_200, { counterpartTransactionId: c })]))).toBe("COUNTERPART_INVALID");
    }
    expect((await getBankTransactionAccounting(o.orgId, out)).counterpartSuggestions.map((s) => s.id)).not.toEqual(expect.arrayContaining([ignored, returned, booked]));
    expect(await txState(out)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Rueckgabe eigener Zahlung: gleiches Konto erlaubt, Transit gleicht sich aus", async () => {
    const paid = await mkAccountingTx(o, { amountCents: 2_500, day: "2462-04-08", direction: "DBIT" });
    const back = await mkAccountingTx(o, { amountCents: 2_500, day: "2462-04-10", direction: "CRDT", kind: "OWN_RETURN" });
    const transitBefore = await accountBalance(o.orgId, 1360);
    await assign(paid, 0, [category("UMBUCHUNG", 2_500)]);
    const view = await getBankTransactionAccounting(o.orgId, back);
    expect(view.counterpartSuggestions.map((s) => s.id)).toContain(paid);
    const r = await assign(back, 0, [category("UMBUCHUNG", 2_500, { counterpartTransactionId: paid })]);
    expect(await linesOf(r.assignments[0]!.journalEntryId!)).toEqual([
      [o.bank, "D", 2_500],
      [1360, "C", 2_500],
    ]);
    expect(await accountBalance(o.orgId, 1360)).toBe(transitBefore);
    // Rueckgabe eigener Zahlung nie als Einnahme
    const back2 = await mkAccountingTx(o, { amountCents: 300, day: "2462-04-10", direction: "CRDT", kind: "OWN_RETURN" });
    expect(await code(assign(back2, 0, [category("ZINSERTRAG", 300)]))).toBe("CATEGORY_UNUSABLE");
  });
});

describe("Ruecknahme und Idempotenz", () => {
  it("Ruecknahme -> Storno, OPEN, erneut zuordenbar; doppelte Ruecknahme -> ASSIGNMENT_STATE; Replay", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 990, day: "2462-05-04", direction: "DBIT" });
    const r = await assign(txId, 0, [category("BANKGEBUEHREN", 990)]);
    const a = r.assignments[0]!;
    const undoKey = key();
    const u = await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Falsche Kategorie gewaehlt", idempotencyKey: undoKey }, "tester", { now: NOW });
    expect(u.replayed).toBe(false);
    expect(u.transaction).toMatchObject({ status: "OPEN", allocatedCents: 0 });
    const rev = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: u.reversalEntryId! }, select: { reversesEntryId: true, bookingDate: true, origin: true } });
    expect(rev).toMatchObject({ reversesEntryId: a.journalEntryId, origin: "BANK" });
    expect(await linesOf(u.reversalEntryId!)).toEqual([
      [4970, "C", 990],
      [o.bank, "D", 990],
    ]);
    const rows = await assignmentsOf(txId);
    expect(rows[1]).toMatchObject({ kind: "UNDO", refAssignmentId: a.id, journalEntryId: u.reversalEntryId, amountCents: 990, reason: "Falsche Kategorie gewaehlt" });

    const replay = await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Falsche Kategorie gewaehlt", idempotencyKey: undoKey }, "tester", { now: NOW });
    expect(replay).toMatchObject({ replayed: true, undoAssignmentId: u.undoAssignmentId });
    expect(await code(undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Anderer Grund als vorher", idempotencyKey: undoKey }, "tester", { now: NOW }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Noch einmal zuruecknehmen", idempotencyKey: key() }, "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    expect(await code(undoBankAssignment(o.orgId, txId, { assignmentId: "gibt-es-nicht", reason: "Grund fuer die Ruecknahme", idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(undoBankAssignment(other.orgId, txId, { assignmentId: a.id, reason: "Grund fuer die Ruecknahme", idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");

    const again = await assign(txId, 0, [category("ZINSAUFWAND", 990)]);
    expect(again.transaction.status).toBe("MATCHED");
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: txId, action: "UNDO" } })).toBe(1);
  });

  it("Ruecknahme im geschlossenen Monat: Storno am 1. des naechsten offenen Monats", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 777, day: "2462-01-20", direction: "DBIT" });
    const a = (await assign(txId, 0, [category("BANKGEBUEHREN", 777)])).assignments[0]!;
    await closeMonth(o.orgId, 2462, 1);
    const u = await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Korrektur nach Abschluss", idempotencyKey: key() }, "tester", { now: NOW });
    expect(u.shifted).toBe(true);
    expect(u.bookingDate?.toISOString()).toBe("2462-01-31T23:00:00.000Z");
    expect(u.transaction.status).toBe("OPEN");
  });

  it("Replay gleicher Inhalt -> replayed ohne neue Buchung; abweichend -> IDEMPOTENCY_CONFLICT", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 1_200, day: "2462-05-06", direction: "DBIT" });
    const k = key();
    const lines = [category("BANKGEBUEHREN", 200), category("ZINSAUFWAND", 1_000)];
    const first = await assign(txId, 0, lines, k);
    const count = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    const again = await assign(txId, 0, lines, k);
    expect(again.replayed).toBe(true);
    expect(again.assignments.map((a) => a.id)).toEqual(first.assignments.map((a) => a.id));
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(count);
    expect(await code(assign(txId, 0, [category("BANKGEBUEHREN", 200)], k))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(assign(txId, 0, [category("BANKGEBUEHREN", 201), category("ZINSAUFWAND", 999)], k))).toBe("IDEMPOTENCY_CONFLICT");
    // gleicher Schluessel an einem anderen Umsatz
    const second = await mkAccountingTx(o, { amountCents: 1_200, day: "2462-05-06", direction: "DBIT" });
    expect(await code(assign(second, 0, lines, k))).toBe("IDEMPOTENCY_CONFLICT");
    // gleicher Schluessel in einer anderen Firma ist unabhaengig
    const foreign = await mkAccountingTx(other, { amountCents: 1_200, day: "2462-05-06", direction: "DBIT" });
    const f = await assignBankTransaction(other.orgId, foreign, { expectedAllocatedCents: 0, idempotencyKey: k, assignments: lines }, "tester", opts);
    expect(f.replayed).toBe(false);
    expect(f.assignments[0]!.id).not.toBe(first.assignments[0]!.id);
  });

  it("Lesesicht: Zuordnungen, Rest, Geldkonto, Ziele je Richtung; fremde Firma -> 404", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 3_000, day: "2462-05-08", direction: "DBIT" });
    await assign(txId, 0, [category("BANKGEBUEHREN", 1_000)]);
    const v = await getBankTransactionAccounting(o.orgId, txId);
    expect(v.restCents).toBe(2_000);
    expect(v.moneyAccount).toMatchObject({ number: o.bank });
    expect(v.assignments).toHaveLength(1);
    expect(v.assignments[0]).toMatchObject({ kind: "ASSIGN", target: "CATEGORY", amountCents: 1_000, categoryKey: "BANKGEBUEHREN", undone: false });
    expect(v.categories.map((c) => c.key)).toContain("BANKGEBUEHREN");
    expect(v.categories.map((c) => c.key)).not.toContain("ZINSERTRAG");
    expect(v.targets).toContain("CATEGORY");
    expect(JSON.stringify(v)).not.toContain(TEST_IBANS.A);
    expect(await code(getBankTransactionAccounting(other.orgId, txId))).toBe("NOT_FOUND");
  });

  it("Kette gueltig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});

describe("Anlagenkauf als Ziel (Plan 24d D8)", () => {
  it("DBIT „Anlagenkauf Pkw“: D Anlagekonto netto / D Vorsteuer Kz 66 / C Bank, Hinweis „Anlagegut anlegen“ mit der Soll-Zeile", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 238_000, day: "2462-06-03", direction: "DBIT" });
    const idem = key();
    const r = await assign(txId, 0, [category("ANLAGE_PKW", 238_000)], idem);
    const a = r.assignments[0]!;
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [320, "D", 200_000],
      [1576, "D", 38_000],
      [o.bank, "C", 238_000],
    ]);
    const assetLine = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId: a.journalEntryId!, accountNumber: 320 }, select: { id: true, categoryKey: true, taxCode: true, euerKey: true } });
    expect(assetLine).toMatchObject({ categoryKey: "ANLAGE_PKW", taxCode: "VST19", euerKey: "NEUTRAL_ANLAGE" });
    expect(a.hint).toEqual({ code: "ASSET_CREATE", text: "Anlagegut anlegen", lineIds: [assetLine.id] });
    expect(a).toMatchObject({ target: "CATEGORY", categoryKey: "ANLAGE_PKW", taxCode: "VST19" });
    expect(r.transaction).toMatchObject({ status: "MATCHED", allocatedCents: 238_000 });
    // Wiederholung liefert denselben Hinweis.
    expect((await assign(txId, 0, [category("ANLAGE_PKW", 238_000)], idem)).assignments[0]!.hint).toEqual(a.hint);
  });

  it("CRDT mit Anlagenkauf -> BANK_DIRECTION_MISMATCH, nichts gebucht; andere Kategorien ohne Hinweis", async () => {
    const credit = await mkAccountingTx(o, { amountCents: 119_000, day: "2462-06-04", direction: "CRDT" });
    const before = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await code(assign(credit, 0, [category("ANLAGE_BGA", 119_000)]))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(before);
    expect(await txState(credit)).toEqual({ status: "OPEN", allocatedCents: 0 });

    const fee = await mkAccountingTx(o, { amountCents: 490, day: "2462-06-04", direction: "DBIT" });
    const r = await assign(fee, 0, [category("BANKGEBUEHREN", 490)]);
    expect("hint" in r.assignments[0]!).toBe(false);
  });

  it("Rücknahme storniert den Anlagenkauf; die Zeile ist danach kein Kandidat mehr", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 59_500, day: "2462-06-05", direction: "DBIT" });
    const r = await assign(txId, 0, [category("ANLAGE_BGA", 59_500)]);
    const lineId = r.assignments[0]!.hint!.lineIds[0]!;
    const u = await undoBankAssignment(o.orgId, txId, { assignmentId: r.assignments[0]!.id, reason: "Falsch zugeordnet, Rücknahme", idempotencyKey: key() }, "tester", { now: NOW });
    expect(u.reversalEntryId).not.toBeNull();
    const line = await dbInternal.journalLine.findUniqueOrThrow({ where: { id: lineId }, select: { entry: { select: { reversedBy: { select: { id: true } } } } } });
    expect(line.entry.reversedBy?.id).toBe(u.reversalEntryId);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Kette gueltig nach Anlagenkäufen", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
