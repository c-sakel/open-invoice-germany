/**
 * Eingangsbelege in Fremdwährung: Kursvorschlag (Monatskurs des Leistungsmonats), Speichern und Ändern des Kurses, Buchen in
 * Euro samt § 13b, Zahlung über die Bank mit Kursdifferenz (Ertrag/Aufwand, Rechnung und Gutschrift, offen und sofort
 * bezahlt), Rücknahme, Vorschläge, EÜR (gezahlter Betrag geht auf) und DATEV-Stapel (Kontensummen wie im Journal).
 * Belegjahr 2093 (DATEV kennt nur Jahre 20xx), Uhr 2094-02-10. Kurse werden nur für dieses Jahr angelegt.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { bankProposals, acceptBankProposal } from "@/domain/accounting/bank/proposal";
import { bookReceiptWithPayment, paymentsForReceipt } from "@/domain/accounting/bank/receipt-payment";
import { runJournalBatch } from "@/domain/accounting/datev/run";
import { saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { getIncomingFx, setIncomingFxRate } from "@/domain/accounting/incoming/fx";
import { recordIncomingPayment } from "@/domain/accounting/incoming/payment";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { loadIncomingPanelCore, loadReceiptPaymentsCore, saveFxRateCore } from "@/components/incoming/incoming-accounting-core";
import { bookReceiptCore } from "@/components/incoming/incoming-book-core";
import { setCategoryCore } from "@/components/incoming/incoming-bulk-core";
import { bookingConcerns } from "@/domain/accounting/incoming/concerns";
import { payablesById } from "@/domain/transfer/payables";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { mkIncoming, mkSupplier, type MkIncomingOptions } from "../helpers/accounting-incoming";
import { mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { accountBalance, closeMonth, linesOf, mkAccountingTx, txState } from "../helpers/bank-accounting";
import { batchFiles, batchRowsOf, datevBalances, exportedEntryIds, journalBalances } from "../helpers/datev-batch";

const Y = 2093;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const at = (iso: string): Date => new Date(`${iso}T10:00:00.000Z`);
const RATE = 1_084_000;
/** 20,00 USD zu 1,0840 = 18,45 EUR. */
const USD = 20_00;
const EUR = 18_45;
const RC: AllocationLineInput[] = [{ categoryKey: "FREMDLEISTUNG_13B", netCents: EUR, taxCode: "RC13B_OTHER" }];
const RC_TAX = 3_51;
const PAYABLES = 1600;
const FX_LOSS = 2150;
const FX_GAIN = 2660;

let o: ReportTestOrg;

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.details[0] ? `${e.code}: ${e.details[0]}` : e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    throw e;
  }
  return "OK";
};

const usdDoc = (day: string, extra: Partial<MkIncomingOptions> = {}, orgId = o.orgId) => mkIncoming(orgId, { issueDate: at(day), grossCents: USD, currency: "USD", ...extra });
const setRate = (id: string, rateMicros: number | null, orgId = o.orgId) => setIncomingFxRate(orgId, id, { rateMicros }, "tester", { now: NOW });
const view = (id: string, orgId = o.orgId) => getIncomingAccounting(orgId, id, { now: NOW });

