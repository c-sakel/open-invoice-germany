/**
 * Buchhaltung Eingang — Schema (SQLite): Eindeutigkeiten, Standardwerte, Fremdschluessel. Testjahr 2440.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";

let orgId = "";
let invoiceId = "";
let seq = 0;

async function entry(): Promise<string> {
  seq += 1;
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: 2440,
      seq,
      documentDate: new Date("2440-01-01T00:00:00.000Z"),
      bookingDate: new Date("2440-01-01T00:00:00.000Z"),
      text: "t",
      origin: "INCOMING_PAYMENT",
      originKey: `K-${seq}`,
      contentSha256: "c".repeat(64),
      actor: "tester",
    },
    select: { id: true },
  });
  return e.id;
}

function paymentData(journalEntryId: string, extra: Record<string, unknown> = {}) {
  return { orgId, incomingInvoiceId: invoiceId, amountCents: 100, paidAt: new Date("2440-01-02T00:00:00.000Z"), moneyAccountNumber: 1200, journalEntryId, createdBy: "tester", ...extra };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Eingang-Schema GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const inv = await dbInternal.incomingInvoice.create({
    data: { orgId, receivedAt: new Date(), channel: "UPLOAD", originalFileName: "s.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: "5".repeat(64), originalPath: "incoming/s.pdf", kind: "OTHER", createdBy: "tester" },
    select: { id: true, bookedEntryId: true, bookedAt: true, bookedBy: true, bookingMode: true },
  });
  invoiceId = inv.id;
  expect([inv.bookedEntryId, inv.bookedAt, inv.bookedBy, inv.bookingMode]).toEqual([null, null, null, null]);
});

describe("Buchhaltung-Eingang-Schema", () => {
  it("AccountingPeriod: Standardwerte, zweite Periode im gleichen Monat scheitert", async () => {
    const p = await dbInternal.accountingPeriod.create({ data: { orgId, year: 2440, month: 3 } });
    expect(p.status).toBe("OPEN");
    expect(p.supplementOpen).toBe(false);
    expect(p.closedAt).toBeNull();
    await expect(dbInternal.accountingPeriod.create({ data: { orgId, year: 2440, month: 3 } })).rejects.toThrow();
    await dbInternal.accountingPeriod.create({ data: { orgId, year: 2440, month: 4 } });
  });

  it("IncomingAllocation: Standardquelle MANUAL, doppelte lineNo scheitert", async () => {
    const a = await dbInternal.incomingAllocation.create({
      data: { orgId, incomingInvoiceId: invoiceId, lineNo: 1, categoryKey: "K", netCents: 100, taxCode: "VST19", taxCents: 19, updatedBy: "t" },
    });
    expect(a.source).toBe("MANUAL");
    await expect(
      dbInternal.incomingAllocation.create({ data: { orgId, incomingInvoiceId: invoiceId, lineNo: 1, categoryKey: "K", netCents: 1, taxCode: "VST19", taxCents: 0, updatedBy: "t" } }),
    ).rejects.toThrow();
  });

  it("IncomingPayment: Standard skontoCents 0, ein Journaleintrag nur einmal, zwei Rueckbuchungen derselben Zahlung scheitern", async () => {
    const first = await dbInternal.incomingPayment.create({ data: paymentData(await entry()) });
    expect(first.skontoCents).toBe(0);
    await expect(dbInternal.incomingPayment.create({ data: paymentData(first.journalEntryId) })).rejects.toThrow();
    await dbInternal.incomingPayment.create({ data: paymentData(await entry(), { reversesPaymentId: first.id }) });
    await expect(dbInternal.incomingPayment.create({ data: paymentData(await entry(), { reversesPaymentId: first.id }) })).rejects.toThrow();
  });

  it("IncomingPayment: Fremdschluessel auf fehlende Buchung scheitert", async () => {
    await expect(dbInternal.incomingPayment.create({ data: paymentData("gibt-es-nicht") })).rejects.toThrow();
  });

  it("IncomingInvoice: bookedEntryId nur einmal vergeben", async () => {
    const e = await entry();
    await dbInternal.incomingInvoice.update({ where: { id: invoiceId }, data: { bookedEntryId: e, bookedAt: new Date(), bookedBy: "t", bookingMode: "OPEN" } });
    await expect(
      dbInternal.incomingInvoice.create({
        data: { orgId, receivedAt: new Date(), channel: "UPLOAD", originalFileName: "t.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: "6".repeat(64), originalPath: "incoming/t.pdf", kind: "OTHER", createdBy: "t", bookedEntryId: e },
      }),
    ).rejects.toThrow();
  });

  it("PostingTask: neue Spalten NULL", async () => {
    const t = await dbInternal.postingTask.create({ data: { orgId, origin: "INVOICE", originId: "x1", createdBy: "t" } });
    expect([t.resolution, t.resolutionNote, t.retryAfter, t.bookingDateOverride]).toEqual([null, null, null, null]);
  });
});
