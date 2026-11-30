/**
 * Buchhaltungskern — Guard: Journal append-only (auch create), Buchungsaufgaben nur Statusfelder, Konten-/Jahres-/
 * Einstellungssperren nach der ersten Buchung. Schreiben im Test ueber dbInternal. Testjahr 2420.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";

let orgId = "";
let accUsed = "";
let accFree = "";
let entryId = "";
const YEAR = 2420;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Journal-Guard GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const a = await dbInternal.ledgerAccount.create({ data: { orgId, number: 1200, name: "Bank", kind: "MONEY" }, select: { id: true } });
  const b = await dbInternal.ledgerAccount.create({ data: { orgId, number: 8400, name: "Erlöse", kind: "REVENUE" }, select: { id: true } });
  const c = await dbInternal.ledgerAccount.create({ data: { orgId, number: 4900, name: "Sonstiges", kind: "EXPENSE" }, select: { id: true } });
  accUsed = a.id;
  accFree = c.id;
  const entry = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq: 1,
      documentDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      text: "Test",
      origin: "IMPORT",
      originKey: "IMPORT:guard-1",
      contentSha256: "a".repeat(64),
      actor: "tester",
      lines: {
        create: [
          { orgId, lineNo: 1, ledgerAccountId: a.id, accountNumber: 1200, side: "D", amountCents: 100 },
          { orgId, lineNo: 2, ledgerAccountId: b.id, accountNumber: 8400, side: "C", amountCents: 100 },
        ],
      },
    },
    select: { id: true },
  });
  entryId = entry.id;
});

describe("Journal-Guard", () => {
  it("journalEntry: create/update/delete verboten", async () => {
    const re = /unveränderlich/;
    await expect(
      prisma.journalEntry.create({
        data: {
          orgId,
          fiscalYear: YEAR,
          seq: 2,
          documentDate: new Date(),
          bookingDate: new Date(),
          text: "x",
          origin: "IMPORT",
          originKey: "IMPORT:guard-2",
          contentSha256: "b".repeat(64),
          actor: "t",
        },
      }),
    ).rejects.toThrow(re);
    await expect(prisma.journalEntry.update({ where: { id: entryId }, data: { text: "neu" } })).rejects.toThrow(re);
    await expect(prisma.journalEntry.delete({ where: { id: entryId } })).rejects.toThrow(re);
    await expect(prisma.journalEntry.deleteMany({ where: { orgId } })).rejects.toThrow(re);
  });

  it("journalLine: createMany/update/delete verboten", async () => {
    const re = /unveränderlich/;
    await expect(
      prisma.journalLine.createMany({
        data: [{ orgId, entryId, lineNo: 9, ledgerAccountId: accUsed, accountNumber: 1200, side: "D", amountCents: 1 }],
      }),
    ).rejects.toThrow(re);
    await expect(prisma.journalLine.updateMany({ where: { entryId }, data: { amountCents: 5 } })).rejects.toThrow(re);
    await expect(prisma.journalLine.deleteMany({ where: { entryId } })).rejects.toThrow(re);
    expect(await dbInternal.journalLine.count({ where: { entryId } })).toBe(2);
  });

  it("journalEntry/journalLine: upsert und createManyAndReturn verboten", async () => {
    const re = /unveränderlich/;
    const data = {
      orgId,
      fiscalYear: YEAR,
      seq: 7,
      documentDate: new Date(),
      bookingDate: new Date(),
      text: "x",
      origin: "IMPORT",
      originKey: "IMPORT:guard-7",
      contentSha256: "d".repeat(64),
      actor: "t",
    };
    await expect(prisma.journalEntry.upsert({ where: { id: entryId }, create: data, update: { text: "n" } })).rejects.toThrow(re);
    await expect(prisma.journalEntry.createManyAndReturn({ data: [data] })).rejects.toThrow(re);
    await expect(
      prisma.journalLine.createManyAndReturn({
        data: [{ orgId, entryId, lineNo: 8, ledgerAccountId: accUsed, accountNumber: 1200, side: "D", amountCents: 1 }],
      }),
    ).rejects.toThrow(re);
    await expect(
      prisma.journalLine.upsert({
        where: { entryId_lineNo: { entryId, lineNo: 1 } },
        create: { orgId, entryId, lineNo: 1, ledgerAccountId: accUsed, accountNumber: 1200, side: "D", amountCents: 1 },
        update: { amountCents: 2 },
      }),
    ).rejects.toThrow(re);
  });

  it("verschachteltes Schreiben ueber Organization/Konto/DATEV-Export umgeht den Guard nicht", async () => {
    const re = /unveränderlich/;
    const entry = {
      fiscalYear: YEAR,
      seq: 50,
      documentDate: new Date(),
      bookingDate: new Date(),
      text: "n",
      origin: "IMPORT",
      originKey: "IMPORT:nested-1",
      contentSha256: "e".repeat(64),
      actor: "t",
    };
    await expect(prisma.organization.update({ where: { id: orgId }, data: { journalEntries: { create: entry } } })).rejects.toThrow(re);
    await expect(
      prisma.organization.update({
        where: { id: orgId },
        data: { journalLines: { create: { entryId, lineNo: 5, ledgerAccountId: accUsed, accountNumber: 1200, side: "D", amountCents: 1 } } },
      }),
    ).rejects.toThrow(re);
    await expect(
      prisma.organization.update({ where: { id: orgId }, data: { journalExportItems: { deleteMany: {} } } }),
    ).rejects.toThrow(re);
    await expect(
      prisma.ledgerAccount.update({ where: { id: accUsed }, data: { lines: { deleteMany: {} } } }),
    ).rejects.toThrow(re);
    await expect(
      prisma.organization.upsert({ where: { id: orgId }, create: { legalName: "x", addressLine1: "x", postalCode: "1", city: "x" }, update: { journalEntries: { deleteMany: {} } } }),
    ).rejects.toThrow(re);
    expect(await dbInternal.journalLine.count({ where: { entryId } })).toBe(2);
    expect(await dbInternal.journalEntry.count({ where: { orgId, originKey: "IMPORT:nested-1" } })).toBe(0);
  });

  it("verschachteltes Schreiben auf Buchhaltungs-Stammdaten über Elternmodelle umgeht deren Guards nicht", async () => {
    const re = /verschachteltes Schreiben/;
    await expect(prisma.organization.update({ where: { id: orgId }, data: { accountingSettings: { update: { chart: "SKR04" } } } })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { fiscalYears: { updateMany: { where: {}, data: { taxation: "IST" } } } } })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { fiscalYears: { deleteMany: {} } } })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { postingTasks: { updateMany: { where: {}, data: { status: "PENDING" } } } } })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { ledgerAccounts: { deleteMany: {} } } })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { bookingCategories: { deleteMany: {} } } })).rejects.toThrow(re);
    await expect(
      prisma.organization.upsert({ where: { id: orgId }, create: { legalName: "x", addressLine1: "x", postalCode: "1", city: "x" }, update: { fiscalYears: { deleteMany: {} } } }),
    ).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.update({ where: { id: accUsed }, data: { categories: { deleteMany: {} } } })).rejects.toThrow(re);
    const cat = await prisma.bookingCategory.create({ data: { orgId, key: "NEST", name: "Nest", direction: "EXPENSE", ledgerAccountId: accUsed }, select: { id: true } });
    await expect(prisma.bookingCategory.update({ where: { id: cat.id }, data: { ledgerAccount: { update: { number: 9999 } } } })).rejects.toThrow(re);
    await expect(
      prisma.bookingCategory.create({
        data: { org: { connect: { id: orgId } }, key: "NEST2", name: "Nest 2", direction: "EXPENSE", ledgerAccount: { create: { org: { connect: { id: orgId } }, number: 4711, name: "x", kind: "EXPENSE" } } },
      }),
    ).rejects.toThrow(re);
    // Verknüpfen bleibt erlaubt.
    await prisma.bookingCategory.update({ where: { id: cat.id }, data: { ledgerAccount: { disconnect: true } } });
    await prisma.bookingCategory.update({ where: { id: cat.id }, data: { ledgerAccount: { connect: { id: accFree } } } });
    const acc = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { id: accUsed }, select: { number: true } });
    expect(acc.number).toBe(1200);
  });

  it("journalExportItem: create verboten", async () => {
    await expect(
      prisma.journalExportItem.create({ data: { orgId, journalEntryId: entryId, kind: "LEGACY" } }),
    ).rejects.toThrow(/unveränderlich/);
  });
});

describe("PostingTask-Guard", () => {
  it("update nur Statusfelder; POSTED nie zurueck; delete verboten", async () => {
    const t = await prisma.postingTask.create({
      data: { orgId, origin: "INVOICE", originId: "inv-guard-1", createdBy: "tester" },
      select: { id: true },
    });
    await prisma.postingTask.update({ where: { id: t.id }, data: { reasonCode: "MISSING_MAPPING" } });
    await expect(prisma.postingTask.update({ where: { id: t.id }, data: { origin: "PAYMENT" } })).rejects.toThrow(/nicht änderbar/);
    await prisma.postingTask.update({ where: { id: t.id }, data: { status: "POSTED", postedAt: new Date() } });
    await expect(prisma.postingTask.update({ where: { id: t.id }, data: { status: "PENDING" } })).rejects.toThrow(/POSTED/);
    // Gebuchte Aufgabe nicht auf eine andere Buchung umhängen.
    await expect(prisma.postingTask.update({ where: { id: t.id }, data: { journalEntryId: entryId } })).rejects.toThrow(/POSTED/);
    await expect(prisma.postingTask.update({ where: { id: t.id }, data: { postedAt: new Date() } })).rejects.toThrow(/POSTED/);
    await expect(prisma.postingTask.updateMany({ where: { id: t.id }, data: { status: "BLOCKED" } })).rejects.toThrow(/POSTED/);
    await expect(
      prisma.postingTask.upsert({
        where: { id: t.id },
        create: { orgId, origin: "INVOICE", originId: "inv-guard-1", createdBy: "t" },
        update: { status: "PENDING" },
      }),
    ).rejects.toThrow(/POSTED/);
    await expect(prisma.postingTask.delete({ where: { id: t.id } })).rejects.toThrow(/nicht änderbar/);
    await expect(prisma.postingTask.deleteMany({ where: { orgId } })).rejects.toThrow(/nicht änderbar/);
    const row = await dbInternal.postingTask.findUniqueOrThrow({ where: { id: t.id }, select: { status: true } });
    expect(row.status).toBe("POSTED");
  });
});

describe("Stammdaten-Sperren", () => {
  it("ledgerAccount: number mit Zeile gesperrt, ohne Zeile erlaubt, name immer erlaubt, delete verboten", async () => {
    await expect(prisma.ledgerAccount.update({ where: { id: accUsed }, data: { number: 1201 } })).rejects.toThrow(/gesperrt/);
    await expect(prisma.ledgerAccount.update({ where: { id: accUsed }, data: { kind: "ASSET" } })).rejects.toThrow(/gesperrt/);
    await prisma.ledgerAccount.update({ where: { id: accUsed }, data: { name: "Bank neu" } });
    await prisma.ledgerAccount.update({ where: { id: accFree }, data: { number: 4901 } });
    await expect(prisma.ledgerAccount.delete({ where: { id: accFree } })).rejects.toThrow(/gesperrt/);
    await expect(prisma.ledgerAccount.deleteMany({ where: { orgId } })).rejects.toThrow(/gesperrt/);
  });

  it("fiscalYear: taxation mit Buchung gesperrt, ohne Buchung erlaubt, delete verboten", async () => {
    const used = await prisma.fiscalYear.create({ data: { orgId, year: YEAR, taxation: "SOLL", completeness: "PARTIAL" }, select: { id: true } });
    const free = await prisma.fiscalYear.create({ data: { orgId, year: YEAR + 1, taxation: "SOLL", completeness: "COMPLETE" }, select: { id: true } });
    await expect(prisma.fiscalYear.update({ where: { id: used.id }, data: { taxation: "IST" } })).rejects.toThrow(/gesperrt/);
    await prisma.fiscalYear.update({ where: { id: used.id }, data: { completeness: "COMPLETE" } });
    await prisma.fiscalYear.update({ where: { id: free.id }, data: { taxation: "IST" } });
    await expect(prisma.fiscalYear.delete({ where: { id: free.id } })).rejects.toThrow(/gesperrt/);
  });

  it("accountingSettings: chart/bookkeepingStart mit Buchung gesperrt; bookingCategory delete verboten", async () => {
    const s = await prisma.accountingSettings.create({ data: { orgId, chart: "SKR03" }, select: { id: true } });
    await expect(prisma.accountingSettings.update({ where: { id: s.id }, data: { chart: "SKR04" } })).rejects.toThrow(/gesperrt/);
    await expect(
      prisma.accountingSettings.update({ where: { id: s.id }, data: { bookkeepingStart: new Date() } }),
    ).rejects.toThrow(/gesperrt/);
    // unveraenderter Wert ist erlaubt (Einrichtung darf erneut speichern), echte Aenderung nicht
    await prisma.accountingSettings.update({ where: { id: s.id }, data: { chart: "SKR03" } });
    await prisma.accountingSettings.update({ where: { id: s.id }, data: { vatPeriod: "MONTH" } });
    await expect(prisma.accountingSettings.delete({ where: { id: s.id } })).rejects.toThrow(/gesperrt/);
    const cat = await prisma.bookingCategory.create({ data: { orgId, key: "TEST", name: "Test", direction: "EXPENSE" }, select: { id: true } });
    await expect(prisma.bookingCategory.delete({ where: { id: cat.id } })).rejects.toThrow(/gesperrt/);
  });

  it("ledgerAccount: updateMany mit Zeile gesperrt", async () => {
    await expect(prisma.ledgerAccount.updateMany({ where: { orgId }, data: { number: 7777 } })).rejects.toThrow(/gesperrt/);
  });

  it("accountingSettings: ohne Buchung ist chart aenderbar", async () => {
    const other = await dbInternal.organization.create({
      data: { legalName: "Ohne Buchung GmbH", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" },
      select: { id: true },
    });
    const s = await prisma.accountingSettings.create({ data: { orgId: other.id, chart: "SKR03" }, select: { id: true } });
    await prisma.accountingSettings.update({ where: { id: s.id }, data: { chart: "SKR04" } });
  });
});
