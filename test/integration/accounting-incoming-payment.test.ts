/**
 * Eingangszahlungen: manuelle Zahlung eines offen gebuchten Eingangsbelegs (voll, Teil, Skonto mit Aufwand-/Vorsteuer-
 * korrektur), Gutschrift-Erstattung, Gegenbuchung, Perioden, Sperren, Skonto-Hinweis im Lesemodell, Rollback und
 * ChangeLog-Kette. Testjahr 2445.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { verifyChain } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { paymentIdFor, recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { getIncomingAccounting, skontoSuggestionFor } from "@/domain/accounting/incoming/read";
import { processIncomingDue } from "@/domain/incoming/due-notify";
import { countIncomingByStatus, listIncomingInvoices } from "@/domain/incoming/list";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { setupAccountingOrg, type AccountingTestOrg } from "../helpers/accounting";
import { bookedIncomingFixture, mkIncoming, systemAccount } from "../helpers/accounting-incoming";

const failOn = vi.hoisted(() => ({ action: null as string | null }));
vi.mock("@/domain/audit", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/domain/audit")>();
  return {
    ...mod,
    appendChangeLog: (async (...args: Parameters<typeof mod.appendChangeLog>) => {
      if (failOn.action !== null && args[1].action === failOn.action) throw new Error("Testfehler nach der Journalbuchung");
      return mod.appendChangeLog(...args);
    }) as typeof mod.appendChangeLog,
  };
});

const YEAR = 2445;
const LINES: AllocationLineInput[] = [
  { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" },
  { categoryKey: "FACHLITERATUR", netCents: 5000, taxCode: "VST7" },
];
const GROSS = 11900 + 5350;
const REASON = "Zahlung falsch erfasst, neu buchen";

let org: AccountingTestOrg;
let orgId: string;
let now: Date;
let bank: number;
let payables: number;

beforeAll(async () => {
  org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Zahlungen" });
  orgId = org.orgId;
  now = org.now;
  bank = await systemAccount(orgId, "BANK");
  payables = await systemAccount(orgId, "PAYABLES");
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    return `OTHER:${e instanceof Error ? e.message : String(e)}`;
  }
  return "OK";
}

const pay = (id: string, raw: Record<string, unknown>, o = orgId) =>
  recordIncomingPayment(o, id, { paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank, ...raw }, "tester", { now });
const reversePay = (paymentId: string, o = orgId) => reverseIncomingPayment(o, paymentId, { reason: REASON }, "tester", { now });
const booked = (opts: Partial<Parameters<typeof bookedIncomingFixture>[0]> = {}) => bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", now, ...opts });

async function categoryAccount(o: string, key: string): Promise<number> {
  const c = await dbInternal.bookingCategory.findFirstOrThrow({ where: { orgId: o, key }, select: { ledgerAccount: { select: { number: true } } } });
  if (!c.ledgerAccount) throw new Error(`Kategorie ${key} ohne Konto`);
  return c.ledgerAccount.number;
}

/** Saldo (Soll − Haben) eines Kontos über die Belegbuchung und alle sie ausgleichenden Buchungen. */
async function docBalance(entryId: string, accountNumber: number): Promise<number> {
  const lines = await dbInternal.journalLine.findMany({
    where: { accountNumber, OR: [{ entryId }, { settlesEntryId: entryId }] },
    select: { side: true, amountCents: true },
  });
  return lines.reduce((s, l) => s + (l.side === "D" ? l.amountCents : -l.amountCents), 0);
}

async function entryOf(entryId: string) {
  return dbInternal.journalEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: {
      origin: true,
      originId: true,
      originKey: true,
      bookingDate: true,
      reversesEntryId: true,
      lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true, customerId: true, settlesEntryId: true, taxCode: true, vatKz: true, categoryKey: true } },
    },
  });
}

async function paymentRow(id: string) {
  return dbInternal.incomingPayment.findUniqueOrThrow({
    where: { id },
    select: { incomingInvoiceId: true, amountCents: true, skontoCents: true, paidAt: true, moneyAccountNumber: true, reversesPaymentId: true, journalEntryId: true, note: true, createdBy: true },
  });
}