/** Beleg über 20,00 USD mit Kurs und Kontierung § 13b (ungebucht). */
async function ready(day: string, extra: Partial<MkIncomingOptions> = {}, org = o, lines = RC): Promise<string> {
  const id = await usdDoc(day, extra, org.orgId);
  await setRate(id, RATE, org.orgId);
  await saveIncomingAllocation(org.orgId, id, { lines }, "tester", { now: NOW });
  return id;
}
async function open(day: string, extra: Partial<MkIncomingOptions> = {}, org = o, lines = RC): Promise<{ id: string; entryId: string }> {
  const id = await ready(day, extra, org, lines);
  return { id, entryId: (await bookIncomingInvoice(org.orgId, id, { mode: "OPEN" }, "tester", { now: NOW })).entryId };
}
async function assign(txId: string, line: Record<string, unknown>, expected = 0, org = o) {
  const r = await assignBankTransaction(org.orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: `k-${randomUUID()}`, assignments: [line] }, "tester", { now: NOW, createdBy: "user" });
  return r.assignments[0]!;
}
const debit = (day: string, amountCents: number, extra: Record<string, unknown> = {}, org = o) => mkAccountingTx(org, { amountCents, day, direction: "DBIT", ...extra });
const pay = (incomingInvoiceId: string, amountCents: number, fxSettled?: boolean) => ({ target: "INCOMING_PAYMENT", incomingInvoiceId, amountCents, ...(fxSettled ? { fxSettled } : {}) });
const paid = (incomingInvoiceId: string, amountCents: number, fxSettled?: boolean) => ({ target: "INCOMING_PAID", incomingInvoiceId, amountCents, ...(fxSettled ? { fxSettled } : {}) });

beforeAll(async () => {
  for (const [currency, month, rateMicros] of [["USD", "02", 1_100_000], ["USD", "03", RATE], ["CHF", "03", 950_000]] as const) {
    await dbInternal.exchangeRate.create({ data: { source: "MONTHLY", currency, rateDate: new Date(`${Y}-${month}-01T00:00:00.000Z`), rateMicros } });
  }
  o = await mkReportOrg({ year: Y, name: "Fremdwährung GmbH", now: NOW });
}, 120_000);

afterAll(async () => {
  await dbInternal.exchangeRate.deleteMany({ where: { rateDate: { gte: new Date(`${Y}-01-01T00:00:00.000Z`), lt: new Date(`${Y + 1}-01-01T00:00:00.000Z`) } } });
});

