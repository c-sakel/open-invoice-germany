/**
 * Beleg buchen und mit der Bankzahlung verknuepfen (ein Schritt) gegen SQLite: Treffer, Vorauswahl, eine Transaktion ohne
 * Zwischenstand, Wiederholung, Skonto am offen gebuchten Beleg, fremde Firma, Hinweise zur mitgebrachten Zahlung.
 * Testjahr 2442, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { bookReceiptWithPayment, paymentsForReceipt } from "@/domain/accounting/bank/receipt-payment";
import { bookWithPaymentCore, loadIncomingPanelCore, loadReceiptPaymentsCore } from "@/components/incoming/incoming-accounting-core";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { bookedIncomingFixture, mkIncoming, systemAccount } from "../helpers/accounting-incoming";
import { allocationInvariant, assignmentsOf, closeMonth, mkAccountingTx, mkBankAccountingOrg, txState, type BankAccountingOrg, type MkAccountingTx } from "../helpers/bank-accounting";

const YEAR = 2442;
const NOW = new Date(`${YEAR}-06-01T08:00:00.000Z`);
const OPTS = { createdBy: "user" as const, now: NOW };
const GROSS = 11900;
const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }];
const previousSecret = process.env.AUTH_SECRET;

let o: BankAccountingOrg;
const debit = (t: Partial<MkAccountingTx> = {}) => mkAccountingTx(o, { amountCents: GROSS, day: `${YEAR}-03-20`, direction: "DBIT", ...t });
const receipt = (over: Partial<Parameters<typeof mkIncoming>[1]> = {}) => mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS, ...over });
const input = (transactionId: string, over: object = {}) => ({
  transactionId, amountCents: GROSS, skontoCents: 0, expectedAllocatedCents: 0, idempotencyKey: randomUUID(), allocation: { lines: LINES }, ...over,
});
/** Buchungsstand des Belegs, gespeicherte Kontierungszeilen, Stand des Umsatzes. */
const state = async (incomingId: string, txId: string) => ({
  mode: (await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { bookingMode: true } })).bookingMode,
  lines: await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: incomingId } }),
  tx: (await txState(txId))?.status,
});
const NOTHING = { mode: null, lines: 0, tx: "OPEN" };
const loadPayments = async (incomingId: string, wanted?: string) => loadReceiptPaymentsCore(o.orgId, (await loadIncomingPanelCore(o.orgId, incomingId, { now: NOW }))!.view, wanted);