async function lastLog(entityId: string, action: string) {
  return dbInternal.changeLog.findFirst({ where: { orgId, entityId, action }, orderBy: { id: "desc" }, select: { entity: true, diffJson: true } });
}

describe("Zahlung erfassen", () => {
  it("Vollzahlung: offen 0, Kreditor des Belegs ausgeglichen, Journal mit Herkunft und Ausgleich, ChangeLog ohne Notiz", async () => {
    const { incomingId, entryId, supplierContactId } = await booked();
    const r = await pay(incomingId, { amountCents: GROSS, note: "Interne Zahlungsnotiz Geheim" });
    expect(r.openCents).toBe(0);
    const e = await entryOf(r.entryId);
    expect(e.origin).toBe("INCOMING_PAYMENT");
    expect(e.originId).toBe(r.paymentId);
    expect(e.originKey).toBe(`INCOMING_PAYMENT:${r.paymentId}#0`);
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 3, 20).getTime());
    expect(e.lines).toEqual([
      expect.objectContaining({ accountNumber: payables, side: "D", amountCents: GROSS, customerId: supplierContactId, settlesEntryId: entryId }),
      expect.objectContaining({ accountNumber: bank, side: "C", amountCents: GROSS, settlesEntryId: entryId }),
    ]);
    expect(await docBalance(entryId, payables)).toBe(0);

    const row = await paymentRow(r.paymentId);
    expect(row).toEqual({
      incomingInvoiceId: incomingId,
      amountCents: GROSS,
      skontoCents: 0,
      paidAt: berlinMidnight(YEAR, 3, 20),
      moneyAccountNumber: bank,
      reversesPaymentId: null,
      journalEntryId: r.entryId,
      note: "Interne Zahlungsnotiz Geheim",
      createdBy: "tester",
    });
    const view = await getIncomingAccounting(orgId, incomingId);
    expect(view.openCents).toBe(0);
    expect(view.payments).toEqual([expect.objectContaining({ id: r.paymentId, active: true, amountCents: GROSS })]);
    // Status bleibt Merker (D5)
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { status: true } })).status).toBe("NEW");

    const log = await lastLog(incomingId, "PAYMENT");
    expect(log?.entity).toBe("INCOMING_INVOICE");
    expect(log?.diffJson).not.toContain("Geheim");
    expect(JSON.parse(log?.diffJson ?? "{}")).toEqual({
      paymentId: r.paymentId,
      entryId: r.entryId,
      seq: r.seq,
      fiscalYear: YEAR,
      amountCents: GROSS,
      skontoCents: 0,
      paidAt: `${YEAR}-03-20`,
      moneyAccountNumber: bank,
      openCents: 0,
    });
  });

  it("zwei Teilzahlungen bis offen 0, danach OVERPAYMENT", async () => {
    const { incomingId, entryId } = await booked();
    expect((await pay(incomingId, { amountCents: 10000 })).openCents).toBe(GROSS - 10000);
    expect(await code(pay(incomingId, { amountCents: GROSS - 10000 + 1 }))).toBe("OVERPAYMENT");
    expect((await pay(incomingId, { amountCents: GROSS - 10000, paidAt: `${YEAR}-03-25` })).openCents).toBe(0);
    expect(await code(pay(incomingId, { amountCents: 1 }))).toBe("OVERPAYMENT");
    expect(await code(pay(incomingId, { amountCents: 0, skontoCents: 1 }))).toBe("OVERPAYMENT");
    expect(await docBalance(entryId, payables)).toBe(0);
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(2);
  });

  it("Skonto 2 %: Aufwand und Vorsteuer anteilig gemindert, Summe Vorsteuer = Steuer − Korrektur", async () => {
    const { incomingId, entryId } = await booked();
    const skonto = 345; // 2 % von 17.250
    const r = await pay(incomingId, { amountCents: GROSS - skonto, skontoCents: skonto });
    expect(r.openCents).toBe(0);
    const vst19 = await systemAccount(orgId, "INPUT_VAT_19");
    const vst7 = await systemAccount(orgId, "INPUT_VAT_7");
    const office = await categoryAccount(orgId, "BUEROBEDARF");
    const books = await categoryAccount(orgId, "FACHLITERATUR");
    // Anteile 238 (19 %) und 107 (7 %): Steuer 38 und 7, Aufwand 200 und 100
    expect(await docBalance(entryId, payables)).toBe(0);
    expect(await docBalance(entryId, bank)).toBe(-(GROSS - skonto));
    expect(await docBalance(entryId, office)).toBe(10000 - 200);
    expect(await docBalance(entryId, books)).toBe(5000 - 100);
    expect(await docBalance(entryId, vst19)).toBe(1900 - 38);
    expect(await docBalance(entryId, vst7)).toBe(350 - 7);
    expect((await docBalance(entryId, vst19)) + (await docBalance(entryId, vst7))).toBe(1900 + 350 - 45);
    const e = await entryOf(r.entryId);
    expect(e.lines.every((l) => l.settlesEntryId === entryId)).toBe(true);
    expect(e.lines.filter((l) => l.accountNumber === vst19 || l.accountNumber === vst7).map((l) => [l.side, l.vatKz])).toEqual([
      ["C", "66"],
      ["C", "66"],
    ]);
    const row = await paymentRow(r.paymentId);
    expect([row.amountCents, row.skontoCents]).toEqual([GROSS - skonto, skonto]);

    // Gegenbuchung stellt Aufwand und Vorsteuer wieder her
    await reversePay(r.paymentId);
    expect(await docBalance(entryId, office)).toBe(10000);
    expect(await docBalance(entryId, vst19)).toBe(1900);
    expect(await docBalance(entryId, vst7)).toBe(350);
    expect(await docBalance(entryId, payables)).toBe(-GROSS);
    expect((await getIncomingAccounting(orgId, incomingId)).openCents).toBe(GROSS);
  });

  it("drei Skontozahlungen über den Dienst: kumulativ exakt wie eine einmalige Verteilung", async () => {
    const { incomingId, entryId } = await booked();
    for (let i = 0; i < 3; i++) await pay(incomingId, { amountCents: 5635, skontoCents: 115, paidAt: `${YEAR}-03-2${i}` });
    const office = await categoryAccount(orgId, "BUEROBEDARF");
    const books = await categoryAccount(orgId, "FACHLITERATUR");
    // 345 gesamt -> Aufwand 200/100, Vorsteuer 38/7 (einzeln gerundet wären es 39/6)
    expect(await docBalance(entryId, office)).toBe(10000 - 200);
    expect(await docBalance(entryId, books)).toBe(5000 - 100);
    expect(await docBalance(entryId, await systemAccount(orgId, "INPUT_VAT_19"))).toBe(1900 - 38);
    expect(await docBalance(entryId, await systemAccount(orgId, "INPUT_VAT_7"))).toBe(350 - 7);
    expect(await docBalance(entryId, payables)).toBe(0);
    expect((await getIncomingAccounting(orgId, incomingId)).openCents).toBe(0);
  });

  it("Skonto erst ab dem Buchungsdatum des Belegs; Vorkasse ohne Skonto erlaubt", async () => {
    const { incomingId } = await booked({ bookingDate: `${YEAR}-03-12` });
    expect(await code(pay(incomingId, { amountCents: 1000, skontoCents: 20, paidAt: `${YEAR}-03-11` }))).toBe("SKONTO_BEFORE_BOOKING");
    expect(await code(pay(incomingId, { amountCents: 1000, paidAt: `${YEAR}-03-01` }))).toBe("OK");
    expect(await code(pay(incomingId, { amountCents: 1000, skontoCents: 20, paidAt: `${YEAR}-03-12` }))).toBe("OK");
  });

  it("Idempotenz-Id: Doppelaufruf liefert das bisherige Ergebnis, andere Daten -> IDEMPOTENCY_CONFLICT", async () => {
    const { incomingId, entryId } = await booked();
    const key = randomUUID();
    const first = await pay(incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key });
    expect(first.paymentId).toBe(paymentIdFor(orgId, key));
    expect(first.paymentId).not.toBe(key);
    expect(first.replayed).toBe(false);
    const logs = await dbInternal.changeLog.count({ where: { orgId } });
    const entries = await dbInternal.journalEntry.count({ where: { orgId } });
    const again = await pay(incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key.toUpperCase() });
    expect(again).toEqual({ ...first, replayed: true });
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(1);
    expect(await dbInternal.changeLog.count({ where: { orgId } })).toBe(logs);
    expect(await dbInternal.journalEntry.count({ where: { orgId } })).toBe(entries);
    expect(await docBalance(entryId, payables)).toBe(-(GROSS - 5000));

    for (const diff of [{ amountCents: 5001 }, { skontoCents: 10 }, { paidAt: `${YEAR}-03-21` }, { moneyAccountNumber: await systemAccount(orgId, "CASH") }, { note: "anders" }]) {
      expect(await code(pay(incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key, ...diff }))).toBe("IDEMPOTENCY_CONFLICT");
    }
    const otherDoc = await booked();
    expect(await code(pay(otherDoc.incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key }))).toBe("IDEMPOTENCY_CONFLICT");
    const foreign = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Idempotenz fremd" });
    const foreignDoc = await bookedIncomingFixture({ orgId: foreign.orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    // Gleicher Schlüssel in einer anderen Firma: völlig unabhängige Zahlung, kein Konflikt
    const foreignPay = await pay(foreignDoc.incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key, moneyAccountNumber: await systemAccount(foreign.orgId, "BANK") }, foreign.orgId);
    expect(foreignPay.replayed).toBe(false);
    expect(foreignPay.paymentId).toBe(paymentIdFor(foreign.orgId, key));
    expect(foreignPay.paymentId).not.toBe(first.paymentId);
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: { in: [incomingId, foreignDoc.incomingId] } } })).toBe(2);

    // Wiederholung nach Storno bleibt eine Wiederholung (kein zweites Geld)
    await reversePay(first.paymentId);
    expect((await pay(incomingId, { amountCents: 5000, note: "Dialog", idempotencyKey: key })).replayed).toBe(true);
    expect(await code(pay(incomingId, { amountCents: 5000, idempotencyKey: "kein-uuid" }))).toBe("VALIDATION");
    expect((await getIncomingAccounting(orgId, incomingId)).openCents).toBe(GROSS);
  });

  it("sofort bezahlter oder ungebuchter Beleg -> INCOMING_NOT_BOOKED, keine Buchung", async () => {
    const paid = await booked({ mode: "PAID" });
    expect(await code(pay(paid.incomingId, { amountCents: 100 }))).toBe("INCOMING_NOT_BOOKED");
    const unbooked = await mkIncoming(orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS });
    expect(await code(pay(unbooked, { amountCents: 100 }))).toBe("INCOMING_NOT_BOOKED");
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: { in: [paid.incomingId, unbooked] } } })).toBe(0);
  });

  it("Gutschrift: Erstattung vom Lieferanten (Geld rein), Skonto nicht zulässig", async () => {
    const { incomingId, entryId } = await booked({ docType: "CREDIT_NOTE" });
    expect(await docBalance(entryId, payables)).toBe(GROSS);
    expect(await code(pay(incomingId, { amountCents: 1000, skontoCents: 10 }))).toBe("SKONTO_NOT_ALLOWED");
    expect(await code(pay(incomingId, { amountCents: GROSS + 1 }))).toBe("OVERPAYMENT");
    const r = await pay(incomingId, { amountCents: GROSS });
    expect(r.openCents).toBe(0);
    const e = await entryOf(r.entryId);
    expect(e.lines.map((l) => [l.accountNumber, l.side, l.amountCents])).toEqual([
      [payables, "C", GROSS],
      [bank, "D", GROSS],
    ]);
    expect(await docBalance(entryId, payables)).toBe(0);
    const view = await getIncomingAccounting(orgId, incomingId);
    expect([view.openCents, view.openDirection]).toEqual([0, "RECEIVABLE"]);
  });

  it("Eingaben: Geldkonto, Datum, Validierung, fremde Firma", async () => {
    const { incomingId } = await booked();
    expect(await code(pay(incomingId, { amountCents: 100, moneyAccountNumber: await categoryAccount(orgId, "BUEROBEDARF") }))).toBe("VALIDATION");
    expect(await code(pay(incomingId, { amountCents: 100, moneyAccountNumber: 99999 }))).toBe("ACCOUNT_UNKNOWN");
    expect(await code(pay(incomingId, { amountCents: 100, paidAt: `${YEAR}-06-03` }))).toBe("PAYMENT_DATE_INVALID");
    expect(await code(pay(incomingId, { amountCents: 100, paidAt: `${YEAR}-06-02` }))).toBe("OK"); // morgen
    expect(await code(pay(incomingId, { amountCents: 0, skontoCents: 0 }))).toBe("VALIDATION");
    expect(await code(pay(incomingId, { amountCents: 1.5 }))).toBe("VALIDATION");
    expect(await code(pay(incomingId, { amountCents: 100, paidAt: "20.03.2445" }))).toBe("VALIDATION");
    expect(await code(recordIncomingPayment(orgId, incomingId, { amountCents: 100, paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank }, " ", { now }))).toBe("VALIDATION");
    const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Zahlungen fremd" });
    expect(await code(recordIncomingPayment(other.orgId, incomingId, { amountCents: 100, paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank }, "tester", { now }))).toBe("NOT_FOUND");
    expect(await code(recordIncomingPayment(orgId, "x".repeat(65), { amountCents: 100, paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank }, "tester", { now }))).toBe("NOT_FOUND");
  });

  it("Buchhaltung aus -> NOT_ENABLED", async () => {
    const off = await setupAccountingOrg({ year: YEAR, enabled: false, name: "Eingang Zahlungen aus" });
    const id = await mkIncoming(off.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS });
    expect(await code(recordIncomingPayment(off.orgId, id, { amountCents: 100, paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank }, "tester", { now }))).toBe("NOT_ENABLED");
  });
});