describe("Kurs am Beleg", () => {
  it("ohne Kurs gesperrt; Vorschlag = Monatskurs; danach stehen alle Beträge in Euro", async () => {
    const id = await usdDoc(`${Y}-03-10`);
    expect(await view(id)).toMatchObject({ header: { currency: "USD", grossCents: USD }, fx: null, blockers: ["CURRENCY_UNSUPPORTED", "ALLOCATION_MISSING"] });
    expect(await getIncomingFx(o.orgId, id, { now: NOW })).toEqual({ currency: "USD", grossCents: USD, current: null, proposal: { rateMicros: RATE, rateDate: new Date(`${Y}-03-01T00:00:00.000Z`), source: "BMF_MONTHLY" } });
    await setRate(id, RATE);
    const v = await view(id);
    expect(v.header).toMatchObject({ currency: "EUR", grossCents: EUR });
    expect(v.fx).toEqual({ currency: "USD", grossCents: USD, rateMicros: RATE, rateDate: new Date(`${Y}-03-01T00:00:00.000Z`), source: "BMF_MONTHLY" });
    expect(v.blockers).toEqual(["ALLOCATION_MISSING"]);
    // Eigener Kurs: Quelle von Hand; entfernen: wieder gesperrt.
    expect(await setRate(id, 1_000_000)).toMatchObject({ source: "MANUAL", rateDate: at(`${Y}-03-10`) });
    expect((await view(id)).header.grossCents).toBe(USD);
    expect(await setRate(id, null)).toBeNull();
    expect((await view(id)).blockers[0]).toBe("CURRENCY_UNSUPPORTED");
    const log = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entityId: id, action: "FX_RATE" }, select: { id: true } });
    expect(log).toHaveLength(3);
  });

  it("das Leistungsdatum der E-Rechnung geht dem Belegdatum vor", async () => {
    const id = await usdDoc(`${Y}-03-02`);
    await dbInternal.incomingInvoice.update({ where: { id }, data: { deliveryDate: at(`${Y}-02-20`) }, select: { id: true } });
    expect((await getIncomingFx(o.orgId, id, { now: NOW }))?.proposal?.rateMicros).toBe(1_100_000);
  });

  it("Steuerzeilen: Brutto führt, die Zeilen gehen in Euro genau auf", async () => {
    const manual = { supplierName: "Muster Inc.", number: "R-1", issueDate: `${Y}-03-10`, currency: "USD", grossCents: 226_00, taxes: [{ rateBasisPoints: 1900, netCents: 100_00, taxCents: 19_00 }, { rateBasisPoints: 700, netCents: 100_00, taxCents: 7_00 }] };
    const id = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, currency: null, number: null, supplierName: null, manualJson: JSON.stringify(manual) });
    await setRate(id, RATE);
    const v = await view(id);
    // 226,00 USD = 208,49 EUR; 119,00 = 109,78 (Steuer 17,53), 107,00 = 98,71 (Steuer 6,46).
    expect(v.header.grossCents).toBe(208_49);
    expect(v.suggestion.map((l) => [l.netCents, l.taxCents, l.taxCode])).toEqual([[92_25, 17_53, "VST19"], [92_25, 6_46, "VST7"]]);
    expect(v.suggestion.reduce((s, l) => s + l.netCents + (l.taxCents ?? 0), 0)).toBe(208_49);
    // Anderes Belegdatum: der Kurs gehört nicht mehr dazu und ist neu zu bestätigen.
    await updateIncomingInvoice(o.orgId, id, { manual: { ...manual, number: "R-2" } }, "tester", NOW);
    expect((await view(id)).fx).not.toBeNull();
    await updateIncomingInvoice(o.orgId, id, { manual: { ...manual, issueDate: `${Y}-02-10` } }, "tester", NOW);
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { fxCurrency: true, fxRateMicros: true, fxRateDate: true, fxRateSource: true } })).toEqual({ fxCurrency: null, fxRateMicros: null, fxRateDate: null, fxRateSource: null });
  });

  it("nicht bei Euro, nicht gebucht, nicht fremd, kein Kurs außerhalb der Grenzen", async () => {
    const eur = await usdDoc(`${Y}-03-10`, { currency: "EUR" });
    expect(await getIncomingFx(o.orgId, eur)).toBeNull();
    expect(await code(setRate(eur, RATE))).toMatch(/^VALIDATION: Ein Kurs gehört nur/);
    const { id } = await open(`${Y}-05-10`);
    expect(await code(setRate(id, 1_000_000))).toBe("INCOMING_BOOKED");
    const other = await mkReportOrg({ year: Y, name: "Fremde Firma GmbH", now: NOW });
    expect(await code(setRate(id, RATE, other.orgId))).toBe("NOT_FOUND");
    expect(await code(getIncomingFx(other.orgId, id))).toBe("NOT_FOUND");
    const free = await usdDoc(`${Y}-03-10`);
    for (const bad of [0, -1, 1.5, 2_000_000_001]) expect(await code(setRate(free, bad))).toMatch(/^VALIDATION/);
    // Der Kurs gilt nur für die Währung, für die er gespeichert wurde.
    await setRate(free, RATE);
    await dbInternal.incomingInvoice.update({ where: { id: free }, data: { currency: "CHF" }, select: { id: true } });
    expect((await view(free)).blockers[0]).toBe("CURRENCY_UNSUPPORTED");
  });
});

