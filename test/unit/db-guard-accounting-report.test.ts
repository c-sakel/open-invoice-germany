/**
 * Auswertung — Guard: Anlageereignisse, Meldungs-Snapshots und Jahreszuordnungen append-only, Anlagegueter nur ueber
 * Dienste (dbInternal), nested writes in jeder Tiefe, USt-Jahreseinstellungen und ZM-Zeitraum nur ueber Dienste. Testjahr 2475.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";

const YEAR = 2475;
const re = /Anlagen- und Meldungsdaten/;
let orgId = "";
let accountId = "";
let entryId = "";
let lineId = "";
let assetId = "";
let eventId = "";
let snapshotId = "";
let decisionId = "";
let fiscalYearId = "";
let seq = 0;

function eventData(extra: Record<string, unknown> = {}) {
  seq += 1;
  return { orgId, assetId, kind: "DEPRECIATION", year: YEAR, eventDate: new Date(`${YEAR}-12-31T00:00:00.000Z`), amountCents: 100, eventKey: `DEPR:guard:${seq}`, createdBy: "t", ...extra };
}

function snapshotData() {
  return { orgId, kind: "USTVA", year: YEAR, periodKey: "03", formVersion: "2026", valuesJson: "{}", valuesSha256: "a".repeat(64), sourceSha256: "b".repeat(64), partial: false, createdBy: "t" };
}

function decisionData() {
  return { orgId, journalEntryId: entryId, targetYear: YEAR, dueDate: new Date(`${YEAR}-01-05T00:00:00.000Z`), decision: "CONFIRMED", categoryKey: "MIETE", createdBy: "t" };
}

function assetData(extra: Record<string, unknown> = {}) {
  seq += 1;
  return {
    orgId,
    number: 100 + seq,
    name: "Anlage",
    group: "OFFICE",
    method: "GWG",
    acquisitionDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
    costCents: 50_000,
    ledgerAccountId: accountId,
    source: "MANUAL",
    createdBy: "t",
    updatedBy: "t",
    ...extra,
  };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Auswertung-Guard GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  accountId = (await dbInternal.ledgerAccount.create({ data: { orgId, number: 480, name: "Anlage (fiktiv)", kind: "ASSET" }, select: { id: true } })).id;
  const entry = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq: 1,
      documentDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      text: "Test",
      origin: "MANUAL",
      originKey: "MANUAL:auswertung-guard",
      contentSha256: "a".repeat(64),
      actor: "tester",
      lines: { create: { orgId, lineNo: 1, ledgerAccountId: accountId, accountNumber: 480, side: "D", amountCents: 50_000 } },
    },
    select: { id: true, lines: { select: { id: true } } },
  });
  entryId = entry.id;
  lineId = entry.lines[0].id;
  assetId = (await dbInternal.fixedAsset.create({ data: assetData(), select: { id: true } })).id;
  eventId = (await dbInternal.assetEvent.create({ data: eventData(), select: { id: true } })).id;
  snapshotId = (await dbInternal.taxReportSnapshot.create({ data: snapshotData(), select: { id: true } })).id;
  decisionId = (await dbInternal.euerYearDecision.create({ data: decisionData(), select: { id: true } })).id;
  fiscalYearId = (await dbInternal.fiscalYear.create({ data: { orgId, year: YEAR, taxation: "IST", completeness: "COMPLETE" }, select: { id: true } })).id;
  await dbInternal.accountingSettings.create({ data: { orgId }, select: { id: true } });
});

describe("Nachweise: alle Schreibzugriffe auf dem geschuetzten Client gesperrt", () => {
  it("assetEvent: create, createMany, createManyAndReturn, update, updateMany, upsert, delete, deleteMany", async () => {
    await expect(prisma.assetEvent.create({ data: eventData() })).rejects.toThrow(re);
    await expect(prisma.assetEvent.createMany({ data: [eventData()] })).rejects.toThrow(re);
    await expect(prisma.assetEvent.createManyAndReturn({ data: [eventData()] })).rejects.toThrow(re);
    await expect(prisma.assetEvent.update({ where: { id: eventId }, data: { amountCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.assetEvent.updateMany({ where: { orgId }, data: { amountCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.assetEvent.updateManyAndReturn({ where: { orgId }, data: { amountCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.assetEvent.upsert({ where: { id: eventId }, update: {}, create: eventData() })).rejects.toThrow(re);
    await expect(prisma.assetEvent.delete({ where: { id: eventId } })).rejects.toThrow(re);
    await expect(prisma.assetEvent.deleteMany({ where: { orgId } })).rejects.toThrow(re);
  });

  it("taxReportSnapshot: update, create, updateMany, delete", async () => {
    await expect(prisma.taxReportSnapshot.update({ where: { id: snapshotId }, data: { note: "x" } })).rejects.toThrow(re);
    await expect(prisma.taxReportSnapshot.create({ data: snapshotData() })).rejects.toThrow(re);
    await expect(prisma.taxReportSnapshot.updateMany({ where: { orgId }, data: { corrected: true } })).rejects.toThrow(re);
    await expect(prisma.taxReportSnapshot.deleteMany({ where: { orgId } })).rejects.toThrow(re);
    await expect(prisma.taxReportSnapshot.upsert({ where: { id: snapshotId }, update: {}, create: snapshotData() })).rejects.toThrow(re);
  });

  it("euerYearDecision: createManyAndReturn, create, update, delete", async () => {
    await expect(prisma.euerYearDecision.createManyAndReturn({ data: [decisionData()] })).rejects.toThrow(re);
    await expect(prisma.euerYearDecision.create({ data: decisionData() })).rejects.toThrow(re);
    await expect(prisma.euerYearDecision.update({ where: { id: decisionId }, data: { targetYear: YEAR + 1 } })).rejects.toThrow(re);
    await expect(prisma.euerYearDecision.delete({ where: { id: decisionId } })).rejects.toThrow(re);
  });

  it("fixedAsset: update, create, createManyAndReturn, delete, upsert", async () => {
    await expect(prisma.fixedAsset.update({ where: { id: assetId }, data: { costCents: 1 } })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.updateMany({ where: { orgId }, data: { name: "x" } })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.create({ data: assetData() })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.createManyAndReturn({ data: [assetData()] })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.delete({ where: { id: assetId } })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.deleteMany({ where: { orgId } })).rejects.toThrow(re);
    await expect(prisma.fixedAsset.upsert({ where: { id: assetId }, update: {}, create: assetData() })).rejects.toThrow(re);
  });

  it("dbInternal darf schreiben (Dienste)", async () => {
    const e = await dbInternal.assetEvent.create({ data: eventData({ kind: "DISPOSAL", year: null }), select: { id: true } });
    expect(e.id).toBeTruthy();
    const a = await dbInternal.fixedAsset.update({ where: { id: assetId }, data: { note: "Dienst" }, select: { note: true } });
    expect(a.note).toBe("Dienst");
  });
});

describe("Nested writes", () => {
  it("journalEntry.update mit assetEvents.create", async () => {
    await expect(prisma.journalEntry.update({ where: { id: entryId }, data: { assetEvent: { create: eventData({ assetId: undefined, asset: { connect: { id: assetId } } }) } } as never })).rejects.toThrow();
    await expect(prisma.journalEntry.update({ where: { id: entryId }, data: { assetEvents: { create: eventData() } } as never })).rejects.toThrow();
  });

  it("journalLine.update mit fixedAsset.create", async () => {
    await expect(prisma.journalLine.update({ where: { id: lineId }, data: { fixedAsset: { create: assetData() } } as never })).rejects.toThrow();
  });

  it("fixedAsset.update mit assetEvents.create", async () => {
    await expect(prisma.fixedAsset.update({ where: { id: assetId }, data: { assetEvents: { create: eventData({ assetId: undefined }) } } as never })).rejects.toThrow(re);
  });

  it("ledgerAccount create/update/upsert/updateMany mit fixedAssets", async () => {
    await expect(prisma.ledgerAccount.update({ where: { id: accountId }, data: { fixedAssets: { create: assetData({ ledgerAccountId: undefined }) } } as never })).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.create({ data: { orgId, number: 481, name: "X", kind: "ASSET", fixedAssets: { create: [] } } as never })).rejects.toThrow(re);
    await expect(
      prisma.ledgerAccount.upsert({ where: { id: accountId }, update: { fixedAssets: { deleteMany: {} } } as never, create: { orgId, number: 482, name: "X", kind: "ASSET" } }),
    ).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.updateMany({ where: { orgId }, data: { fixedAssets: { deleteMany: {} } } as never })).rejects.toThrow(re);
  });

  it("organization.update mit fixedAssets/assetEvents/taxReportSnapshots/euerYearDecisions, auch tief", async () => {
    for (const key of ["fixedAssets", "assetEvents", "taxReportSnapshots", "euerYearDecisions"]) {
      await expect(prisma.organization.update({ where: { id: orgId }, data: { [key]: { deleteMany: {} } } as never })).rejects.toThrow(re);
    }
    await expect(
      prisma.organization.update({ where: { id: orgId }, data: { ledgerAccounts: { update: { where: { id: accountId }, data: { fixedAssets: { deleteMany: {} } } } } } as never }),
    ).rejects.toThrow();
  });
});

describe("Jahreseinstellungen und ZM-Zeitraum nur ueber Dienste", () => {
  it("fiscalYear.update/updateMany/upsert/create mit vatPeriod, permanentExtension, specialPrepaymentCents", async () => {
    await expect(prisma.fiscalYear.update({ where: { id: fiscalYearId }, data: { specialPrepaymentCents: 5 } })).rejects.toThrow(re);
    await expect(prisma.fiscalYear.update({ where: { id: fiscalYearId }, data: { vatPeriod: "MONTH" } })).rejects.toThrow(re);
    await expect(prisma.fiscalYear.updateMany({ where: { orgId }, data: { permanentExtension: true } })).rejects.toThrow(re);
    await expect(prisma.fiscalYear.upsert({ where: { id: fiscalYearId }, update: { vatPeriod: "MONTH" }, create: { orgId, year: YEAR + 1, taxation: "IST", completeness: "COMPLETE" } })).rejects.toThrow(re);
    await expect(prisma.fiscalYear.create({ data: { orgId, year: YEAR + 2, taxation: "IST", completeness: "COMPLETE", vatPeriod: "MONTH" } })).rejects.toThrow(re);
    await expect(prisma.fiscalYear.createMany({ data: [{ orgId, year: YEAR + 3, taxation: "IST", completeness: "COMPLETE", permanentExtension: true }] })).rejects.toThrow(re);
  });

  it("accountingSettings.update/upsert/create mit zmPeriod", async () => {
    await expect(prisma.accountingSettings.update({ where: { orgId }, data: { zmPeriod: "MONTH" } })).rejects.toThrow(re);
    await expect(prisma.accountingSettings.updateMany({ where: { orgId }, data: { zmPeriod: "QUARTER" } })).rejects.toThrow(re);
    await expect(prisma.accountingSettings.upsert({ where: { orgId }, update: { zmPeriod: "MONTH" }, create: { orgId } })).rejects.toThrow(re);
    await expect(prisma.accountingSettings.create({ data: { orgId: "andere", zmPeriod: "MONTH" } })).rejects.toThrow(re);
  });

  it("andere Felder bleiben schreibbar, dbInternal setzt die Jahreswerte", async () => {
    const fy = await prisma.fiscalYear.update({ where: { id: fiscalYearId }, data: { completenessReason: "Test" }, select: { completenessReason: true } });
    expect(fy.completenessReason).toBe("Test");
    const set = await dbInternal.fiscalYear.update({ where: { id: fiscalYearId }, data: { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1234 }, select: { vatPeriod: true, specialPrepaymentCents: true } });
    expect(set).toEqual({ vatPeriod: "MONTH", specialPrepaymentCents: 1234 });
    const zm = await dbInternal.accountingSettings.update({ where: { orgId }, data: { zmPeriod: "QUARTER" }, select: { zmPeriod: true } });
    expect(zm.zmPeriod).toBe("QUARTER");
  });
});
