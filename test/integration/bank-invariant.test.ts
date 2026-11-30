/**
 * Invariante je Bankumsatz: allocatedCents = aktive Zahlungs-Matches (PAYMENT − UNDO) + aktive Zuordnungen (ASSIGN − UNDO).
 * Gemischte Zuordnung Rechnung + Kategorie ohne Doppelbuchung (A5), Rueckgaben eigener Zahlungen nie an Kundenrechnungen,
 * Abweichung -> Rollback mit BANK_CONFLICT (Zahlungsstorno: PaymentError mit festem Text). Testjahr 2462.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { checkAllocationInvariantWithinTx } from "@/domain/accounting/bank/invariant";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { BankAllocationError, BankConflictError, INVARIANT_TEXT } from "@/domain/bank/errors";
import { PaymentError } from "@/domain/invoice/payment";
import { confirmBankMatch, ignoreBankTransaction, undoBankMatch } from "@/domain/bank/confirm";
import { confirmBankReturn } from "@/domain/bank/return";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { mkPostingInvoice } from "../helpers/posting-fixtures";
import { assignmentsOf, mkAccountingTx, mkBankAccountingOrg, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

const ISSUE = new Date("2462-07-01T10:00:00.000Z");
const NOW = new Date("2462-07-20T08:00:00.000Z");
const bankOpts = { actor: "tester", createdBy: "user" as const, now: NOW };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;

const invariant = (txId: string) => dbInternal.$transaction((tx) => checkAllocationInvariantWithinTx(tx, o.orgId, txId));

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: 2462, name: "Bank Invariante" });
}, 120_000);

describe("Invariante", () => {
  it("CRDT teils Rechnung, teils Kategorie: Invariante haelt, Rechnung ueber den Zahlungslauf, keine BANK-Doppelbuchung", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents + 1_000, day: "2462-07-05", direction: "CRDT" });
    const c = await confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, bankOpts);
    expect(c.transaction).toMatchObject({ status: "PARTIAL", allocatedCents: inv.grossCents });
    const a = await assignBankTransaction(
      o.orgId,
      txId,
      { expectedAllocatedCents: inv.grossCents, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "ZINSERTRAG", amountCents: 1_000 }] },
      "tester",
      { now: NOW, createdBy: "user" },
    );
    expect(a.transaction).toMatchObject({ status: "MATCHED", allocatedCents: inv.grossCents + 1_000 });
    expect(await invariant(txId)).toMatchObject({ ok: true, allocatedCents: inv.grossCents + 1_000, matchCents: inv.grossCents, assignmentCents: 1_000 });

    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const paymentId = c.payments[0]!.paymentId;
    const payEntries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "PAYMENT", originId: paymentId }, select: { id: true, lines: { select: { accountNumber: true, side: true, amountCents: true } } } });
    expect(payEntries).toHaveLength(1);
    expect(payEntries[0]!.lines).toContainEqual({ accountNumber: o.bank, side: "D", amountCents: inv.grossCents });
    // Genau eine BANK-Buchung (die Kategorie), keine zur Zahlung.
    const bankEntries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "BANK", originId: { in: [paymentId, a.assignments[0]!.id] } }, select: { originId: true } });
    expect(bankEntries).toEqual([{ originId: a.assignments[0]!.id }]);

    // Zahlung zuruecknehmen: Kategorie bleibt, Invariante haelt.
    const match = await dbInternal.bankMatch.findFirstOrThrow({ where: { transactionId: txId, kind: "PAYMENT" }, select: { id: true } });
    const v = await undoBankMatch(o.orgId, txId, { matchId: match.id, reason: "Falsch zugeordnet" }, bankOpts);
    expect(v).toMatchObject({ status: "PARTIAL", allocatedCents: 1_000 });
    expect(await invariant(txId)).toMatchObject({ ok: true, matchCents: 0, assignmentCents: 1_000 });
    // Kategorie zuruecknehmen: OPEN, Invariante haelt.
    const u = await undoBankAssignment(o.orgId, txId, { assignmentId: a.assignments[0]!.id, reason: "Ebenfalls falsch zugeordnet", idempotencyKey: key() }, "tester", { now: NOW });
    expect(u.transaction).toMatchObject({ status: "OPEN", allocatedCents: 0 });
    expect(await invariant(txId)).toMatchObject({ ok: true, allocatedCents: 0 });
  });

  it("manuelle Teil-Gegenbuchung einer Bankzahlung und ignorierter Rest: Invariante haelt", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents + 500, day: "2462-07-06", direction: "CRDT" });
    const c = await confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, bankOpts);
    await reversePayment(c.payments[0]!.paymentId, { amountCents: 900, reason: "Teilerstattung" }, { orgId: o.orgId, actor: "tester", now: NOW });
    expect(await invariant(txId)).toMatchObject({ ok: true, matchCents: inv.grossCents - 900 });
    await ignoreBankTransaction(o.orgId, txId, { reasonCode: "NOT_RELEVANT", reason: "Rest ist Ueberzahlung" }, bankOpts);
    expect(await invariant(txId)).toMatchObject({ ok: true });
  });

  it("Rueckbuchung (RETURN -> RETURN_DONE): Bestandsregel ohne Zuordnungsbetrag, Ursprungsumsatz unveraendert", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents, day: "2462-07-07", direction: "CRDT" });
    const c = await confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, bankOpts);
    const retTx = await mkAccountingTx(o, { amountCents: inv.grossCents + 300, day: "2462-07-09", direction: "DBIT", status: "RETURN" });
    const r = await confirmBankReturn(o.orgId, retTx, { paymentId: c.payments[0]!.paymentId }, bankOpts);
    expect(r.transaction).toMatchObject({ status: "RETURN_DONE", allocatedCents: 0 });
    expect(await invariant(retTx)).toMatchObject({ ok: true, allocatedCents: 0, matchCents: 0 });
    expect(await invariant(txId)).toMatchObject({ ok: true, allocatedCents: inv.grossCents });
  });

  it("Rueckgabe eigener Zahlung (OWN_RETURN) nie an eine Kundenrechnung", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents, day: "2462-07-08", direction: "CRDT", kind: "OWN_RETURN" });
    await expect(confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, bankOpts)).rejects.toBeInstanceOf(BankAllocationError);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id } })).toBe(0);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Abweichung (verfaelschter Betrag): Rollback ohne Reste in Bestaetigung und Zuordnung", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents * 2, day: "2462-07-10", direction: "CRDT" });
    await dbInternal.bankTransaction.update({ where: { id: txId }, data: { allocatedCents: 100, status: "PARTIAL" }, select: { id: true } });
    expect(await invariant(txId)).toMatchObject({ ok: false, allocatedCents: 100, matchCents: 0, assignmentCents: 0 });
    const journalBefore = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });

    await expect(confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 100 }, bankOpts)).rejects.toBeInstanceOf(BankConflictError);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id } })).toBe(0);
    expect(await dbInternal.bankMatch.count({ where: { transactionId: txId } })).toBe(0);

    let err: unknown = null;
    try {
      await assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 100, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "ZINSERTRAG", amountCents: 500 }] }, "tester", { now: NOW, createdBy: "user" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AccountingError);
    expect((err as AccountingError).code).toBe("BANK_CONFLICT");
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(journalBefore);
    expect(await txState(txId)).toEqual({ status: "PARTIAL", allocatedCents: 100 });
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entityId: txId } })).toBe(0);
  });

  it("manuelle Gegenbuchung einer Bankzahlung: verfaelschter Umsatz -> Rollback ohne Gegenbuchung; Org-Sperre vor allen Zeilensperren", async () => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents, day: "2462-07-11", direction: "CRDT" });
    const c = await confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, bankOpts);
    const paymentId = c.payments[0]!.paymentId;
    // Umsatz verfaelschen: die Invariante (allocated = Matches + Zuordnungen) wuerde nach der Gegenbuchung verletzt.
    await dbInternal.bankTransaction.update({ where: { id: txId }, data: { allocatedCents: inv.grossCents + 700 }, select: { id: true } });
    let err: unknown = null;
    try {
      await reversePayment(paymentId, { amountCents: 900, reason: "Teilerstattung" }, { orgId: o.orgId, actor: "tester", now: NOW });
    } catch (e) {
      err = e;
    }
    // Dauerhafte Abweichung: fester Text ohne „neu laden“, PaymentError (409 in Rechnungsroute, REST, MCP).
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as PaymentError).message).toBe(INVARIANT_TEXT);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id, kind: "REVERSAL" } })).toBe(0);
    expect(await dbInternal.bankMatch.count({ where: { transactionId: txId, kind: "UNDO" } })).toBe(0);
    expect(await txState(txId)).toMatchObject({ allocatedCents: inv.grossCents + 700 });
    await dbInternal.bankTransaction.update({ where: { id: txId }, data: { allocatedCents: inv.grossCents }, select: { id: true } });

    // Sperrfolge D12 (Org -> Umsatz -> Rechnung): die Org-Sperre steht in `reversePayment` vor dem Rumpf (unter SQLite kein Effekt, Postgres-Rennen in CI).
    const src = readFileSync(path.join(process.cwd(), "src/domain/invoice/payment-reversal.ts"), "utf8");
    const wrapper = src.slice(src.indexOf("export async function reversePayment("));
    expect(wrapper.indexOf("lockOrganization(tx, opts.orgId)")).toBeGreaterThan(-1);
    expect(wrapper.indexOf("lockOrganization(tx, opts.orgId)")).toBeLessThan(wrapper.indexOf("reversePaymentWithinTx(tx"));
  });

  it("Kette gueltig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
