/**
 * Auswertung — Schema (SQLite): Eindeutigkeiten, Standardwerte, Fremdschluessel, neue Spalten NULL. Testjahr 2475.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";

const YEAR = 2475;
let orgId = "";
let accountId = "";
let lineId = "";
let line2Id = "";
let entryId = "";
let entry2Id = "";
let assetId = "";
let seq = 0;

async function entry(): Promise<{ id: string; lineId: string }> {
  seq += 1;
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq,
      documentDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      text: "t",
      origin: "MANUAL",
      originKey: `MANUAL:report-schema-${orgId}-${seq}`,
      contentSha256: "c".repeat(64),
      actor: "tester",
      lines: { create: { orgId, lineNo: 1, ledgerAccountId: accountId, accountNumber: 480, side: "D", amountCents: 1000 } },
    },
    select: { id: true, lines: { select: { id: true } } },
  });
  return { id: e.id, lineId: e.lines[0].id };
}

const asset = (extra: Record<string, unknown> = {}) => {
  seq += 1;
  return {
    orgId,
    number: seq,
    name: "A",
    group: "OFFICE",
    method: "LINEAR",
    acquisitionDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
    costCents: 100_000,
    usefulLifeMonths: 36,
    ledgerAccountId: accountId,
    source: "MANUAL",
    createdBy: "t",
    updatedBy: "t",
    ...extra,
  };
};

const event = (extra: Record<string, unknown> = {}) => {
  seq += 1;
  return { orgId, assetId, kind: "DEPRECIATION", year: YEAR, eventDate: new Date(`${YEAR}-12-31T00:00:00.000Z`), amountCents: 100, eventKey: `K${seq}`, createdBy: "t", ...extra };
};

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Auswertung-Schema GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  accountId = (await dbInternal.ledgerAccount.create({ data: { orgId, number: 480, name: "Anlage", kind: "ASSET" }, select: { id: true } })).id;
  const e1 = await entry();
  const e2 = await entry();
  entryId = e1.id;
  lineId = e1.lineId;
  entry2Id = e2.id;
  line2Id = e2.lineId;
  assetId = (await dbInternal.fixedAsset.create({ data: asset({ acquisitionLineId: lineId, source: "LINE" }), select: { id: true } })).id;
});

describe("FixedAsset", () => {
  it("zweite Anlage auf dieselbe Buchungszeile scheitert, ohne Zeile mehrfach erlaubt", async () => {
    await expect(dbInternal.fixedAsset.create({ data: asset({ acquisitionLineId: lineId, source: "LINE" }) })).rejects.toThrow();
    await dbInternal.fixedAsset.create({ data: asset(), select: { id: true } });
    await dbInternal.fixedAsset.create({ data: asset(), select: { id: true } });
    await dbInternal.fixedAsset.create({ data: asset({ acquisitionLineId: line2Id, source: "LINE" }), select: { id: true } });
  });

  it("Nummer je Firma eindeutig", async () => {
    const dup = asset({ number: 9001 });
    await dbInternal.fixedAsset.create({ data: dup, select: { id: true } });
    await expect(dbInternal.fixedAsset.create({ data: { ...dup, name: "B" } })).rejects.toThrow();
  });

  it("zweites Anlagegut mit derselben Eroeffnungsbuchung scheitert", async () => {
    await dbInternal.fixedAsset.create({ data: asset({ openingEntryId: entry2Id, source: "OPENING", openingBookValueCents: 500, openingRemainingMonths: 12 }), select: { id: true } });
    await expect(dbInternal.fixedAsset.create({ data: asset({ openingEntryId: entry2Id, source: "OPENING" }) })).rejects.toThrow();
  });

  it("Konto ist per Restrict geschuetzt", async () => {
    await expect(dbInternal.ledgerAccount.delete({ where: { id: accountId } })).rejects.toThrow();
  });
});

describe("AssetEvent", () => {
  it("doppelter eventKey je Firma scheitert, Betrag int4", async () => {
    const ev = event({ eventKey: "DEPR:a:1:0" });
    await dbInternal.assetEvent.create({ data: ev, select: { id: true } });
    await expect(dbInternal.assetEvent.create({ data: { ...ev } })).rejects.toThrow();
  });

  it("eine Buchung gehoert hoechstens einem Ereignis, Gegenbuchung hoechstens einmal je Ereignis", async () => {
    const first = await dbInternal.assetEvent.create({ data: event({ journalEntryId: entryId }), select: { id: true } });
    await expect(dbInternal.assetEvent.create({ data: event({ journalEntryId: entryId }) })).rejects.toThrow();
    await dbInternal.assetEvent.create({ data: event({ kind: "REVERSAL", reversesEventId: first.id }), select: { id: true } });
    await expect(dbInternal.assetEvent.create({ data: event({ kind: "REVERSAL", reversesEventId: first.id }) })).rejects.toThrow();
  });

  it("mehrere Ereignisse ohne Buchung erlaubt", async () => {
    await dbInternal.assetEvent.create({ data: event({ kind: "CANCEL", year: null }), select: { id: true } });
    await dbInternal.assetEvent.create({ data: event({ kind: "CANCEL", year: null }), select: { id: true } });
  });
});

describe("TaxReportSnapshot und EuerYearDecision", () => {
  const snap = (extra: Record<string, unknown> = {}) => ({
    orgId,
    kind: "USTVA",
    year: YEAR,
    periodKey: "03",
    formVersion: "2026",
    valuesJson: "{}",
    valuesSha256: "a".repeat(64),
    sourceSha256: "b".repeat(64),
    partial: false,
    createdBy: "t",
    ...extra,
  });

  it("corrected Standard false, Berichtigung nur einmal je Vorgaenger", async () => {
    const s1 = await dbInternal.taxReportSnapshot.create({ data: snap(), select: { id: true, corrected: true } });
    expect(s1.corrected).toBe(false);
    await dbInternal.taxReportSnapshot.create({ data: snap({ supersedesId: s1.id, corrected: true }), select: { id: true } });
    await expect(dbInternal.taxReportSnapshot.create({ data: snap({ supersedesId: s1.id, corrected: true }) })).rejects.toThrow();
  });

  it("Widerruf verweist hoechstens einmal auf dieselbe Bestaetigung", async () => {
    const d = (extra: Record<string, unknown> = {}) => ({
      orgId,
      journalEntryId: entryId,
      targetYear: YEAR,
      dueDate: new Date(`${YEAR}-01-05T00:00:00.000Z`),
      decision: "CONFIRMED",
      categoryKey: "MIETE",
      createdBy: "t",
      ...extra,
    });
    const c = await dbInternal.euerYearDecision.create({ data: d(), select: { id: true } });
    await dbInternal.euerYearDecision.create({ data: d({ decision: "REVOKED", refDecisionId: c.id }), select: { id: true } });
    await expect(dbInternal.euerYearDecision.create({ data: d({ decision: "REVOKED", refDecisionId: c.id }) })).rejects.toThrow();
  });
});

describe("neue Spalten", () => {
  it("FiscalYear und AccountingSettings: NULL auf neuen Zeilen", async () => {
    const fy = await dbInternal.fiscalYear.create({ data: { orgId, year: YEAR, taxation: "IST", completeness: "COMPLETE" }, select: { vatPeriod: true, permanentExtension: true, specialPrepaymentCents: true } });
    expect(fy).toEqual({ vatPeriod: null, permanentExtension: null, specialPrepaymentCents: null });
    const st = await dbInternal.accountingSettings.create({ data: { orgId }, select: { zmPeriod: true } });
    expect(st.zmPeriod).toBeNull();
  });
});