describe("Zahlung gegenbuchen", () => {
  it("Storno: offen wie vorher, Generalumkehr, neue Zeile mit gleichen Beträgen, erneute Zahlung möglich", async () => {
    const { incomingId, entryId } = await booked();
    const p = await pay(incomingId, { amountCents: 5000 });
    const r = await reversePay(p.paymentId);
    expect(r.shifted).toBe(false);
    expect(r.reversedPaymentId).toBe(p.paymentId);
    expect(r.incomingInvoiceId).toBe(incomingId);
    const rev = await entryOf(r.reversalEntryId);
    expect(rev.reversesEntryId).toBe(p.entryId);
    expect(rev.origin).toBe("INCOMING_PAYMENT");
    expect(rev.originId).toBe(p.paymentId);
    expect(rev.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.settlesEntryId])).toEqual([
      [payables, "C", 5000, entryId],
      [bank, "D", 5000, entryId],
    ]);
    const row = await paymentRow(r.paymentId);
    expect(row).toMatchObject({ incomingInvoiceId: incomingId, amountCents: 5000, skontoCents: 0, reversesPaymentId: p.paymentId, journalEntryId: r.reversalEntryId, moneyAccountNumber: bank });
    expect(row.paidAt.getTime()).toBe(berlinMidnight(YEAR, 3, 20).getTime());
    const view = await getIncomingAccounting(orgId, incomingId);
    expect(view.openCents).toBe(GROSS);
    expect(view.payments.map((x) => [x.id, x.active])).toEqual([
      [p.paymentId, false],
      [r.paymentId, false],
    ]);
    const log = await lastLog(incomingId, "PAYMENT_REVERSED");
    expect(JSON.parse(log?.diffJson ?? "{}")).toEqual({
      paymentId: p.paymentId,
      reversalPaymentId: r.paymentId,
      entryId: p.entryId,
      reversalEntryId: r.reversalEntryId,
      seq: r.seq,
      fiscalYear: YEAR,
      amountCents: 5000,
      skontoCents: 0,
      bookingDate: `${YEAR}-03-20`,
      shifted: false,
      reason: REASON,
    });

    const again = await pay(incomingId, { amountCents: GROSS });
    expect(again.openCents).toBe(0);
    expect(await docBalance(entryId, payables)).toBe(0);
  });

  it("Storno eines Stornos und zweites Storno abgelehnt; fremde Firma und unbekannt -> NOT_FOUND", async () => {
    const { incomingId } = await booked();
    const p = await pay(incomingId, { amountCents: 5000 });
    const r = await reversePay(p.paymentId);
    expect(await code(reversePay(r.paymentId))).toBe("REVERSAL_OF_REVERSAL");
    expect(await code(reversePay(p.paymentId))).toBe("ALREADY_REVERSED");
    const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Storno fremd" });
    const q = await pay(incomingId, { amountCents: 100 });
    expect(await code(reversePay(q.paymentId, other.orgId))).toBe("NOT_FOUND");
    expect(await code(reversePay("unbekannt"))).toBe("NOT_FOUND");
    expect(await code(reverseIncomingPayment(orgId, q.paymentId, { reason: "kurz" }, "tester", { now }))).toBe("VALIDATION");
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: incomingId } })).toBe(3);
  });

  it("Belegstorno erst nach Zahlungsstorno möglich", async () => {
    const { incomingId } = await booked();
    const p = await pay(incomingId, { amountCents: 2000, skontoCents: 0 });
    const reverseDoc = () => reverseIncomingBooking(orgId, incomingId, { reason: "Falsch kontiert, neu buchen" }, "tester", { now });
    expect(await code(reverseDoc())).toBe("PAYMENTS_EXIST");
    await reversePay(p.paymentId);
    expect(await code(reverseDoc())).toBe("OK");
    // nach Belegstorno keine Zahlung mehr
    expect(await code(pay(incomingId, { amountCents: 100 }))).toBe("INCOMING_NOT_BOOKED");
  });
});