describe("Buchen und Bezahlen", () => {
  it("§ 13b in Euro; mehr gezahlt: Aufwand aus Währungsumrechnung, Steuer unverändert, Rücknahme öffnet wieder", async () => {
    const { id, entryId } = await open(`${Y}-05-10`);
    const booking = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: entryId }, select: { text: true, lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true, vatKz: true, vatBaseCents: true } } } });
    expect(booking.text).toMatch(/ \(20,00 USD\)$/);
    expect(booking.lines.slice(1)).toEqual([
      { accountNumber: 1787, side: "C", amountCents: RC_TAX, vatKz: "84", vatBaseCents: EUR },
      { accountNumber: 1577, side: "D", amountCents: RC_TAX, vatKz: "67", vatBaseCents: null },
      { accountNumber: PAYABLES, side: "C", amountCents: EUR, vatKz: null, vatBaseCents: null },
    ]);
    const tx = await debit(`${Y}-05-20`, 18_99);
    expect(await code(assign(tx, pay(id, 18_99)))).toBe("OVERPAYMENT");
    const a = await assign(tx, pay(id, 18_99, true));
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [PAYABLES, "D", EUR],
      [o.bank, "C", 18_99],
      [FX_LOSS, "D", 54],
    ]);
    const v = await view(id);
    expect(v.openCents).toBe(0);
    expect(v.payments).toMatchObject([{ amountCents: 18_99, skontoCents: 0, fxDifferenceCents: -54, active: true }]);
    expect(await txState(tx)).toMatchObject({ status: "MATCHED", allocatedCents: 18_99 });

    await undoBankAssignment(o.orgId, tx, { assignmentId: a.id, reason: "Falscher Beleg zugeordnet", idempotencyKey: `k-${randomUUID()}` }, "tester", { now: NOW });
    expect((await view(id)).openCents).toBe(EUR);
    expect(await accountBalance(o.orgId, FX_LOSS)).toBe(0);
    await assign(tx, pay(id, 18_99, true), 0);
    expect((await view(id)).openCents).toBe(0);
  });

  it("weniger gezahlt: ohne Häkchen Teilzahlung, mit Häkchen Ertrag; auch nach einer Teilzahlung", async () => {
    const { id } = await open(`${Y}-05-11`);
    await assign(await debit(`${Y}-05-21`, 10_00), pay(id, 10_00));
    expect((await view(id)).openCents).toBe(8_45);
    const a = await assign(await debit(`${Y}-05-22`, 8_00), pay(id, 8_00, true));
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [PAYABLES, "D", 8_45],
      [o.bank, "C", 8_00],
      [FX_GAIN, "C", 45],
    ]);
    expect((await view(id)).openCents).toBe(0);
    expect(await code(assign(await debit(`${Y}-05-23`, 1_00), pay(id, 1_00, true)))).toBe("OVERPAYMENT");
  });

  it("sofort bezahlt über die Bank: Beleg in Euro, Bank mit dem gezahlten Betrag, Gegenzeile zuletzt", async () => {
    const id = await ready(`${Y}-05-12`);
    const tx = await debit(`${Y}-05-13`, 18_70);
    expect(await code(assign(tx, paid(id, 18_70)))).toBe("RECEIPT_AMOUNT_MISMATCH");
    const a = await assign(tx, paid(id, 18_70, true));
    const lines = await linesOf(a.journalEntryId!);
    expect(lines.slice(1)).toEqual([
      [1787, "C", RC_TAX],
      [1577, "D", RC_TAX],
      [FX_LOSS, "D", 25],
      [o.bank, "C", 18_70],
    ]);
    expect(lines[0]!.slice(1)).toEqual(["D", EUR]);
    expect((await view(id)).openCents).toBe(0);
  });

  it("Gutschrift: mehr erstattet ist Ertrag, weniger ist Aufwand", async () => {
    const more = await open(`${Y}-05-14`, { docType: "CREDIT_NOTE" });
    const credit = (day: string, amountCents: number) => mkAccountingTx(o, { amountCents, day, direction: "CRDT" });
    const a = await assign(await credit(`${Y}-05-24`, 18_60), pay(more.id, 18_60, true));
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [PAYABLES, "C", EUR],
      [o.bank, "D", 18_60],
      [FX_GAIN, "C", 15],
    ]);
    const less = await open(`${Y}-05-14`, { docType: "CREDIT_NOTE" });
    const b = await assign(await credit(`${Y}-05-25`, 18_00), pay(less.id, 18_00, true));
    expect((await linesOf(b.journalEntryId!))[2]).toEqual([FX_LOSS, "D", 45]);
  });

  it("Schutz: über 20 % Abweichung, Euro-Beleg, gleiche Idempotenz-Id", async () => {
    const { id } = await open(`${Y}-05-15`);
    expect(await code(assign(await debit(`${Y}-05-26`, 22_15), pay(id, 22_15, true)))).toMatch(/^VALIDATION: Der gezahlte Betrag weicht um mehr als 20 %/);
    expect(await code(assign(await debit(`${Y}-05-26`, 14_75), pay(id, 14_75, true)))).toMatch(/^VALIDATION: Der gezahlte/);
    const eur = await mkIncoming(o.orgId, { issueDate: at(`${Y}-05-15`), grossCents: EUR });
    await saveIncomingAllocation(o.orgId, eur, { lines: RC }, "tester", { now: NOW });
    expect(await code(assign(await debit(`${Y}-05-26`, 18_00), paid(eur, 18_00, true)))).toBe("RECEIPT_AMOUNT_MISMATCH");
    await bookIncomingInvoice(o.orgId, eur, { mode: "OPEN" }, "tester", { now: NOW });
    expect(await code(assign(await debit(`${Y}-05-26`, 18_00), pay(eur, 18_00, true)))).toMatch(/^VALIDATION: Eine Kursdifferenz gibt es nur/);

    const deposit = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, systemKey: "PRIVATE_DEPOSIT" }, select: { number: true } });
    const input = { amountCents: 18_50, fxSettled: true, paidAt: `${Y}-05-27`, moneyAccountNumber: deposit.number, idempotencyKey: randomUUID() };
    const first = await recordIncomingPayment(o.orgId, id, input, "tester", { now: NOW });
    expect(first).toMatchObject({ fxDifferenceCents: -5, openCents: 0, replayed: false });
    expect(await recordIncomingPayment(o.orgId, id, input, "tester", { now: NOW })).toMatchObject({ paymentId: first.paymentId, fxDifferenceCents: -5, replayed: true });
    expect(await code(recordIncomingPayment(o.orgId, id, { ...input, fxSettled: false }, "tester", { now: NOW }))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("Konten: fehlendes wird angelegt, anders belegtes gemeldet; SKR04", async () => {
    const org = await mkReportOrg({ year: Y, name: "Altbestand GmbH", now: NOW, chart: "SKR04" });
    await dbInternal.ledgerAccount.deleteMany({ where: { orgId: org.orgId, number: { in: [4840, 6880] } } });
    const a = await open(`${Y}-05-10`, {}, org);
    const r = await assign(await debit(`${Y}-05-20`, 18_00, {}, org), pay(a.id, 18_00, true), 0, org);
    expect((await linesOf(r.journalEntryId!))[2]).toEqual([4840, "C", 45]);
    expect(await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId: org.orgId, number: 4840 } }, select: { kind: true, euerKey: true, name: true } })).toEqual({ kind: "REVENUE", euerKey: "BE_SONSTIGE", name: "Erträge aus der Währungsumrechnung" });
    await dbInternal.ledgerAccount.create({ data: { orgId: org.orgId, number: 6880, name: "Eigenes Konto", kind: "ASSET" } });
    const b = await open(`${Y}-05-10`, {}, org);
    expect(await code(assign(await debit(`${Y}-05-20`, 19_00, {}, org), pay(b.id, 19_00, true), 0, org))).toMatch(/^VALIDATION: Das Konto 6880/);
    expect((await view(b.id, org.orgId)).openCents).toBe(EUR);
  });
});

