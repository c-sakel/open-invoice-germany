/**
 * Eingangsbelege: Kontierung speichern, Vorschlag lesen, Beleg buchen (offen/sofort bezahlt), Buchung stornieren,
 * Sperren in Bearbeitung/Status, Rollback und ChangeLog-Kette. Testjahr 2444.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { verifyChain } from "@/domain/changelog";
import { AccountingError } from "@/domain/accounting/errors";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { changeIncomingStatus } from "@/domain/incoming/status";
import { IncomingWorkflowError } from "@/domain/incoming/errors";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { createContactFromIncoming } from "@/domain/incoming/supplier";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { setupAccountingOrg, type AccountingTestOrg } from "../helpers/accounting";
import { bookedIncomingFixture, grossOf, mkIncoming, mkSupplier, systemAccount } from "../helpers/accounting-incoming";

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

const YEAR = 2444;
const ISSUE = new Date(Date.UTC(YEAR, 2, 10, 10));
const LINES: AllocationLineInput[] = [
  { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" },
  { categoryKey: "FACHLITERATUR", netCents: 5000, taxCode: "VST7" },
];
const GROSS = 11900 + 5350;

let org: AccountingTestOrg;
let orgId: string;
let now: Date;

beforeAll(async () => {
  org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang buchen" });
  orgId = org.orgId;
  now = org.now;
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof IncomingWorkflowError) return `WF:${e.code}`;
    return `OTHER:${e instanceof Error ? e.message : String(e)}`;
  }
  return "OK";
}

async function invoice(opts: Partial<Parameters<typeof mkIncoming>[1]> = {}, o = orgId): Promise<string> {
  return mkIncoming(o, { issueDate: ISSUE, grossCents: GROSS, ...opts });
}

const save = (id: string, lines: AllocationLineInput[] = LINES, o = orgId) => saveIncomingAllocation(o, id, { lines }, "tester", { now });
const book = (id: string, raw: unknown = { mode: "OPEN" }, o = orgId) => bookIncomingInvoice(o, id, raw, "tester", { now });
const reverse = (id: string, o = orgId) => reverseIncomingBooking(o, id, { reason: "Falsch kontiert, neu buchen" }, "tester", { now });

async function entryOf(entryId: string) {
  return dbInternal.journalEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: {
      id: true,
      origin: true,
      originId: true,
      originKey: true,
      bookingDate: true,
      documentDate: true,
      reversesEntryId: true,
      lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true, customerId: true, taxCode: true, vatKz: true, text: true, categoryKey: true } },
    },
  });
}

async function bookingFields(id: string) {
  return dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { bookedEntryId: true, bookedAt: true, bookedBy: true, bookingMode: true } });
}

function balanced(lines: { side: string; amountCents: number }[]): boolean {
  const d = lines.filter((l) => l.side === "D").reduce((s, l) => s + l.amountCents, 0);
  const c = lines.filter((l) => l.side === "C").reduce((s, l) => s + l.amountCents, 0);
  return d === c && d > 0;
}

describe("Kontierung speichern und Beleg buchen", () => {
  it("offen: Journal ausgeglichen, Kreditor = Brutto mit Lieferant, Beleg gebucht, ChangeLog ohne Texte", async () => {
    const supplier = await mkSupplier(orgId);
    const id = await invoice({ supplierContactId: supplier, number: "ER-4711", supplierName: "Papier Muster GmbH" });
    const saved = await save(id);
    expect(saved.lines).toHaveLength(2);
    const stored = await dbInternal.incomingAllocation.findMany({ where: { incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: { lineNo: true, taxCents: true, source: true, updatedBy: true, text: true } });
    expect(stored).toEqual([
      { lineNo: 1, taxCents: 1900, source: "MANUAL", updatedBy: "tester", text: "Papier" },
      { lineNo: 2, taxCents: 350, source: "MANUAL", updatedBy: "tester", text: null },
    ]);

    const r = await book(id);
    const e = await entryOf(r.entryId);
    const payables = await systemAccount(orgId, "PAYABLES");
    expect(e.origin).toBe("INCOMING");
    expect(e.originId).toBe(id);
    expect(e.originKey).toBe(`INCOMING:${id}#0`);
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 3, 10).getTime());
    expect(balanced(e.lines)).toBe(true);
    const counter = e.lines.filter((l) => l.accountNumber === payables);
    expect(counter).toEqual([expect.objectContaining({ side: "C", amountCents: GROSS, customerId: supplier })]);
    expect(e.lines.find((l) => l.categoryKey === "BUEROBEDARF")?.text).toBe("Papier");

    const f = await bookingFields(id);
    expect(f).toEqual({ bookedEntryId: r.entryId, bookedAt: now, bookedBy: "tester", bookingMode: "OPEN" });

    const logs = await dbInternal.changeLog.findMany({ where: { orgId, entity: "INCOMING_INVOICE", entityId: id }, orderBy: { id: "asc" }, select: { action: true, diffJson: true } });
    expect(logs.map((l) => l.action)).toEqual(["ALLOCATION", "BOOK"]);
    const allocDiff = JSON.parse(logs[0]?.diffJson ?? "{}") as Record<string, unknown>;
    expect(allocDiff.lines).toBe(2);
    expect(allocDiff.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(logs[0]?.diffJson).not.toContain("Papier");
    expect(JSON.parse(logs[1]?.diffJson ?? "{}")).toMatchObject({ entryId: r.entryId, mode: "OPEN", totalCents: GROSS, bookingDate: `${YEAR}-03-10` });

    const view = await getIncomingAccounting(orgId, id);
    expect(view.booking).toMatchObject({ entryId: r.entryId, mode: "OPEN", seq: r.seq, fiscalYear: YEAR, bookedBy: "tester" });
    expect(view.openCents).toBe(GROSS);
    expect(view.openDirection).toBe("PAYABLE");
    expect(view.blockers).toEqual(["INCOMING_BOOKED"]);
    expect(view.reverseBlockers).toEqual([]);
    expect(view.suggestion).toEqual([]);
  });

  it("gleiche Kontierung ergibt dieselbe Prüfsumme; Speichern ersetzt alle Zeilen", async () => {
    const id = await invoice();
    const a = await save(id);
    const b = await save(id, [{ categoryKey: "BUEROBEDARF", netCents: 14496, taxCode: "VST19" }]);
    const c = await save(id, [{ categoryKey: "BUEROBEDARF", netCents: 14496, taxCode: "VST19", text: "anderer Text" }]);
    expect(a.sha256).not.toBe(b.sha256);
    expect(c.sha256).toBe(b.sha256); // Texte zählen nicht
    expect(await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: id } })).toBe(1);
  });

  it("sofort bezahlt: Gegenzeile Geldkonto, kein Kreditor; ohne/mit falschem Geldkonto abgelehnt", async () => {
    const bank = await systemAccount(orgId, "BANK");
    const payables = await systemAccount(orgId, "PAYABLES");
    const id = await invoice();
    await save(id);
    expect(await code(book(id, { mode: "PAID" }))).toBe("VALIDATION");
    expect(await code(book(id, { mode: "PAID", moneyAccountNumber: 4930 }))).toBe("VALIDATION"); // Aufwandskonto
    expect(await code(book(id, { mode: "PAID", moneyAccountNumber: 99_999_998 }))).toBe("ACCOUNT_UNKNOWN");
    const r = await book(id, { mode: "PAID", moneyAccountNumber: bank, bookingDate: `${YEAR}-03-12` });
    const e = await entryOf(r.entryId);
    expect(balanced(e.lines)).toBe(true);
    expect(e.lines.some((l) => l.accountNumber === payables)).toBe(false);
    expect(e.lines.at(-1)).toMatchObject({ accountNumber: bank, side: "C", amountCents: GROSS });
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 3, 12).getTime());
    expect(e.documentDate.getTime()).toBe(berlinMidnight(YEAR, 3, 10).getTime());
    expect((await bookingFields(id)).bookingMode).toBe("PAID");
    expect((await getIncomingAccounting(orgId, id)).openCents).toBe(0);
  });

  it("Buchungsdatum frühestens Belegdatum, spätestens morgen -> sonst BOOKING_DATE_INVALID", async () => {
    const id = await invoice();
    await save(id);
    expect(await code(book(id, { mode: "OPEN", bookingDate: `${YEAR}-03-09` }))).toBe("BOOKING_DATE_INVALID");
    expect(await code(book(id, { mode: "OPEN", bookingDate: `${YEAR}-06-03` }))).toBe("BOOKING_DATE_INVALID"); // jetzt = 01.06.
    expect((await bookingFields(id)).bookedEntryId).toBeNull();
    const r = await book(id, { mode: "OPEN", bookingDate: `${YEAR}-06-02` }); // morgen: erlaubt
    expect(r.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 6, 2).getTime());
    const future = await invoice({ issueDate: new Date(Date.UTC(YEAR, 6, 1, 10)) });
    await save(future);
    expect(await code(book(future))).toBe("BOOKING_DATE_INVALID"); // Belegdatum (= Buchungsdatum) nach morgen
  });

  it("Gutschrift des Lieferanten: Kreditor im Soll, Seiten getauscht, offen als Forderung", async () => {
    const payables = await systemAccount(orgId, "PAYABLES");
    const lines: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }];
    const { incomingId, entryId } = await bookedIncomingFixture({ orgId, year: YEAR, lines, mode: "OPEN", docType: "CREDIT_NOTE", now });
    const e = await entryOf(entryId);
    expect(balanced(e.lines)).toBe(true);
    expect(e.lines.find((l) => l.accountNumber === payables)).toMatchObject({ side: "D", amountCents: 11900 });
    expect(e.lines.filter((l) => l.side === "C").map((l) => l.amountCents)).toEqual([10000, 1900]);
    const view = await getIncomingAccounting(orgId, incomingId);
    expect(view.openCents).toBe(11900);
    expect(view.openDirection).toBe("RECEIVABLE");
  });

  it("Eigenbeleg bar bezahlt: Gegenzeile Kasse", async () => {
    const cash = await systemAccount(orgId, "CASH");
    const lines: AllocationLineInput[] = [{ categoryKey: "PORTO", netCents: 85, taxCode: "NO_VST" }];
    const { incomingId, entryId } = await bookedIncomingFixture({ orgId, year: YEAR, lines, mode: "PAID", docType: "OWN_RECEIPT", moneyAccountNumber: cash, now });
    const e = await entryOf(entryId);
    expect(e.lines).toEqual([
      expect.objectContaining({ accountNumber: 4910, side: "D", amountCents: 85, taxCode: "NO_VST", categoryKey: "PORTO" }),
      expect.objectContaining({ accountNumber: cash, side: "C", amountCents: 85 }),
    ]);
    const view = await getIncomingAccounting(orgId, incomingId);
    expect(view.booking?.mode).toBe("PAID");
    expect(view.openCents).toBe(0);
  });

  it("Kopfdaten von Hand: Datum und Brutto aus der Erfassung", async () => {
    const manual = { supplierName: "Kiosk Muster", issueDate: `${YEAR}-04-02`, grossCents: 1190, currency: "EUR", ibanConfirmed: false };
    const id = await invoice({ kind: "OTHER", docType: "RECEIPT", number: null, grossCents: null, issueDate: null, supplierName: null, manualJson: JSON.stringify(manual) });
    await save(id, [{ categoryKey: "BUEROBEDARF", netCents: 1000, taxCode: "VST19" }]);
    const r = await book(id);
    const e = await entryOf(r.entryId);
    expect(e.documentDate.getTime()).toBe(berlinMidnight(YEAR, 4, 2).getTime());
    expect(e.lines.at(-1)).toMatchObject({ side: "C", amountCents: 1190 });
  });

  it("zweites Buchen -> INCOMING_BOOKED; Kontierung nach Buchung -> INCOMING_BOOKED", async () => {
    const { incomingId } = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    expect(await code(book(incomingId))).toBe("INCOMING_BOOKED");
    expect(await code(save(incomingId, [{ categoryKey: "BUEROBEDARF", netCents: 14496, taxCode: "VST19" }]))).toBe("INCOMING_BOOKED");
    expect(await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: incomingId } })).toBe(2);
  });

  it("Kopf ändern und Ablehnen nach Buchung -> INCOMING_BOOKED; interne Notiz bleibt änderbar", async () => {
    const { incomingId } = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    expect(await code(updateIncomingInvoice(orgId, incomingId, { docType: "RECEIPT" }, "tester", now))).toBe("WF:INCOMING_BOOKED");
    const other = await mkSupplier(orgId, "Anderer Lieferant");
    expect(await code(updateIncomingInvoice(orgId, incomingId, { supplierContactId: other }, "tester", now))).toBe("WF:INCOMING_BOOKED");
    expect(await code(changeIncomingStatus(orgId, incomingId, { action: "REJECT", reason: "Doppelt erhalten" }, "tester", now))).toBe("WF:INCOMING_BOOKED");
    const noContact = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", supplierContactId: null, now });
    expect(await code(createContactFromIncoming(orgId, noContact.incomingId, { name: "Neu GmbH", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin", countryCode: "DE" }, "tester", now))).toBe("WF:INCOMING_BOOKED");
    expect(await code(updateIncomingInvoice(orgId, incomingId, { internalNote: "Rückfrage beim Lieferanten" }, "tester", now))).toBe("OK");
    expect(await code(changeIncomingStatus(orgId, incomingId, { action: "CHECK" }, "tester", now))).toBe("OK");
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { status: true, docType: true } });
    expect(row).toEqual({ status: "CHECKED", docType: "INVOICE" });
  });

  it("ungebucht: Kopf ändern und Ablehnen wie bisher", async () => {
    const id = await invoice();
    await save(id);
    expect(await code(updateIncomingInvoice(orgId, id, { docType: "RECEIPT" }, "tester", now))).toBe("OK");
    expect(await code(changeIncomingStatus(orgId, id, { action: "REJECT", reason: "Nicht unsere Rechnung" }, "tester", now))).toBe("OK");
  });

  it("Fremdwährung, OTHER, ohne Brutto/Datum, abgelehnt, Dublette, ohne Kontierung werden abgelehnt", async () => {
    const usd = await invoice({ currency: "USD" });
    await save(usd);
    expect(await code(book(usd))).toBe("CURRENCY_UNSUPPORTED");

    const other = await invoice({ docType: "OTHER" });
    expect(await code(save(other))).toBe("INCOMING_NOT_BOOKABLE");
    expect(await code(book(other))).toBe("INCOMING_NOT_BOOKABLE");

    const noGross = await invoice({ grossCents: null });
    await save(noGross);
    expect(await code(book(noGross))).toBe("HEADER_MISSING");
    const noDate = await invoice({ issueDate: null });
    await save(noDate);
    expect(await code(book(noDate))).toBe("HEADER_MISSING");

    const rejected = await invoice({ status: "REJECTED" });
    expect(await code(save(rejected))).toBe("INCOMING_NOT_BOOKABLE");
    const orig = await invoice();
    const dup = await invoice({ duplicateOfId: orig });
    expect(await code(save(dup))).toBe("INCOMING_NOT_BOOKABLE");

    const empty = await invoice();
    expect(await code(book(empty))).toBe("ALLOCATION_MISSING");
    const wrongSum = await invoice({ grossCents: GROSS + 1 });
    await save(wrongSum);
    expect(await code(book(wrongSum))).toBe("ALLOCATION_SUM_MISMATCH");
    expect((await getIncomingAccounting(orgId, wrongSum)).blockers).toEqual(["ALLOCATION_SUM_MISMATCH"]);

    expect(await code(save(empty, [{ categoryKey: "GIBT_ES_NICHT", netCents: 100, taxCode: "VST19" }]))).toBe("CATEGORY_UNUSABLE");
    expect(await code(save(empty, [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1950 }]))).toBe("TAX_MISMATCH");
    expect(await code(saveIncomingAllocation(orgId, empty, { lines: [] }, "tester", { now }))).toBe("VALIDATION");
    expect(await dbInternal.journalEntry.count({ where: { orgId, originId: { in: [usd, other, noGross, noDate, empty, wrongSum] } } })).toBe(0);
  });

  it("Buchhaltung aus -> NOT_ENABLED (Speichern, Buchen, Storno)", async () => {
    const off = await setupAccountingOrg({ year: YEAR, enabled: false, name: "Eingang aus" });
    const id = await invoice({}, off.orgId);
    expect(await code(save(id, LINES, off.orgId))).toBe("NOT_ENABLED");
    expect(await code(book(id, { mode: "OPEN" }, off.orgId))).toBe("NOT_ENABLED");
    expect(await code(reverse(id, off.orgId))).toBe("NOT_ENABLED");
    expect((await getIncomingAccounting(off.orgId, id)).blockers[0]).toBe("NOT_ENABLED");
  });

  it("Buchung in geschlossenem Monat -> PERIOD_CLOSED, nichts gebucht", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Periode" });
    await dbInternal.accountingPeriod.create({ data: { orgId: o.orgId, year: YEAR, month: 3, status: "CLOSED" }, select: { id: true } });
    const id = await invoice({}, o.orgId);
    await save(id, LINES, o.orgId);
    expect(await code(book(id, { mode: "OPEN" }, o.orgId))).toBe("PERIOD_CLOSED");
    expect((await bookingFields(id)).bookedEntryId).toBeNull();
    // Buchungsdatum im offenen April: erlaubt
    const r = await book(id, { mode: "OPEN", bookingDate: `${YEAR}-04-01` }, o.orgId);
    expect((await entryOf(r.entryId)).bookingDate.getTime()).toBe(berlinMidnight(YEAR, 4, 1).getTime());
  });
});

describe("Buchung stornieren", () => {
  it("Generalumkehr, Beleg wieder ungebucht und änderbar, Neubuchung #1", async () => {
    const { incomingId, entryId } = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    const r = await reverse(incomingId);
    expect(r.shifted).toBe(false);
    const rev = await entryOf(r.reversalEntryId);
    const orig = await entryOf(entryId);
    expect(rev.reversesEntryId).toBe(entryId);
    expect(rev.lines.map((l) => [l.accountNumber, l.side === "D" ? "C" : "D", l.amountCents])).toEqual(orig.lines.map((l) => [l.accountNumber, l.side, l.amountCents]));
    expect(await bookingFields(incomingId)).toEqual({ bookedEntryId: null, bookedAt: null, bookedBy: null, bookingMode: null });
    const log = await dbInternal.changeLog.findFirst({ where: { orgId, entityId: incomingId, action: "BOOKING_REVERSED" }, select: { diffJson: true } });
    expect(JSON.parse(log?.diffJson ?? "{}")).toMatchObject({ entryId, reversalEntryId: r.reversalEntryId, shifted: false });

    expect(await code(reverse(incomingId))).toBe("INCOMING_NOT_BOOKED");
    await save(incomingId, [{ categoryKey: "BUEROBEDARF", netCents: 14496, taxCode: "VST19" }]);
    const again = await book(incomingId);
    expect(again.originKey).toBe(`INCOMING:${incomingId}#1`);
    expect((await getIncomingAccounting(orgId, incomingId)).booking?.entryId).toBe(again.entryId);
  });

  it("Storno aus geschlossenem Monat: Datum verschoben, Hinweis shifted", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Storno Periode" });
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: o.now });
    await dbInternal.accountingPeriod.create({ data: { orgId: o.orgId, year: YEAR, month: 3, status: "CLOSED" }, select: { id: true } });
    const r = await reverse(incomingId, o.orgId);
    expect(r.shifted).toBe(true);
    expect(r.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 4, 1).getTime());
    const log = await dbInternal.changeLog.findFirst({ where: { orgId: o.orgId, entityId: incomingId, action: "BOOKING_REVERSED" }, select: { diffJson: true } });
    expect(JSON.parse(log?.diffJson ?? "{}")).toMatchObject({ shifted: true, bookingDate: `${YEAR}-04-01` });
  });

  it("aktive Zahlung -> PAYMENTS_EXIST; nach Storno der Zahlung möglich", async () => {
    const { incomingId, entryId, supplierContactId } = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", now });
    const payables = await systemAccount(orgId, "PAYABLES");
    const bank = await systemAccount(orgId, "BANK");
    const paymentId = randomUUID();
    const reversalId = randomUUID();
    const payDate = berlinMidnight(YEAR, 3, 20);
    const lines = (side: "D" | "C") => [
      { accountNumber: payables, side, amountCents: 1000, customerId: supplierContactId, settlesEntryId: entryId },
      { accountNumber: bank, side: side === "D" ? ("C" as const) : ("D" as const), amountCents: 1000, settlesEntryId: entryId },
    ];
    await dbInternal.$transaction(async (tx) => {
      const p = await writeJournalEntryWithinTx(tx, orgId, { origin: "INCOMING_PAYMENT", originId: paymentId, documentDate: payDate, bookingDate: payDate, text: "Zahlung", lines: lines("D") }, { actor: "test", now });
      await tx.incomingPayment.create({ data: { id: paymentId, orgId, incomingInvoiceId: incomingId, amountCents: 1000, paidAt: payDate, moneyAccountNumber: bank, journalEntryId: p.id, createdBy: "test" }, select: { id: true } });
    });
    expect(await code(reverse(incomingId))).toBe("PAYMENTS_EXIST");
    const view = await getIncomingAccounting(orgId, incomingId);
    expect(view.openCents).toBe(GROSS - 1000);
    expect(view.reverseBlockers).toEqual(["PAYMENTS_EXIST"]);
    expect(view.payments).toEqual([expect.objectContaining({ id: paymentId, amountCents: 1000, active: true })]);

    await dbInternal.$transaction(async (tx) => {
      const p = await writeJournalEntryWithinTx(tx, orgId, { origin: "INCOMING_PAYMENT", originId: reversalId, documentDate: payDate, bookingDate: payDate, text: "Storno Zahlung", lines: lines("C") }, { actor: "test", now });
      await tx.incomingPayment.create({ data: { id: reversalId, orgId, incomingInvoiceId: incomingId, amountCents: 1000, paidAt: payDate, moneyAccountNumber: bank, reversesPaymentId: paymentId, journalEntryId: p.id, createdBy: "test" }, select: { id: true } });
    });
    expect((await getIncomingAccounting(orgId, incomingId)).openCents).toBe(GROSS);
    expect(await code(reverse(incomingId))).toBe("OK");
  });
});

describe("Vorschlag, Rollback, Kette", () => {
  it("Vorschlag wird nur gelesen; Lieferantenhistorie vor Bruttozeile", async () => {
    const supplier = await mkSupplier(orgId, "Historie Muster KG");
    const id = await invoice({ supplierContactId: supplier, supplierName: "Historie Muster KG", grossCents: 11900 });
    const logsBefore = await dbInternal.changeLog.count({ where: { orgId } });
    const view = await getIncomingAccounting(orgId, id);
    expect(view.suggestion).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }]);
    expect(view.allocation.lines).toEqual([]);
    expect(view.blockers).toEqual(["ALLOCATION_MISSING"]);
    expect(await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: id } })).toBe(0);
    expect(await dbInternal.changeLog.count({ where: { orgId } })).toBe(logsBefore);

    await bookedIncomingFixture({ orgId, year: YEAR, lines: [{ categoryKey: "SOFTWARE", netCents: 2000, taxCode: "VST19" }], mode: "OPEN", supplierContactId: supplier, now });
    const next = await getIncomingAccounting(orgId, id);
    expect(next.suggestion).toEqual([{ categoryKey: "SOFTWARE", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }]);
    // Vorschlag ist buchbar, wenn übernommen
    await save(id, next.suggestion.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, ...(l.taxCents !== undefined ? { taxCents: l.taxCents } : {}) })));
    expect(await code(book(id))).toBe("OK");
  });

  it("Vorschlag aus E-Rechnung mit Steuerkategorie AE und EU-Lieferant -> § 13b EU", async () => {
    const base = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8");
    const xml = base
      .replace(/<cbc:TaxAmount currencyID="EUR">82\.46<\/cbc:TaxAmount>/g, '<cbc:TaxAmount currencyID="EUR">0.00</cbc:TaxAmount>')
      .replace(/<cac:TaxCategory>\s*<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>19<\/cbc:Percent>/, "<cac:TaxCategory><cbc:ID>AE</cbc:ID><cbc:Percent>0</cbc:Percent>")
      .replace(/516\.46/g, "434.00")
      .replace("<cbc:CompanyID>DE123456789</cbc:CompanyID>", "<cbc:CompanyID>ATU12345678</cbc:CompanyID>")
      .replace("<cbc:IssueDate>2026-06-09</cbc:IssueDate>", `<cbc:IssueDate>${YEAR}-03-09</cbc:IssueDate>`);
    expect(xml).toContain("<cbc:ID>AE</cbc:ID>");
    const { id } = await receiveIncomingInvoice(orgId, Buffer.from(xml, "utf8"), { fileName: "ae.xml", channel: "UPLOAD", actor: "tester", now });
    const view = await getIncomingAccounting(orgId, id);
    expect(view.suggestion).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 43400, taxCode: "RC13B_EU", source: "SUGGESTION" }]);
    // Abweichende Satzaufteilung (19 % statt § 13b): nur Hinweis, Summe stimmt
    await save(id, [{ categoryKey: "SONSTIGER_AUFWAND", netCents: 36471, taxCode: "VST19" }]);
    const differs = await getIncomingAccounting(orgId, id);
    expect(differs.hints).toEqual(["RATE_SPLIT_DIFFERS", "REVERSE_CHARGE_MISSING"]);
    expect(differs.blockers).toEqual([]);
    await save(id, view.suggestion.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode })));
    expect((await getIncomingAccounting(orgId, id)).hints).toEqual([]);
    const r = await book(id);
    const e = await entryOf(r.entryId);
    expect(balanced(e.lines)).toBe(true);
    expect(e.lines.map((l) => l.vatKz).filter((k) => k !== null)).toEqual(["46", "67"]);
  });

  it("Lieferantenhistorie über die USt-IdNr. aus der Erfassung von Hand", async () => {
    const manual = { supplierName: "Wien Muster GmbH", issueDate: `${YEAR}-03-05`, grossCents: 5950, currency: "EUR", supplierVatId: "ATU 9999 9999", ibanConfirmed: false };
    const first = await invoice({ kind: "OTHER", number: null, grossCents: null, issueDate: null, supplierName: null, manualJson: JSON.stringify(manual) });
    await save(first, [{ categoryKey: "INTERNET", netCents: 5000, taxCode: "VST19" }]);
    await book(first);
    const next = await invoice({ supplierVatId: "ATU99999999", grossCents: 11900 });
    expect((await getIncomingAccounting(orgId, next)).suggestion).toEqual([{ categoryKey: "INTERNET", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }]);
  });

  it("Rollback: Fehler nach der Journalbuchung hinterlässt weder Buchung noch bookedEntryId", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Rollback" });
    const id = await invoice({}, o.orgId);
    await save(id, LINES, o.orgId);
    failOn.action = "BOOK";
    try {
      expect(await code(book(id, { mode: "OPEN" }, o.orgId))).toBe("OTHER:Testfehler nach der Journalbuchung");
    } finally {
      failOn.action = null;
    }
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(0);
    expect((await bookingFields(id)).bookedEntryId).toBeNull();
    const r = await book(id, { mode: "OPEN" }, o.orgId);
    expect(r.seq).toBe(1); // keine Nummer verbraucht
    expect(r.originKey).toBe(`INCOMING:${id}#0`);
  });

  it("ChangeLog-Kette der Firma bleibt gültig", async () => {
    const id = await invoice({ grossCents: grossOf([{ categoryKey: "PORTO", netCents: 85, taxCode: "NO_VST" }]) });
    await save(id, [{ categoryKey: "PORTO", netCents: 85, taxCode: "NO_VST" }]);
    await book(id);
    await reverse(id);
    const logs = await dbInternal.changeLog.findMany({ where: { orgId }, orderBy: { id: "asc" }, select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true } });
    const chain = logs.map((l) => ({
      prevHash: l.prevHash,
      hash: l.hash,
      payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown },
    }));
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  });
});
