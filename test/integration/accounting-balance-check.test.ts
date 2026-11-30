/**
 * Saldo-Abgleich Journal gegen Kontoauszug je Geldkonto mit IBAN: Eroeffnung + Eingang - Gebuehr = Schlusssaldo, fehlende
 * Gebuehr -> Differenz und erster abweichender Tag, offene Umsaetze und offener Transit, Rueckfall ITBD/CLAV. Testjahr 2458.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { getBalanceCheck, statementPoints } from "@/domain/accounting/bank/balance-check";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { getDatevSettings } from "@/domain/export/datev/settings";
import { recordPayment } from "@/domain/invoice/payment";
import { mkPostingInvoice, mkPostingOrg, type PostingTestOrg } from "../helpers/posting-fixtures";

const YEAR = 2458;
const IBAN = "DE89370400440532013000";
const NOW = new Date("2458-06-01T08:00:00Z");
const ISSUE = new Date("2458-03-02T10:00:00.000Z");
const PAID = new Date("2458-03-05T10:00:00.000Z");
const RUN = new Date("2458-03-06T10:00:00.000Z");
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

let o: PostingTestOrg;
let orgId: string;
let bank: number;

async function statement(date: string, code: string, cents: number, ref: string, createdAt?: Date): Promise<void> {
  await dbInternal.bankStatementBalance.create({
    data: { orgId, importId: o.importId, accountIban: IBAN, statementRef: ref, code, balanceDate: day(date), amountCents: cents, currency: "EUR", ...(createdAt ? { createdAt } : {}) },
    select: { id: true },
  });
}

async function bankTx(date: string, direction: "CRDT" | "DBIT", cents: number, status = "OPEN"): Promise<string> {
  const row = await dbInternal.bankTransaction.create({
    data: { orgId, importId: o.importId, accountIban: IBAN, fingerprint: randomUUID(), bookingDate: day(date), amountCents: cents, currency: "EUR", direction, status },
    select: { id: true },
  });
  return row.id;
}

const check = async () => {
  const r = await getBalanceCheck(orgId, { now: NOW });
  const a = r.accounts.find((x) => x.accountNumber === bank);
  if (!a) throw new Error("Konto fehlt im Abgleich");
  return a;
};

beforeAll(async () => {
  o = await mkPostingOrg({ year: YEAR, name: "Saldo Abgleich" });
  orgId = o.orgId;
  bank = (await getDatevSettings(orgId)).bankAccount ?? 0;
  expect(bank).toBeGreaterThan(0);
  await dbInternal.ledgerAccount.create({ data: { orgId, number: 98001, name: "Eigenkapital Test", kind: "EQUITY" }, select: { id: true } });
  // Eroeffnung 1.000,00 EUR auf dem Bankkonto (Kontenpaar), dann IBAN setzen (erstes Setzen nach Buchung).
  await createManualEntry(
    orgId,
    { mode: "ACCOUNTS", debitAccount: bank, creditAccount: 98001, amountCents: 100_000, date: `${YEAR}-01-02`, text: "Eroeffnung Bank", reason: "Eroeffnungssaldo laut Auszug", idempotencyKey: randomUUID() },
    "tester",
    { now: NOW },
  );
}, 60_000);

describe("Saldo-Abgleich", () => {
  it("ohne IBAN-Konto: keine Konten, importierte IBANs maskiert als nicht zugeordnet", async () => {
    await statement("2458-02-28", "CLBD", 100_000, "S0");
    const r = await getBalanceCheck(orgId, { now: NOW });
    expect(r.accounts).toEqual([]);
    expect(r.unassignedIbans).toEqual(["DE89 **** 3000"]);
    await setLedgerIban(orgId, { accountNumber: bank, iban: IBAN }, "tester", { now: NOW });
  });

  it("fehlende Gebuehr: Differenz 4,90 ab dem ersten abweichenden Tag; offene Umsaetze und Transit", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const rec = await recordPayment(inv.id, { amountCents: inv.grossCents, paidAt: PAID, method: "TRANSFER", isSkonto: false, applySkonto: false }, { now: PAID, orgId, actor: "tester", provider: "BANK", providerPaymentId: "bal:1" });
    const credit = await bankTx("2458-03-05", "CRDT", inv.grossCents, "MATCHED");
    await dbInternal.bankMatch.create({ data: { orgId, transactionId: credit, invoiceId: inv.id, paymentId: rec.recorded.id, amountCents: inv.grossCents, kind: "PAYMENT", confirmedBy: "tester" }, select: { id: true } });
    await runPostingTasks({ orgId, now: RUN });
    expect(inv.grossCents).toBe(11_900);

    // Auszug Ende Maerz: 1.000 + 119 - 4,90 = 1.114,10; die Gebuehr ist im Journal noch nicht gebucht.
    await statement("2458-03-31", "CLBD", 111_410, "S1");
    const feeTx = await bankTx("2458-03-10", "DBIT", 490);
    // Umbuchung: ein Paar (A -> B) und eine einzelne ohne Gegenseite
    const pairA = await bankTx("2458-03-12", "DBIT", 5000, "MATCHED");
    const pairB = await bankTx("2458-03-12", "CRDT", 5000, "MATCHED");
    const lone = await bankTx("2458-03-20", "DBIT", 7000, "MATCHED");
    const assign = (transactionId: string, amountCents: number, counterpartTransactionId: string | null) =>
      dbInternal.bankAssignment.create({
        data: { orgId, transactionId, kind: "ASSIGN", target: "CATEGORY", amountCents, categoryKey: "UMBUCHUNG", counterpartTransactionId, createdBy: "tester" },
        select: { id: true },
      });
    await assign(pairA, 5000, pairB);
    await assign(pairB, 5000, null);
    await assign(lone, 7000, null);

    const a = await check();
    expect(a.ibanMasked).toBe("DE89 **** 3000");
    expect(a.status).toBe("DEVIATION");
    expect(a.latest).toEqual({ date: "2458-03-31", code: "CLBD", statementCents: 111_410, journalCents: 111_900, differenceCents: 490 });
    expect(a.differenceCents).toBe(490);
    expect(a.firstDeviationDate).toBe("2458-03-31");
    expect(a.openTransactions).toEqual({ count: 1, restCents: -490 });
    expect(a.openTransit).toEqual({ count: 1, cents: -7000 });
    expect(feeTx).toBeTruthy();
  });

  it("nach Buchung der Gebuehr: Differenz 0, keine Abweichung", async () => {
    await createManualEntry(
      orgId,
      { mode: "CATEGORY", categoryKey: "BANKGEBUEHREN", flow: "OUT", grossCents: 490, moneyAccountNumber: bank, date: "2458-03-10", text: "Kontofuehrung", reason: "Gebuehr laut Kontoauszug", idempotencyKey: randomUUID() },
      "tester",
      { now: NOW },
    );
    const a = await check();
    expect(a).toMatchObject({ status: "OK", differenceCents: 0, firstDeviationDate: null });
    expect(a.latest).toMatchObject({ journalCents: 111_410, statementCents: 111_410, differenceCents: 0 });
  });

  it("Salden nach dem Auswertungstag zaehlen nicht; Konto ohne Saldo meldet NO_STATEMENT", async () => {
    await statement("2459-01-31", "CLBD", 1, "FUTURE");
    expect((await check()).latest?.date).toBe("2458-03-31");
    await dbInternal.ledgerAccount.create({ data: { orgId, number: 1210, name: "Zweites Konto", kind: "MONEY" }, select: { id: true } });
    await setLedgerIban(orgId, { accountNumber: 1210, iban: "DE02120300000000202051" }, "tester", { now: NOW });
    const r = await getBalanceCheck(orgId, { now: NOW });
    expect(r.accounts.find((x) => x.accountNumber === 1210)).toMatchObject({ status: "NO_STATEMENT", latest: null, differenceCents: 0 });
  });

  it("Auswertung nur der eigenen Firma", async () => {
    const other = await mkPostingOrg({ year: YEAR, name: "Saldo Abgleich Fremd" });
    expect((await getBalanceCheck(other.orgId, { now: NOW })).accounts).toEqual([]);
  });
});

describe("statementPoints", () => {
  const row = (importId: string, ref: string | null, code: string, date: string, cents: number, at = 0) => ({
    importId,
    statementRef: ref,
    code,
    balanceDate: day(date),
    amountCents: cents,
    createdAt: new Date(1_000_000 + at),
  });

  it("CLBD je Meldung, mehrere Meldungen aufsteigend nach Tag", () => {
    const pts = statementPoints([row("a", "1", "CLBD", "2458-02-28", 10), row("a", "1", "OPBD", "2458-02-01", 1), row("b", "2", "CLBD", "2458-03-31", 20)], "2458-12-31");
    expect(pts).toEqual([
      { date: "2458-02-28", code: "CLBD", cents: 10 },
      { date: "2458-03-31", code: "CLBD", cents: 20 },
    ]);
  });

  it("juengste Meldung ohne CLBD: ITBD, sonst CLAV; aeltere Meldungen ohne CLBD zaehlen nicht", () => {
    expect(statementPoints([row("a", "1", "CLBD", "2458-02-28", 10), row("b", "2", "ITBD", "2458-03-15", 15), row("b", "2", "CLAV", "2458-03-15", 99)], "2458-12-31")).toEqual([
      { date: "2458-02-28", code: "CLBD", cents: 10 },
      { date: "2458-03-15", code: "ITBD", cents: 15 },
    ]);
    expect(statementPoints([row("b", "2", "CLAV", "2458-03-15", 99)], "2458-12-31")).toEqual([{ date: "2458-03-15", code: "CLAV", cents: 99 }]);
    expect(statementPoints([row("a", "1", "ITBD", "2458-02-28", 10), row("b", "2", "CLBD", "2458-03-31", 20)], "2458-12-31")).toEqual([{ date: "2458-03-31", code: "CLBD", cents: 20 }]);
  });

  it("gleicher Tag: der spaeter importierte Saldo gewinnt; negative Salden bleiben vorzeichenbehaftet", () => {
    expect(statementPoints([row("a", "1", "CLBD", "2458-03-31", -500, 0), row("b", "1", "CLBD", "2458-03-31", -400, 10)], "2458-12-31")).toEqual([{ date: "2458-03-31", code: "CLBD", cents: -400 }]);
  });
});
