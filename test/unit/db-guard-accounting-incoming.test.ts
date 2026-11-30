/**
 * Buchhaltung Eingang — Guard: Eingangszahlungen append-only, Kontierung nach Buchung gesperrt, Buchungsfelder und
 * Perioden nur ueber dbInternal, Aufgaben-Klaerungsfelder erlaubt. Schreiben im Test ueber dbInternal. Testjahr 2440.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";

let orgId = "";
let openInvoiceId = "";
let bookedInvoiceId = "";
let entryId = "";
let paymentId = "";
let taskId = "";
const YEAR = 2440;

async function newIncoming(tag: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      channel: "UPLOAD",
      originalFileName: `${tag}.pdf`,
      originalMime: "application/pdf",
      originalSize: 10,
      originalSha256: tag.padEnd(64, "0"),
      originalPath: `incoming/${tag}.pdf`,
      kind: "OTHER",
      createdBy: "tester",
      ...extra,
    },
    select: { id: true },
  });
  return row.id;
}

async function newEntry(seq: number): Promise<string> {
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq,
      documentDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      text: "Test",
      origin: "INCOMING",
      originKey: `INCOMING:guard-${seq}`,
      contentSha256: "a".repeat(64),
      actor: "tester",
    },
    select: { id: true },
  });
  return e.id;
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Eingang-Guard GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  openInvoiceId = await newIncoming("a1");
  entryId = await newEntry(1);
  bookedInvoiceId = await newIncoming("b2", { bookedEntryId: entryId, bookedAt: new Date(), bookedBy: "tester", bookingMode: "OPEN" });
  const payEntry = await newEntry(2);
  const pay = await dbInternal.incomingPayment.create({
    data: { orgId, incomingInvoiceId: bookedInvoiceId, amountCents: 100, paidAt: new Date(), moneyAccountNumber: 1200, journalEntryId: payEntry, createdBy: "tester" },
    select: { id: true },
  });
  paymentId = pay.id;
  const task = await dbInternal.postingTask.create({ data: { orgId, origin: "INVOICE", originId: "inv-x", status: "BLOCKED", createdBy: "tester" }, select: { id: true } });
  taskId = task.id;
});

describe("Eingangszahlung (append-only)", () => {
  it("create ueber geschuetzten Client verboten", async () => {
    const e = await newEntry(3);
    await expect(
      prisma.incomingPayment.create({
        data: { orgId, incomingInvoiceId: bookedInvoiceId, amountCents: 5, paidAt: new Date(), moneyAccountNumber: 1200, journalEntryId: e, createdBy: "t" },
      }),
    ).rejects.toThrow(/Eingangszahlung/);
  });

  it("update/updateMany/upsert/delete/deleteMany/createMany verboten", async () => {
    const re = /Eingangszahlung/;
    await expect(prisma.incomingPayment.update({ where: { id: paymentId }, data: { note: "x" } })).rejects.toThrow(re);
    await expect(prisma.incomingPayment.updateMany({ where: { orgId }, data: { note: "x" } })).rejects.toThrow(re);
    await expect(prisma.incomingPayment.delete({ where: { id: paymentId } })).rejects.toThrow(re);
    await expect(prisma.incomingPayment.deleteMany({ where: { orgId } })).rejects.toThrow(re);
    await expect(prisma.incomingPayment.createMany({ data: [] })).rejects.toThrow(re);
    await expect(
      prisma.incomingPayment.upsert({ where: { id: paymentId }, update: { note: "x" }, create: { orgId, incomingInvoiceId: bookedInvoiceId, amountCents: 1, paidAt: new Date(), moneyAccountNumber: 1200, journalEntryId: entryId, createdBy: "t" } }),
    ).rejects.toThrow(re);
  });

  it("verschachteltes Anlegen ueber die Eingangsrechnung oder die Organisation verboten", async () => {
    const e = await newEntry(4);
    await expect(
      prisma.incomingInvoice.update({
        where: { id: bookedInvoiceId },
        data: { payments: { create: { orgId, amountCents: 1, paidAt: new Date(), moneyAccountNumber: 1200, journalEntryId: e, createdBy: "t" } } },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.organization.update({
        where: { id: orgId },
        data: { incomingPayments: { create: { incomingInvoiceId: bookedInvoiceId, amountCents: 1, paidAt: new Date(), moneyAccountNumber: 1200, journalEntryId: e, createdBy: "t" } } },
      }),
    ).rejects.toThrow(/Eingangszahlung/);
  });
});

describe("Kontierung", () => {
  const line = (invoiceId: string, lineNo: number) => ({ orgId, incomingInvoiceId: invoiceId, lineNo, categoryKey: "BUEROBEDARF", netCents: 100, taxCode: "VST19", taxCents: 19, updatedBy: "t" });

  it("bei ungebuchtem Beleg erlaubt (create, update, delete)", async () => {
    const a = await prisma.incomingAllocation.create({ data: line(openInvoiceId, 1), select: { id: true } });
    await prisma.incomingAllocation.update({ where: { id: a.id }, data: { netCents: 200 } });
    await prisma.incomingAllocation.createMany({ data: [line(openInvoiceId, 2)] });
    await prisma.incomingAllocation.deleteMany({ where: { incomingInvoiceId: openInvoiceId } });
  });

  it("bei gebuchtem Beleg: create/createMany/update/updateMany/delete/deleteMany verboten", async () => {
    const seeded = await dbInternal.incomingAllocation.create({ data: line(bookedInvoiceId, 1), select: { id: true } });
    const re = /Kontierung/;
    await expect(prisma.incomingAllocation.create({ data: line(bookedInvoiceId, 2) })).rejects.toThrow(re);
    await expect(prisma.incomingAllocation.createMany({ data: [line(bookedInvoiceId, 3)] })).rejects.toThrow(re);
    await expect(prisma.incomingAllocation.update({ where: { id: seeded.id }, data: { netCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.incomingAllocation.updateMany({ where: { incomingInvoiceId: bookedInvoiceId }, data: { netCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.incomingAllocation.delete({ where: { id: seeded.id } })).rejects.toThrow(re);
    await expect(prisma.incomingAllocation.deleteMany({ where: { incomingInvoiceId: bookedInvoiceId } })).rejects.toThrow(re);
  });

  it("upsert ist immer gesperrt", async () => {
    await expect(
      prisma.incomingAllocation.upsert({ where: { incomingInvoiceId_lineNo: { incomingInvoiceId: openInvoiceId, lineNo: 9 } }, update: {}, create: line(openInvoiceId, 9) }),
    ).rejects.toThrow(/Kontierung/);
  });

  it("verschachteltes Schreiben ueber die Eingangsrechnung bei gebuchtem Beleg verboten", async () => {
    await expect(
      prisma.incomingInvoice.update({ where: { id: bookedInvoiceId }, data: { allocations: { create: { orgId, lineNo: 7, categoryKey: "X", netCents: 1, taxCode: "VST19", taxCents: 0, updatedBy: "t" } } } }),
    ).rejects.toThrow();
  });
});

describe("Eingangsrechnung: Buchungsfelder", () => {
  it("bookedEntryId/bookedAt/bookedBy/bookingMode ueber den geschuetzten Client verboten", async () => {
    await expect(prisma.incomingInvoice.update({ where: { id: openInvoiceId }, data: { bookedEntryId: entryId } })).rejects.toThrow();
    await expect(prisma.incomingInvoice.updateMany({ where: { id: openInvoiceId }, data: { bookedAt: new Date() } })).rejects.toThrow();
    await expect(prisma.incomingInvoice.update({ where: { id: openInvoiceId }, data: { bookedBy: "x" } })).rejects.toThrow();
    await expect(prisma.incomingInvoice.update({ where: { id: openInvoiceId }, data: { bookingMode: "PAID" } })).rejects.toThrow();
  });

  it("Anlegen mit Buchungsfeldern ueber den geschuetzten Client verboten, Standard-Anlegen erlaubt", async () => {
    const freshEntry = await newEntry(5);
    await expect(
      prisma.incomingInvoice.create({
        data: { orgId, receivedAt: new Date(), channel: "UPLOAD", originalFileName: "c.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: "c3".padEnd(64, "0"), originalPath: "incoming/c.pdf", kind: "OTHER", createdBy: "t", bookedEntryId: freshEntry },
      }),
    ).rejects.toThrow(/Eingangsrechnung/);
    const ok = await prisma.incomingInvoice.create({
      data: { orgId, receivedAt: new Date(), channel: "UPLOAD", originalFileName: "d.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: "d4".padEnd(64, "0"), originalPath: "incoming/d.pdf", kind: "OTHER", createdBy: "t" },
      select: { id: true },
    });
    expect(ok.id).toBeTruthy();
  });

  it("dbInternal darf die Buchungsfelder setzen", async () => {
    await dbInternal.incomingInvoice.update({ where: { id: openInvoiceId }, data: { bookedAt: new Date(), bookedBy: "svc", bookingMode: "OPEN" } });
    const row = await dbInternal.incomingInvoice.findUnique({ where: { id: openInvoiceId }, select: { bookedBy: true } });
    expect(row?.bookedBy).toBe("svc");
  });
});

describe("Buchungsperiode", () => {
  it("Schreiben ueber den geschuetzten Client verboten, dbInternal erlaubt", async () => {
    const re = /Buchungsperiode/;
    await expect(prisma.accountingPeriod.create({ data: { orgId, year: YEAR, month: 1 } })).rejects.toThrow(re);
    const p = await dbInternal.accountingPeriod.create({ data: { orgId, year: YEAR, month: 2 }, select: { id: true } });
    await expect(prisma.accountingPeriod.update({ where: { id: p.id }, data: { status: "CLOSED" } })).rejects.toThrow(re);
    await expect(prisma.accountingPeriod.updateMany({ where: { orgId }, data: { status: "CLOSED" } })).rejects.toThrow(re);
    await expect(prisma.accountingPeriod.upsert({ where: { id: p.id }, update: {}, create: { orgId, year: YEAR, month: 3 } })).rejects.toThrow(re);
    await expect(prisma.accountingPeriod.delete({ where: { id: p.id } })).rejects.toThrow(re);
    await expect(prisma.accountingPeriod.deleteMany({ where: { orgId } })).rejects.toThrow(re);
    await expect(prisma.accountingPeriod.createMany({ data: [{ orgId, year: YEAR, month: 4 }] })).rejects.toThrow(re);
  });

  it("verschachteltes Anlegen ueber die Organisation verboten", async () => {
    await expect(prisma.organization.update({ where: { id: orgId }, data: { accountingPeriods: { create: { year: YEAR, month: 5 } } } })).rejects.toThrow(/Buchungsperiode/);
  });
});

describe("Buchungsaufgabe: Klaerungsfelder", () => {
  it("resolution/resolutionNote/retryAfter/bookingDateOverride erlaubt", async () => {
    const at = new Date(`${YEAR}-04-01T00:00:00.000Z`);
    await prisma.postingTask.update({ where: { id: taskId }, data: { retryAfter: at, resolutionNote: "Notiz", bookingDateOverride: at } });
    const row = await dbInternal.postingTask.findUnique({ where: { id: taskId }, select: { retryAfter: true, resolutionNote: true } });
    expect(row?.retryAfter?.getTime()).toBe(at.getTime());
    expect(row?.resolutionNote).toBe("Notiz");
  });

  it("POSTED bleibt endgueltig, auch mit Klaerungsfeldern", async () => {
    const t = await dbInternal.postingTask.create({ data: { orgId, origin: "PAYMENT", originId: "pay-y", status: "POSTED", createdBy: "tester" }, select: { id: true } });
    await expect(prisma.postingTask.update({ where: { id: t.id }, data: { status: "BLOCKED", resolution: "MANUAL" } })).rejects.toThrow(/endgültig/);
  });

  it("unbekannte Schluessel weiter verboten", async () => {
    await expect(prisma.postingTask.update({ where: { id: taskId }, data: { origin: "PAYMENT" } })).rejects.toThrow(/Buchungsaufgabe/);
  });
});