describe("Vorschläge", () => {
  it("Eingangsseite: erst der Kurs mit Vorschlag, danach steht die mitgebrachte Zahlung zur Wahl", async () => {
    const org = await mkReportOrg({ year: Y, name: "Oberfläche GmbH", now: NOW });
    const id = await usdDoc(`${Y}-03-10`, { supplierName: "Cloud Beispiel Inc." }, org.orgId);
    const tx = await debit(`${Y}-03-12`, 18_80, { remittance: "Kartenzahlung" }, org);
    const load = async () => (await loadIncomingPanelCore(org.orgId, id, { now: NOW }))!;
    const before = await load();
    expect(before.foreign).toMatchObject({ currency: "USD", grossCents: USD, proposal: { rateMicros: RATE, source: "BMF_MONTHLY", day: `${Y}-03-01` }, current: null });
    expect(await loadReceiptPaymentsCore(org.orgId, before.view, tx)).toMatchObject({ matches: [], preselected: null, wanted: { problem: expect.stringContaining("zuerst den Wechselkurs") } });

    expect(await saveFxRateCore(org.orgId, "tester", id, { rateMicros: 0 }, { now: NOW })).toMatchObject({ ok: false });
    expect(await saveFxRateCore(o.orgId, "tester", id, { rateMicros: RATE }, { now: NOW })).toMatchObject({ ok: false });
    expect((await load()).foreign?.current).toBeNull();
    expect(await saveFxRateCore(org.orgId, "tester", id, { rateMicros: RATE }, { now: NOW })).toEqual({ ok: true, data: null });
    const after = await load();
    expect(after.foreign?.current).toEqual({ rateMicros: RATE, source: "BMF_MONTHLY", day: `${Y}-03-01` });
    expect(after.view.header).toMatchObject({ grossCents: EUR, currency: "EUR" });
    expect(await loadReceiptPaymentsCore(org.orgId, after.view, tx)).toMatchObject({ preselected: tx, wanted: null, matches: [{ fxDifferenceCents: -35 }] });
    // Ohne mitgebrachte Zahlung reicht ein ähnlicher Betrag allein nicht.
    expect(await loadReceiptPaymentsCore(org.orgId, after.view)).toEqual({ matches: [], preselected: null, wanted: null });
  });

  it("ähnlicher Betrag nur mit weiterem Hinweis; der mitgebrachte Umsatz gilt auch so; Beleg und Zahlung in einem Schritt", async () => {
    const org = await mkReportOrg({ year: Y, name: "Vorschlag GmbH", now: NOW });
    const id = await ready(`${Y}-05-10`, { number: "INV-4711", supplierName: "Cloud Beispiel Inc.", supplierContactId: await mkSupplier(org.orgId, "Cloud Beispiel Inc.") }, org);
    const plain = await debit(`${Y}-05-12`, 18_80, { remittance: "Kartenzahlung" }, org);
    expect(await paymentsForReceipt(org.orgId, id)).toEqual([]);
    expect(await paymentsForReceipt(org.orgId, id, plain)).toMatchObject([{ transactionId: plain, amountCents: 18_80, fxDifferenceCents: -35, reasons: ["FX"], strong: false }]);
    const withAmount = await debit(`${Y}-05-13`, 18_90, { remittance: "Kartenzahlung 20,00 USD Kurs 1,0582" }, org);
    const far = await debit(`${Y}-05-13`, 25_00, { remittance: "INV-4711 20,00 USD" }, org);
    expect((await paymentsForReceipt(org.orgId, id)).map((m) => m.transactionId)).toEqual([withAmount]);
    expect(far).not.toBe(withAmount);

    const proposal = (await bankProposals(org.orgId, [withAmount])).get(withAmount);
    expect(proposal).toMatchObject({ kind: "RECEIPT", level: "CHECK", acceptable: true, amountCents: 18_90, fxDifferenceCents: -45, reasons: ["FX"] });

    const input = { transactionId: plain, amountCents: 18_80, skontoCents: 0, fxSettled: true, expectedAllocatedCents: 0, idempotencyKey: `k-${randomUUID()}` };
    expect(await code(bookReceiptWithPayment(org.orgId, id, { ...input, fxSettled: false }, "tester", { createdBy: "user", now: NOW }))).toBe("BANK_CONFLICT");
    const r = await bookReceiptWithPayment(org.orgId, id, input, "tester", { createdBy: "user", now: NOW });
    expect(r.replayed).toBe(false);
    expect(await bookReceiptWithPayment(org.orgId, id, input, "tester", { createdBy: "user", now: NOW })).toEqual({ ...r, replayed: true });
    expect(await accountBalance(org.orgId, FX_LOSS)).toBe(35);

    const second = await open(`${Y}-05-13`, { number: "INV-4712" }, org);
    const tx = await debit(`${Y}-05-14`, 18_00, { remittance: "INV-4712" }, org);
    const p = (await bankProposals(org.orgId, [tx])).get(tx)!;
    expect(p).toMatchObject({ kind: "RECEIPT", booked: true, fxDifferenceCents: 45 });
    await acceptBankProposal(org.orgId, tx, p.fingerprint, "tester", { createdBy: "user", now: NOW });
    expect((await view(second.id, org.orgId)).openCents).toBe(0);
    expect(await accountBalance(org.orgId, FX_GAIN)).toBe(-45);
  });
});

