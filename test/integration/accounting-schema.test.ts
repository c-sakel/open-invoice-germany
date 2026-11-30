/**
 * Buchhaltungskern — Schema (SQLite): Standardwerte, Eindeutigkeiten, Fremdschluessel. Testjahr 2420.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";

let orgId = "";
let accId = "";

function entryData(seq: number, originKey: string, extra: Record<string, unknown> = {}) {
  return {
    orgId,
    fiscalYear: 2420,
    seq,
    documentDate: new Date("2420-01-01T00:00:00.000Z"),
    bookingDate: new Date("2420-01-01T00:00:00.000Z"),
    text: "t",
    origin: "IMPORT",
    originKey,
    contentSha256: "c".repeat(64),
    actor: "tester",
    ...extra,
  };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Schema GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const acc = await dbInternal.ledgerAccount.create({ data: { orgId, number: 1200, name: "Bank", kind: "MONEY" }, select: { id: true } });
  accId = acc.id;
});

describe("Buchhaltungsschema", () => {
  it("AccountingSettings: Standardwerte", async () => {
    const s = await dbInternal.accountingSettings.create({ data: { orgId } });
    expect(s.enabled).toBe(false);
    expect(s.chart).toBeNull();
    expect(s.vatPeriod).toBe("QUARTER");
    expect(s.permanentExtension).toBe(false);
    expect(s.creditorMode).toBe("COLLECTIVE");
    await expect(dbInternal.accountingSettings.create({ data: { orgId } })).rejects.toThrow();
  });

  it("FiscalYear: zweites gleiches Jahr scheitert", async () => {
    await dbInternal.fiscalYear.create({ data: { orgId, year: 2420, taxation: "SOLL", completeness: "COMPLETE" } });
    await expect(dbInternal.fiscalYear.create({ data: { orgId, year: 2420, taxation: "IST", completeness: "PARTIAL" } })).rejects.toThrow();
  });

  it("JournalEntry: doppelter originKey und doppelte Gegenbuchung scheitern", async () => {
    const first = await dbInternal.journalEntry.create({ data: entryData(1, "K-1"), select: { id: true } });
    await expect(dbInternal.journalEntry.create({ data: entryData(2, "K-1") })).rejects.toThrow();
    await dbInternal.journalEntry.create({ data: entryData(2, "K-2", { reversesEntryId: first.id, origin: "IMPORT" }) });
    await expect(dbInternal.journalEntry.create({ data: entryData(3, "K-3", { reversesEntryId: first.id }) })).rejects.toThrow();
    await expect(dbInternal.journalEntry.create({ data: entryData(2, "K-4") })).rejects.toThrow(); // seq je Jahr eindeutig
  });

  it("JournalLine: Fremdschluessel auf fehlendes Konto scheitert, Standardwerte", async () => {
    const e = await dbInternal.journalEntry.create({ data: entryData(10, "K-10"), select: { id: true } });
    await expect(
      dbInternal.journalLine.create({
        data: { orgId, entryId: e.id, lineNo: 1, ledgerAccountId: "gibt-es-nicht", accountNumber: 1, side: "D", amountCents: 1 },
      }),
    ).rejects.toThrow();
    const line = await dbInternal.journalLine.create({
      data: { orgId, entryId: e.id, lineNo: 1, ledgerAccountId: accId, accountNumber: 1200, side: "D", amountCents: 1 },
    });
    expect(line.deductibleBasisPoints).toBe(10000);
    expect(line.vatBaseCents).toBeNull();
    await expect(
      dbInternal.journalLine.create({
        data: { orgId, entryId: e.id, lineNo: 1, ledgerAccountId: accId, accountNumber: 1200, side: "C", amountCents: 1 },
      }),
    ).rejects.toThrow();
  });

  it("LedgerAccount/PostingTask: Eindeutigkeiten", async () => {
    await expect(dbInternal.ledgerAccount.create({ data: { orgId, number: 1200, name: "Doppelt", kind: "MONEY" } })).rejects.toThrow();
    await dbInternal.postingTask.create({ data: { orgId, origin: "INVOICE", originId: "i1", createdBy: "t" } });
    await expect(dbInternal.postingTask.create({ data: { orgId, origin: "INVOICE", originId: "i1", createdBy: "t" } })).rejects.toThrow();
    const t = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId, originId: "i1" } });
    expect(t.status).toBe("PENDING");
    expect(t.attempts).toBe(0);
  });
});
