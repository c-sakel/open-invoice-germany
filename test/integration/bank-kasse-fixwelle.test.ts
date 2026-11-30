/**
 * Bank 2.0 + Kasse, Absicherungen: Gegenumsatz einer aktiven Umbuchung nur als deren Gegenseite (Zuordnung, Bankabgleich,
 * Ignorieren) und offener Transit im Saldo-Abgleich; Ignorieren bei eingeschalteter Buchhaltung mit Pflichtgrund, ChangeLog
 * und Hinweis im Periodenabschluss; offene Rückgaben eigener Zahlungen zählen als offen; Geldtransit nie Bank- oder
 * Kassenkonto; Kassenbuch-Konto nie über eine Bank-Kategorie; Eigenbeleg-Kontierung (Buchungsregel) ohne Vorsteuer.
 * Testjahr 2468.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { getBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { createCashBook } from "@/domain/accounting/cash/book";
import { closePeriod, listPeriods } from "@/domain/accounting/period";
import { planIncomingEntry, type PlanIncomingEntryInput } from "@/domain/accounting/posting/incoming";
import { BankAllocationError } from "@/domain/bank/errors";
import { COUNTERPART_RESERVED_TEXT, IGNORE_REASON_REQUIRED_TEXT, confirmBankMatch, ignoreBankTransaction, reopenBankTransaction } from "@/domain/bank/confirm";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { mkPostingInvoice } from "../helpers/posting-fixtures";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2468-06-10T08:00:00.000Z");
const opts = { now: NOW, createdBy: "user" as const };
const bankOpts = { actor: "tester", createdBy: "user" as const, now: NOW };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let off: BankAccountingOrg;
let accC: number;

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    if (e instanceof BankAllocationError) return `BANK:${e.message}`;
    throw e;
  }
  return "OK";
};

const category = (categoryKey: string, amountCents: number, extra: Record<string, unknown> = {}) => ({ target: "CATEGORY", categoryKey, amountCents, ...extra });
const assign = (txId: string, expected: number, lines: unknown[]) =>
  assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: key(), assignments: lines }, "tester", opts);

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: 2468, name: "Fixwelle Bank Kasse" });
  off = await mkBankAccountingOrg({ year: 2468, enabled: false, name: "Fixwelle Aus" });
  accC = await mkMoneyAccount(o.orgId, 1213, TEST_IBANS.C);
}, 120_000);

describe("Gegenumsatz einer aktiven Umbuchung (R-E3)", () => {
  it("Y nur als Gegenseite: andere Kategorie, Rechnung, Ignorieren abgelehnt; offener Transit sichtbar, bis Y gebucht ist", async () => {
    const inv = await mkPostingInvoice(o, new Date("2468-03-01T10:00:00.000Z"));
    const amount = inv.grossCents;
    const x = await mkAccountingTx(o, { amountCents: amount, day: "2468-03-03", direction: "DBIT", accountIban: TEST_IBANS.C });
    const y = await mkAccountingTx(o, { amountCents: amount, day: "2468-03-04", direction: "CRDT", accountIban: TEST_IBANS.A });
    await assign(x, 0, [category("UMBUCHUNG", amount, { counterpartTransactionId: y })]);

    // Saldo-Abgleich: X steht als offener Transit auf Konto C, solange Y nicht als Umbuchung gebucht ist.
    const before = await getBalanceCheck(o.orgId, { now: NOW });
    expect(before.accounts.find((a) => a.accountNumber === accC)?.openTransit).toEqual({ count: 1, cents: -amount });

    expect(await code(assign(y, 0, [category("ZINSERTRAG", amount)]))).toBe("COUNTERPART_RESERVED");
    expect(await code(confirmBankMatch(o.orgId, y, { allocations: [{ invoiceId: inv.id, amountCents: amount }], expectedAllocatedCents: 0 }, bankOpts))).toBe(`BANK:${COUNTERPART_RESERVED_TEXT}`);
    expect(await code(ignoreBankTransaction(o.orgId, y, { reasonCode: "OTHER", reason: "Soll nicht gebucht werden" }, bankOpts))).toBe(`BANK:${COUNTERPART_RESERVED_TEXT}`);
    expect(await txState(y)).toEqual({ status: "OPEN", allocatedCents: 0 });

    // Gegenseite als Umbuchung (ohne Rückverweis) schließt das Paar.
    const r = await assign(y, 0, [category("UMBUCHUNG", amount)]);
    expect(r.transaction.status).toBe("MATCHED");
    const after = await getBalanceCheck(o.orgId, { now: NOW });
    expect(after.accounts.find((a) => a.accountNumber === accC)?.openTransit).toEqual({ count: 0, cents: 0 });
    expect(after.accounts.find((a) => a.accountNumber === o.bank)?.openTransit).toEqual({ count: 0, cents: 0 });
  });
});

describe("Ignorieren bei eingeschalteter Buchhaltung (R-E2)", () => {
  it("Pflichtgrund (Code + Freitext), ignoredReason mit Grund, ChangeLog IGNORE/REOPEN, Hinweis im Periodenabschluss", async () => {
    const t = await mkAccountingTx(o, { amountCents: 990, day: "2468-01-11", direction: "DBIT" });
    expect(await code(ignoreBankTransaction(o.orgId, t, { reason: "Doppelt importiert" }, bankOpts))).toBe(`BANK:${IGNORE_REASON_REQUIRED_TEXT}`);
    await expect(ignoreBankTransaction(o.orgId, t, { reasonCode: "PRIVATE", reason: "Privat" }, bankOpts)).rejects.toThrow(); // kein erlaubter Code
    await expect(ignoreBankTransaction(o.orgId, t, { reasonCode: "DUPLICATE", reason: "x" }, bankOpts)).rejects.toThrow(); // Freitext zu kurz
    expect(await txState(t)).toEqual({ status: "OPEN", allocatedCents: 0 });

    const v = await ignoreBankTransaction(o.orgId, t, { reasonCode: "DUPLICATE", reason: "Doppelt importiert" }, bankOpts);
    expect(v).toMatchObject({ status: "IGNORED", ignoredReason: "Doppelt erfasst: Doppelt importiert" });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: t, action: "IGNORE" }, select: { diffJson: true, actor: true } });
    expect(log.actor).toBe("tester");
    expect(JSON.parse(log.diffJson)).toEqual({ previousStatus: "OPEN", status: "IGNORED", reasonCode: "DUPLICATE", reason: "Doppelt importiert", allocatedCents: 0 });
    const act = await dbInternal.activityLog.findFirstOrThrow({ where: { orgId: o.orgId, entityId: t, type: "BANK_TRANSACTION_IGNORED" }, select: { dataJson: true } });
    expect(JSON.parse(act.dataJson ?? "{}")).toMatchObject({ reasonCode: "DUPLICATE", reason: "Doppelt importiert" });

    const jan = (await listPeriods(o.orgId, { year: 2468 })).find((p) => p.month === 1)!;
    expect(jan.ignoredBankTransactions).toBe(1);
    const closed = await closePeriod(o.orgId, 2468, 1, "tester", { now: NOW });
    expect(closed.ignoredBankTransactions).toBe(1);

    // Wieder öffnen: ChangeLog REOPEN.
    const t2 = await mkAccountingTx(o, { amountCents: 120, day: "2468-04-02", direction: "DBIT" });
    await ignoreBankTransaction(o.orgId, t2, { reasonCode: "NOT_RELEVANT", reason: "Testbuchung der Bank" }, bankOpts);
    expect((await reopenBankTransaction(o.orgId, t2, bankOpts)).status).toBe("OPEN");
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: t2, action: "REOPEN" } })).toBe(1);
  });

  it("Buchhaltung aus: Bestandsverhalten (Freitext genügt, kein ChangeLog)", async () => {
    const t = await mkAccountingTx(off, { amountCents: 500, day: "2468-02-12", direction: "DBIT" });
    const v = await ignoreBankTransaction(off.orgId, t, { reason: "Ohne Buchhaltung" }, bankOpts);
    expect(v).toMatchObject({ status: "IGNORED", ignoredReason: "Ohne Buchhaltung" });
    expect(await dbInternal.changeLog.count({ where: { orgId: off.orgId, entity: "BANK_TRANSACTION", entityId: t } })).toBe(0);
  });

  it("offene Rückgabe eigener Zahlung zählt als offener Bankumsatz im Monat", async () => {
    const before = (await listPeriods(o.orgId, { year: 2468 })).find((p) => p.month === 5)!.openBankTransactions;
    await mkAccountingTx(o, { amountCents: 2_500, day: "2468-05-08", direction: "CRDT", kind: "OWN_RETURN" });
    expect((await listPeriods(o.orgId, { year: 2468 })).find((p) => p.month === 5)!.openBankTransactions).toBe(before + 1);
  });
});

describe("Geldtransit und Kassenkonto", () => {
  it("Geldtransit erhält weder IBAN noch Kassenbuch (TRANSIT_ACCOUNT)", async () => {
    expect(await code(setLedgerIban(o.orgId, { accountNumber: 1360, iban: TEST_IBANS.D }, "tester", { now: NOW }))).toBe("TRANSIT_ACCOUNT");
    expect(await code(createCashBook(o.orgId, { name: "Kasse Transit", accountNumber: 1360 }, "tester", { now: NOW }))).toBe("TRANSIT_ACCOUNT");
    const acc = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 1360 }, select: { iban: true, cashBook: { select: { id: true } } } });
    expect(acc).toEqual({ iban: null, cashBook: null });
  });

  it("Bank-Kategorie auf dem Konto eines Kassenbuchs -> CASH_VIA_CASHBOOK", async () => {
    await mkMoneyAccount(o.orgId, 1001, null);
    await createCashBook(o.orgId, { name: "Kasse Filiale", accountNumber: 1001 }, "tester", { now: NOW });
    const ledger = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 1001 }, select: { id: true } });
    await dbInternal.bookingCategory.create({
      data: { orgId: o.orgId, key: "BAR_UMWEG", name: "Umweg über die Kasse", direction: "TRANSFER", ledgerAccountId: ledger.id, receiptRequired: false },
      select: { id: true },
    });
    const t = await mkAccountingTx(o, { amountCents: 4_000, day: "2468-05-12", direction: "DBIT" });
    expect(await code(assign(t, 0, [category("BAR_UMWEG", 4_000)]))).toBe("CASH_VIA_CASHBOOK");
    expect(await txState(t)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });
});

describe("Buchungsregel Eigenbeleg (rein)", () => {
  const base = (taxCode: string, docType = "OWN_RECEIPT"): PlanIncomingEntryInput => ({
    doc: { id: "doc-1", docType, number: null, supplierName: "Kiosk", supplierContactId: null, issueDate: new Date("2468-03-01T10:00:00.000Z"), grossCents: 1_190 },
    lines: [{ categoryKey: "BUEROBEDARF", netCents: taxCode === "VST19" ? 1_000 : 1_190, taxCode }],
    categories: [{ key: "BUEROBEDARF", direction: "EXPENSE", accountNumber: 4930, archived: false, deductibleBasisPoints: 10_000 }],
    accounts: { PAYABLES: 1600, INPUT_VAT_19: 1576 } as PlanIncomingEntryInput["accounts"],
    mode: "OPEN",
    moneyAccount: null,
    taxation: "SOLL",
  });

  it("OWN_RECEIPT mit Vorsteuer -> OWN_RECEIPT_INPUT_TAX; ohne Vorsteuer gebucht; Rechnung mit Vorsteuer unverändert", () => {
    expect(() => planIncomingEntry(base("VST19"))).toThrow(expect.objectContaining({ code: "OWN_RECEIPT_INPUT_TAX" }));
    expect(planIncomingEntry(base("NO_VST")).lines.some((l) => l.taxCode === "NO_VST")).toBe(true);
    expect(planIncomingEntry(base("VST19", "INVOICE")).lines.map((l) => [l.accountNumber, l.side, l.amountCents])).toEqual([
      [4930, "D", 1_000],
      [1576, "D", 190],
      [1600, "C", 1_190],
    ]);
  });
});

describe("Kette", () => {
  it("bleibt gültig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