describe("Auswertung und Übergabe", () => {
  const prevArchive = process.env.ARCHIVE_DIR;
  let tmp: string;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oig-fx-"));
    process.env.ARCHIVE_DIR = tmp;
  });
  afterAll(async () => {
    if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
    else process.env.ARCHIVE_DIR = prevArchive;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("EÜR: Ausgaben minus Kursertrag ergeben genau das gezahlte Geld; DATEV-Stapel und Hashkette stimmen", async () => {
    const org = await mkReportOrg({ year: Y, name: "Übergabe GmbH", now: NOW });
    await saveDatevSettings(org.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
    await confirmDatevMapping(org.orgId, "mit der Kanzlei abgestimmt", "test");
    await saveCreditorSettings(org.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
    const VST: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 15_50, taxCode: "VST19", taxCents: 2_95 }];
    const a = await open(`${Y}-05-10`, {}, org);
    await assign(await debit(`${Y}-05-20`, 18_99, {}, org), pay(a.id, 18_99, true), 0, org);
    const b = await open(`${Y}-05-11`, {}, org, VST);
    await assign(await debit(`${Y}-05-21`, 18_00, {}, org), pay(b.id, 18_00, true), 0, org);
    const c = await ready(`${Y}-05-12`, {}, org, VST);
    await assign(await debit(`${Y}-05-22`, 18_70, {}, org), paid(c, 18_70, true), 0, org);

    const r = await getEuerReport(org.orgId, { year: Y, formYear: 2026, now: NOW });
    expect(r.complete).toBe(true);
    const cents = (key: string) => r.lines.find((l) => l.lineKey === key)?.formCents ?? 0;
    // Aufwand aus Währungsumrechnung 0,54 + 0,25, Ertrag 0,45.
    expect(cents("Z61:ABZ")).toBe(79);
    expect(cents("Z16:ABZ")).toBe(45);
    expect(cents("Z58:ABZ")).toBe(2 * 2_95);
    expect(r.totals.expensesCents - r.totals.incomeCents).toBe(18_99 + 18_00 + 18_70);

    await closeMonth(org.orgId, Y, 5);
    const run = await runJournalBatch(org.orgId, { month: `${Y}-05` }, "tester", NOW);
    const rows = batchRowsOf((await batchFiles(org.orgId, run.id)).get(`EXTF_Buchungsstapel_${Y}-05.csv`)!);
    const ids = await exportedEntryIds(org.orgId, run.id);
    expect(ids).toHaveLength(5);
    expect(Object.fromEntries(datevBalances(rows))).toEqual(Object.fromEntries(await journalBalances(org.orgId, ids)));
    expect(rows.filter((x) => [x.account, x.counter].some((n) => n === FX_LOSS || n === FX_GAIN)).map((x) => x.cents).sort((x, y) => x - y)).toEqual([25, 45, 54]);
    expect((await verifyOrgChain(org.orgId, "UI")).valid).toBe(true);
  }, 60_000);
});