describe("Perioden", () => {
  it("Zahlung in geschlossenem Monat -> PERIOD_CLOSED ohne Zeile und Buchung; im offenen Folgemonat erlaubt", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Zahlung Periode" });
    const oBank = await systemAccount(o.orgId, "BANK");
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    await dbInternal.accountingPeriod.create({ data: { orgId: o.orgId, year: YEAR, month: 3, status: "CLOSED" }, select: { id: true } });
    const before = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await code(pay(incomingId, { amountCents: 1000, moneyAccountNumber: oBank }, o.orgId))).toBe("PERIOD_CLOSED");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(before);
    expect(await dbInternal.incomingPayment.count({ where: { orgId: o.orgId } })).toBe(0);
    expect(await code(pay(incomingId, { amountCents: 1000, moneyAccountNumber: oBank, paidAt: `${YEAR}-04-02` }, o.orgId))).toBe("OK");
  });

  it("Storno aus geschlossenem Monat: Datum auf den 1. des nächsten offenen Monats verschoben", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Zahlung Storno Periode" });
    const oBank = await systemAccount(o.orgId, "BANK");
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    const p = await pay(incomingId, { amountCents: 1000, moneyAccountNumber: oBank }, o.orgId);
    await dbInternal.accountingPeriod.create({ data: { orgId: o.orgId, year: YEAR, month: 3, status: "CLOSED" }, select: { id: true } });
    const r = await reversePay(p.paymentId, o.orgId);
    expect(r.shifted).toBe(true);
    expect(r.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 4, 1).getTime());
    expect((await paymentRow(r.paymentId)).paidAt.getTime()).toBe(berlinMidnight(YEAR, 4, 1).getTime());
    const log = await dbInternal.changeLog.findFirst({ where: { orgId: o.orgId, entityId: incomingId, action: "PAYMENT_REVERSED" }, select: { diffJson: true } });
    expect(JSON.parse(log?.diffJson ?? "{}")).toMatchObject({ shifted: true, bookingDate: `${YEAR}-04-01` });
  });
});