beforeAll(async () => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Beleg Zahlung" });
}, 120_000);
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("Buchen und verknüpfen", () => {
  it("bucht Beleg und Zahlung zusammen; dieselbe Anfrage bucht nicht zweimal", async () => {
    const id = await receipt({ number: "BZ-1001" });
    const tx = await debit({ remittance: "Rechnung BZ-1001" });
    expect(await paymentsForReceipt(o.orgId, id)).toMatchObject([{ transactionId: tx, day: `${YEAR}-03-20`, amountCents: GROSS, skontoCents: 0, strong: true }]);
    const body = input(tx);
    const first = await bookReceiptWithPayment(o.orgId, id, body, "tester", OPTS);
    expect(first.replayed).toBe(false);
    expect(await state(id, tx)).toEqual({ mode: "PAID", lines: 1, tx: "MATCHED" });
    expect(await assignmentsOf(tx)).toMatchObject([{ target: "INCOMING_PAID", amountCents: GROSS }]);
    expect(await allocationInvariant(o.orgId, tx)).toMatchObject({ ok: true });
    expect(await bookReceiptWithPayment(o.orgId, id, body, "tester", OPTS)).toEqual({ ...first, replayed: true });
    expect(await assignmentsOf(tx)).toHaveLength(1);
    expect((await loadPayments(id)).matches).toEqual([]);
  });

  it("scheitert ein Teil, bleibt nichts stehen: geschlossener Monat, unpassende Kontierung, inzwischen vergebene Zahlung", async () => {
    const own = o;
    const id = await receipt({ number: "BZ-1002", issueDate: new Date(Date.UTC(YEAR, 0, 10, 10)) });
    const tx = await debit({ remittance: "BZ-1002", day: `${YEAR}-01-20` });
    const wrong = await bookWithPaymentCore(own.orgId, "tester", id, input(tx, { allocation: { lines: [{ ...LINES[0]!, netCents: 9000 }] } }), { now: NOW });
    expect(wrong).toMatchObject({ ok: false });
    expect(wrong.ok ? "" : wrong.error).toContain("Es wurde nichts gebucht und nichts verknüpft.");
    expect(await state(id, tx)).toEqual(NOTHING);

    await closeMonth(own.orgId, YEAR, 1);
    await expect(bookReceiptWithPayment(own.orgId, id, input(tx), "tester", OPTS)).rejects.toMatchObject({ code: "PERIOD_CLOSED" });
    expect(await state(id, tx)).toEqual(NOTHING);

    const later = await receipt({ number: "BZ-1003" });
    const taken = await debit({ remittance: "BZ-1003" });
    await expect(bookReceiptWithPayment(own.orgId, later, input(taken, { amountCents: GROSS - 1 }), "tester", OPTS)).rejects.toMatchObject({ code: "BANK_CONFLICT" });
    await dbInternal.bankTransaction.update({ where: { id: taken }, data: { status: "IGNORED", ignoredReason: "Test" } });
    await expect(bookReceiptWithPayment(own.orgId, later, input(taken), "tester", OPTS)).rejects.toMatchObject({ code: "BANK_CONFLICT" });
    expect(await state(later, taken)).toEqual({ ...NOTHING, tx: "IGNORED" });
  });

  it("offen gebuchter Beleg: verknüpft auch die Zahlung mit Skonto, ohne neu zu kontieren", async () => {
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: NOW });
    // 2 % Skonto: 119,00 abzueglich 2,38.
    const paid = GROSS - 238;
    await dbInternal.incomingInvoice.update({ where: { id: incomingId }, data: { paymentJson: JSON.stringify({ means: [], terms: "#SKONTO#TAGE=14#PROZENT=2.00#\n", dueDate: null, remittance: null }) } });
    const { number } = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { number: true } });
    const tx = await debit({ remittance: `Zahlung ${number}`, amountCents: paid });
    expect(await loadPayments(incomingId)).toMatchObject({ matches: [{ transactionId: tx, amountCents: paid, skontoCents: 238, strong: false }], preselected: null });
    const r = await bookReceiptWithPayment(o.orgId, incomingId, input(tx, { allocation: undefined, amountCents: paid, skontoCents: 238 }), "tester", OPTS);
    expect(r.seq).toBeGreaterThan(0);
    expect(await state(incomingId, tx)).toEqual({ mode: "OPEN", lines: 1, tx: "MATCHED" });
    expect(await assignmentsOf(tx)).toMatchObject([{ target: "INCOMING_PAYMENT", amountCents: paid }]);
    expect(await dbInternal.incomingPayment.findMany({ where: { incomingInvoiceId: incomingId }, select: { amountCents: true, skontoCents: true } })).toEqual([{ amountCents: paid, skontoCents: 238 }]);
  });

  it("fremde Firma: weder Treffer noch Buchung", async () => {
    const id = await receipt({ number: "BZ-1004" });
    const tx = await debit({ remittance: "BZ-1004" });
    const other = await mkBankAccountingOrg({ year: YEAR, name: "Beleg Zahlung Fremd" });
    expect(await paymentsForReceipt(other.orgId, id)).toEqual([]);
    await expect(bookReceiptWithPayment(other.orgId, id, input(tx), "tester", OPTS)).rejects.toMatchObject({ code: "BANK_CONFLICT" });
    expect(await loadReceiptPaymentsCore(other.orgId, (await loadIncomingPanelCore(o.orgId, id, { now: NOW }))!.view, tx)).toEqual({ matches: [], preselected: null, wanted: null });
    expect(await state(id, tx)).toEqual(NOTHING);
  });
});

describe("Anzeige am Beleg", () => {
  it("ein sicherer Treffer ist vorausgewählt, zwei gleiche nicht, die mitgebrachte Zahlung schon", async () => {
    const id = await receipt({ supplierName: "Gegenpartei Muster", number: "BZ-2001", grossCents: 4321 });
    const a = await debit({ amountCents: 4321 });
    expect(await loadPayments(id)).toMatchObject({ preselected: a, wanted: null });
    const b = await debit({ amountCents: 4321, day: `${YEAR}-03-21` });
    const two = await loadPayments(id);
    expect(two.matches).toHaveLength(2);
    expect(two.preselected).toBeNull();
    expect((await loadPayments(id, b)).preselected).toBe(b);
  });

  it("mitgebrachte Zahlung passt nicht: sagt warum und wählt keine andere vor", async () => {
    const id = await receipt({ number: "BZ-2002", grossCents: 5555 });
    await debit({ amountCents: 5555, remittance: "BZ-2002" });
    const differs = await debit({ amountCents: 6000 });
    const r = await loadPayments(id, differs);
    expect(r).toMatchObject({ preselected: null, wanted: { day: `${YEAR}-03-20`, amountCents: 6000 } });
    expect(r.wanted?.problem).toContain("Betrag passt nicht");
    const early = await debit({ amountCents: 5555, day: `${YEAR}-03-01` });
    expect((await loadPayments(id, early)).wanted?.problem).toContain("Belegdatum liegt nach der Zahlung");
    const { incomingId: paid } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "PAID", now: NOW, moneyAccountNumber: await systemAccount(o.orgId, "PRIVATE_DEPOSIT") });
    expect(await loadPayments(paid, differs)).toMatchObject({ matches: [], preselected: null, wanted: { problem: expect.stringContaining("schon als bezahlt gebucht") } });
    const empty = await receipt({ grossCents: null, issueDate: null, number: null });
    expect((await loadPayments(empty, differs)).wanted?.problem).toContain("zuerst Betrag und Datum");
  });
});