describe("Zusammenspiel mit Formular, Belegliste und Überweisungen", () => {
  const manual = (number: string, day: string) => ({ supplierName: "Cloud Inc.", number, issueDate: day, currency: "USD", grossCents: USD, iban: "DE89370400440532013000" });
  const blank = () => mkIncoming(o.orgId, { issueDate: null, grossCents: null, currency: null, number: null, supplierName: null });

  it("ohne Kurs setzt die Liste keine Kategorie, mit Kurs in Euro; das Formular bucht mit Kursdifferenz", async () => {
    const id = await blank();
    await updateIncomingInvoice(o.orgId, id, { manual: manual("FX-F1", `${Y}-08-03`) }, "tester", NOW);
    const none = await setCategoryCore(o.orgId, "tester", { ids: [id], categoryKey: "BUEROBEDARF" }, { now: NOW });
    expect(none.ok && none.data[0]).toMatchObject({ ok: false, text: "Zuerst den Kurs am Beleg festlegen." });
    await setRate(id, RATE);
    const set = await setCategoryCore(o.orgId, "tester", { ids: [id], categoryKey: "BUEROBEDARF" }, { now: NOW });
    expect(set.ok && set.data[0]!.ok).toBe(true);
    const lines = (await view(id)).allocation.lines;
    expect(lines.reduce((s, l) => s + l.netCents + l.taxCents, 0)).toBe(EUR);

    const txId = await mkAccountingTx(o, { amountCents: EUR + 20, day: `${Y}-08-05`, direction: "DBIT", remittance: "FX-F1 Cloud Inc." });
    const match = (await paymentsForReceipt(o.orgId, id, txId)).find((m) => m.transactionId === txId)!;
    expect(match).toMatchObject({ amountCents: EUR + 20, fxDifferenceCents: -20 });
    const input = {
      manual: manual("FX-F1", `${Y}-08-03`),
      allocation: { lines: RC },
      booking: { mode: "OPEN" as const },
      payment: { transactionId: txId, amountCents: match.amountCents, skontoCents: 0, expectedAllocatedCents: 0, fxSettled: true, idempotencyKey: randomUUID() },
    };
    const asked = await bookReceiptCore(o.orgId, "tester", id, input, { now: NOW });
    const codes = !asked.ok && asked.concerns ? asked.concerns.map((c) => c.code) : [];
    expect(codes).toContain("PAYMENT_LINK");
    expect(codes).not.toContain("AMOUNT_DIFFERS");
    expect(await bookReceiptCore(o.orgId, "tester", id, { ...input, confirmed: codes }, { now: NOW })).toMatchObject({ ok: true });
    expect((await view(id)).openCents).toBe(0);
    expect((await txState(txId)).allocatedCents).toBe(EUR + 20);
  });

  it("doppelter Beleg wird an den Beträgen des Belegs erkannt, auch bei anderem Kurs", async () => {
    const same = { supplierName: "Doppelt Inc.", supplierVatId: "DE111111125", issueDate: `${Y}-08-10`, currency: "USD", grossCents: USD };
    const doc = (more: object = {}) => mkIncoming(o.orgId, { issueDate: null, grossCents: null, currency: null, number: null, supplierName: null, manualJson: JSON.stringify({ ...same, ...more }) });
    const [a, b, c] = [await doc(), await doc(), await doc({ currency: "CHF" })];
    await setRate(a, RATE);
    await setRate(b, RATE + 10_000);
    const dup = async (id: string) => (await bookingConcerns(o.orgId, id, { lines: RC, withPayment: false }, NOW)).find((x) => x.code === "DUPLICATE");
    expect(await dup(b)).toMatchObject({ otherId: a });
    expect(await dup(c)).toBeUndefined();
  });

  it("mit Kurs steht der Beleg in Euro offen, überwiesen werden kann er trotzdem nicht", async () => {
    const id = await blank();
    await updateIncomingInvoice(o.orgId, id, { manual: { ...manual("FX-U1", `${Y}-08-12`), dueDate: `${Y}-08-26` } }, "tester", NOW);
    await setRate(id, RATE);
    const [p] = await payablesById(o.orgId, [id], NOW);
    expect(p).toMatchObject({ amountCents: EUR, blocked: expect.stringMatching(/ungsw|Währung|Euro/) });
  });
});