describe("Skonto-Hinweis, Rollback, Kette", () => {
  it("Skonto-Vorschlag aus der Zahlungsbedingung der E-Rechnung, Frist am Zahltag", async () => {
    const base = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8");
    const xml = base
      .replace("<cbc:Note>Zahlbar innerhalb von 14 Tagen ohne Abzug.</cbc:Note>", "<cbc:Note>#SKONTO#TAGE=14#PROZENT=2.00#\nZahlbar innerhalb von 30 Tagen.</cbc:Note>")
      .replace("<cbc:IssueDate>2026-06-09</cbc:IssueDate>", `<cbc:IssueDate>${YEAR}-03-09</cbc:IssueDate>`);
    expect(xml).toContain("#SKONTO#TAGE=14");
    const { id } = await receiveIncomingInvoice(orgId, Buffer.from(xml, "utf8"), { fileName: "skonto.xml", channel: "UPLOAD", actor: "tester", now });
    const unbooked = await getIncomingAccounting(orgId, id, { payDay: `${YEAR}-03-20` });
    expect(unbooked.skontoSuggestion).toBeNull();
    await saveIncomingAllocation(orgId, id, { lines: [{ categoryKey: "SONSTIGER_AUFWAND", netCents: 43400, taxCode: "VST19" }] }, "tester", { now });
    await bookIncomingInvoice(orgId, id, { mode: "OPEN" }, "tester", { now });

    const view = await getIncomingAccounting(orgId, id, { payDay: `${YEAR}-03-20` });
    expect(view.openCents).toBe(51646);
    expect(view.skontoSuggestion).toEqual({ until: `${YEAR}-03-23`, percentBp: 200, discountCents: 1033, payCents: 50613 });
    expect((await getIncomingAccounting(orgId, id, { payDay: `${YEAR}-03-23` })).skontoSuggestion).not.toBeNull();
    expect((await getIncomingAccounting(orgId, id, { payDay: `${YEAR}-03-24` })).skontoSuggestion).toBeNull();
    // Ohne Zahltag: Berliner Tag von `now`
    expect((await getIncomingAccounting(orgId, id, { now })).skontoSuggestion).toBeNull();
    expect((await getIncomingAccounting(orgId, id, { now: new Date(Date.UTC(YEAR, 2, 23, 23, 30)) })).skontoSuggestion).toBeNull(); // 24.03. Berlin
    expect((await getIncomingAccounting(orgId, id, { now: new Date(Date.UTC(YEAR, 2, 23, 23, 30)), payDay: "kein Datum" })).skontoSuggestion).toBeNull();
    expect((await getIncomingAccounting(orgId, id, { now: new Date(Date.UTC(YEAR, 2, 23, 23, 30)), payDay: `${YEAR}-02-30` })).skontoSuggestion).toBeNull();
    expect((await getIncomingAccounting(orgId, id, { now: new Date(Date.UTC(YEAR, 2, 23, 22, 30)) })).skontoSuggestion).not.toBeNull(); // 23.03. Berlin

    // nur Hinweis: Zahlung mit Skonto nach Vorschlag gleicht den Beleg aus
    const r = await pay(id, { amountCents: 50613, skontoCents: 1033 });
    expect(r.openCents).toBe(0);
    expect((await getIncomingAccounting(orgId, id, { payDay: `${YEAR}-03-20` })).skontoSuggestion).toBeNull();
  });

  it("skontoSuggestionFor: beste laufende Stufe, Basis offen, fester Basisbetrag nur ohne Teilzahlung", () => {
    const terms = [
      { days: 7, percentBp: 300, basisCents: null },
      { days: 14, percentBp: 200, basisCents: null },
      { days: 10, percentBp: 250, basisCents: 10000 },
    ];
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 20000, false, `${YEAR}-03-08`)).toEqual({ until: `${YEAR}-03-08`, percentBp: 300, discountCents: 600, payCents: 19400 });
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 20000, false, `${YEAR}-03-09`)).toEqual({ until: `${YEAR}-03-15`, percentBp: 200, discountCents: 400, payCents: 19600 });
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 5000, false, `${YEAR}-03-09`)).toEqual({ until: `${YEAR}-03-11`, percentBp: 250, discountCents: 250, payCents: 4750 });
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 5000, true, `${YEAR}-03-09`)).toEqual({ until: `${YEAR}-03-15`, percentBp: 200, discountCents: 100, payCents: 4900 });
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 20000, false, `${YEAR}-03-16`)).toBeNull();
    expect(skontoSuggestionFor(terms, null, 20000, false, `${YEAR}-03-02`)).toBeNull();
    expect(skontoSuggestionFor(terms, `${YEAR}-03-01`, 0, false, `${YEAR}-03-02`)).toBeNull();
    expect(skontoSuggestionFor([{ days: 7, percentBp: 300, basisCents: null }], `${YEAR}-03-01`, 10, false, `${YEAR}-03-02`)).toBeNull(); // gerundet 0
  });

  it("Rollback: Fehler nach der Journalbuchung hinterlässt weder Buchung noch Zahlung", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Zahlung Rollback" });
    const oBank = await systemAccount(o.orgId, "BANK");
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    const entries = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    failOn.action = "PAYMENT";
    try {
      expect(await code(pay(incomingId, { amountCents: 1000, moneyAccountNumber: oBank }, o.orgId))).toBe("OTHER:Testfehler nach der Journalbuchung");
    } finally {
      failOn.action = null;
    }
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(entries);
    expect(await dbInternal.incomingPayment.count({ where: { orgId: o.orgId } })).toBe(0);
    const p = await pay(incomingId, { amountCents: 1000, moneyAccountNumber: oBank }, o.orgId);
    expect(p.seq).toBe(entries + 1);

    failOn.action = "PAYMENT_REVERSED";
    try {
      expect(await code(reversePay(p.paymentId, o.orgId))).toBe("OTHER:Testfehler nach der Journalbuchung");
    } finally {
      failOn.action = null;
    }
    expect(await dbInternal.incomingPayment.count({ where: { orgId: o.orgId } })).toBe(1);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(entries + 1);
  });

  it("ChangeLog-Kette gültig", async () => {
    const logs = await dbInternal.changeLog.findMany({ where: { orgId }, orderBy: { id: "asc" }, select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true } });
    const chain = logs.map((l) => ({
      prevHash: l.prevHash,
      hash: l.hash,
      payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown },
    }));
    expect(logs.some((l) => l.action === "PAYMENT_REVERSED")).toBe(true);
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  });
});

