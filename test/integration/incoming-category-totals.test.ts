/** Belegliste: Summen je Kategorie aus den Buchungen und Zeitraum mit nur einer Grenze. Testjahr 2475, erfundene Werte. */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { bookedCategoryTotals } from "@/domain/incoming/category-totals";
import { incomingReportFilter } from "@/domain/incoming/report-filter";
import { bookedIncomingFixture, mkIncoming } from "../helpers/accounting-incoming";
import { mkBankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2475;
let eigene: string;
let fremde: string;
const line = (categoryKey: string, netCents: number) => ({ categoryKey, netCents, taxCode: "VST19" as const });
const day = (month: number) => new Date(Date.UTC(YEAR, month - 1, 10, 10));
const byKey = async (orgId: string, where = {}) => (await bookedCategoryTotals(orgId, where)).map((t) => [t.key, t.cents]);

beforeAll(async () => {
  eigene = (await mkBankAccountingOrg({ year: YEAR, name: "Summen Test" })).orgId;
  fremde = (await mkBankAccountingOrg({ year: YEAR, name: "Summen Fremd" })).orgId;
  const base = { year: YEAR, mode: "OPEN" as const };
  await bookedIncomingFixture({ ...base, orgId: eigene, issueDate: day(2), lines: [line("BUEROBEDARF", 10_000), line("MIETE", 40_000)] });
  await bookedIncomingFixture({ ...base, orgId: eigene, issueDate: day(4), lines: [line("BUEROBEDARF", 5_000)] });
  await bookedIncomingFixture({ ...base, orgId: eigene, issueDate: day(4), docType: "CREDIT_NOTE", lines: [line("BUEROBEDARF", 2_000)] });
  await bookedIncomingFixture({ ...base, orgId: fremde, lines: [line("BUEROBEDARF", 99_000)] });
  await mkIncoming(eigene, { issueDate: day(4), grossCents: 70_000 });
}, 120_000);

describe("bookedCategoryTotals", () => {
  it("summiert netto je Kategorie, größte zuerst; Gutschriften mindern, Fremdes und Ungebuchtes fehlt", async () => {
    expect(await byKey(eigene)).toEqual([["MIETE", 40_000], ["BUEROBEDARF", 13_000]]);
    expect((await bookedCategoryTotals(eigene))[1]!.name).toBe("Bürobedarf");
  });

  it("folgt der Bedingung an die Belege", async () => {
    const until = await incomingReportFilter(eigene, { bis: `${YEAR}-03-01` });
    expect(await byKey(eigene, until!.where)).toEqual([["MIETE", 40_000], ["BUEROBEDARF", 10_000]]);
    expect(await byKey(eigene, { id: "gibt-es-nicht" })).toEqual([]);
  });
});

describe("incomingReportFilter mit nur einer Grenze", () => {
  it("ab und bis, auch für von Hand eingetragene Daten", async () => {
    const orgId = (await dbInternal.organization.create({ data: { legalName: "Zeitraum Test", addressLine1: "Musterweg 1", postalCode: "12345", city: "Musterstadt" } })).id;
    const read = await mkIncoming(orgId, { issueDate: new Date("2031-02-10T10:00:00.000Z"), grossCents: 100 });
    const manual = await mkIncoming(orgId, { issueDate: null, grossCents: 100, manualJson: JSON.stringify({ issueDate: "2031-06-05" }) });
    const ids = async (where: object) => (await dbInternal.incomingInvoice.findMany({ where: { AND: [{ orgId }, where] }, select: { id: true } })).map((r) => r.id);
    const from = await incomingReportFilter(orgId, { von: "2031-06-01" });
    expect([from!.params, await ids(from!.where)]).toEqual([{ von: "2031-06-01" }, [manual]]);
    expect(from!.label).toContain("ab 01.06.2031");
    const to = await incomingReportFilter(orgId, { bis: "2031-06-01" });
    expect([to!.params, await ids(to!.where)]).toEqual([{ bis: "2031-06-01" }, [read]]);
    expect(await incomingReportFilter(orgId, { von: "2031-06-01", bis: "2031-01-01" })).toBeNull();
    expect(await incomingReportFilter(orgId, { von: "gestern" })).toBeNull();
  });
});