describe("Fälligkeit nach der Zahlung", () => {
  it("bezahlte Belege sind nicht mehr fällig, teilweise bezahlte und stornierte Zahlungen schon", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang faellig" });
    const oBank = await systemAccount(o.orgId, "BANK");
    const make = async (mode: "OPEN" | "PAID" = "OPEN") => (await booked({ orgId: o.orgId, mode })).incomingId;
    const [open, full, part, undone, cash] = [await make(), await make(), await make(), await make(), await make("PAID")];
    await dbInternal.incomingInvoice.updateMany({ where: { orgId: o.orgId }, data: { dueAt: new Date(Date.UTC(YEAR, 2, 24)) } });
    await pay(full, { amountCents: GROSS - 300, skontoCents: 300, moneyAccountNumber: oBank }, o.orgId);
    await pay(part, { amountCents: 1000, moneyAccountNumber: oBank }, o.orgId);
    await reversePay((await pay(undone, { amountCents: GROSS, moneyAccountNumber: oBank }, o.orgId)).paymentId, o.orgId);

    const rows = (await listIncomingInvoices(o.orgId, { due: "OVERDUE" }, now)).rows.map((r) => r.id).sort();
    expect(rows).toEqual([open, part, undone].sort());
    expect((await countIncomingByStatus(o.orgId, now)).DUE_SOON).toBe(3);
    const by: Record<string, number> = {};
    await processIncomingDue(o.orgId, now, new Set(["INCOMING_DUE" as const]), by);
    expect(by.INCOMING_DUE).toBe(3);
    const noted = (await dbInternal.notification.findMany({ where: { orgId: o.orgId, type: "INCOMING_DUE" }, select: { entityId: true } })).map((n) => n.entityId);
    expect(noted).not.toContain(full);
    expect(noted).not.toContain(cash);
  });
});
