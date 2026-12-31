import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { expenseGroup, incomeGroup } from "@/domain/planning/groups";
import { planCents } from "@/domain/planning/input";
import { endedMonths, loadPlan, planCompare, planCsv, planFromPriorYear, planYears, savePlan, spreadYear } from "@/domain/planning/plan";
import { mkIncoming } from "../helpers/accounting-incoming";
import { bookJournal, bookSale19, depreciation, incomingOpen, mkReportOrg } from "../helpers/accounting-report";

const NOW = new Date("2041-08-15T10:00:00.000Z");
let orgId: string;
let otherId: string;
let customerId: string;
let n = 0;

const org = async (legalName: string): Promise<string> => (await dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
async function invoice(day: string, net: number, over: Record<string, unknown> = {}): Promise<void> {
  await dbInternal.invoice.create({ data: { orgId, customerId, number: `PL-${++n}`, status: "SENT", issueDate: new Date(day), netTotalCents: net, taxTotalCents: 0, grossTotalCents: net, ...over } as never, select: { id: true } });
}

beforeAll(async () => {
  orgId = await org("Plan Test");
  otherId = await org("Plan Fremd");
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde Muster", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" } as never, select: { id: true } })).id;
});
afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Eingabe und Gruppen", () => {
  it("liest Beträge und verteilt einen Jahresbetrag ohne Rest", () => {
    expect(["", "12.000", "1.234,56", "500", "-5", "abc"].map(planCents)).toEqual([0, 1_200_000, 123_456, 50_000, null, null]);
    expect(spreadYear(100)).toHaveLength(12);
    expect(spreadYear(100).reduce((a, b) => a + b, 0)).toBe(100);
    expect(endedMonths(2041, NOW)).toBe(7);
    expect([endedMonths(2040, NOW), endedMonths(2042, NOW)]).toEqual([12, 0]);
  });
  it("sortiert Kategorien und Konten in Gruppen", () => {
    const acc = (number: number, euerKey: string | null = null) => ({ number, name: "x", euerKey });
    expect(expenseGroup({ categoryKey: "MIETE", account: null })).toBe("ROOMS");
    expect(expenseGroup({ categoryKey: null, account: null })).toBe("UNSORTED");
    expect(expenseGroup({ categoryKey: null, account: acc(4120) })).toBe("WAGES");
    expect(expenseGroup({ categoryKey: null, account: acc(4830, "BA_AFA_BEWEGLICH") })).toBe("DEPRECIATION");
    expect(expenseGroup({ categoryKey: "EIGENE_KATEGORIE", account: acc(4999) })).toBe("OTHER");
    expect(incomeGroup({ categoryKey: null, account: null })).toBe("SALES");
    expect(incomeGroup({ categoryKey: "ZINSERTRAG", account: acc(2650) })).toBe("OTHER_INCOME");
  });
});

describe("Plan ohne Buchhaltung", () => {
  it("speichert, ersetzt und trennt nach Firma und Jahr", async () => {
    await savePlan(orgId, 2041, [{ groupKey: "SALES", mode: "YEARLY", yearCents: 120_000 }, { groupKey: "ROOMS", mode: "MONTHLY", months: [500, ...new Array<number>(11).fill(100)] }, { groupKey: "BANK", mode: "YEARLY", yearCents: 0 }], "test", NOW);
    await savePlan(otherId, 2041, [{ groupKey: "SALES", mode: "YEARLY", yearCents: 999 }], "test", NOW);
    expect(await loadPlan(orgId, 2041)).toEqual([{ groupKey: "SALES", mode: "YEARLY", months: new Array(12).fill(10_000) }, { groupKey: "ROOMS", mode: "MONTHLY", months: [500, ...new Array(11).fill(100)] }]);
    await savePlan(orgId, 2041, [{ groupKey: "SALES", mode: "YEARLY", yearCents: 240_000 }], "test", NOW);
    expect((await loadPlan(orgId, 2041)).map((l) => l.months[0])).toEqual([20_000]);
    expect((await loadPlan(otherId, 2041))[0].months.reduce((a, b) => a + b, 0)).toBe(999);
    expect(await loadPlan(orgId, 2042)).toEqual([]);
    expect(await planYears(orgId, NOW)).toEqual([2040, 2041, 2042]);
    await expect(savePlan(orgId, 2041, [{ groupKey: "SALES", mode: "YEARLY", yearCents: 1 }, { groupKey: "SALES", mode: "YEARLY", yearCents: 2 }], "test", NOW)).rejects.toThrow("nur einmal");
    await expect(savePlan(orgId, 2041, [{ groupKey: "SALES", mode: "YEARLY", yearCents: -1 }], "test", NOW)).rejects.toThrow();
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "FINANCE_PLAN" } })).toBe(2);
  });

  it("vergleicht mit Rechnungen und Belegen bis zum letzten vollen Monat und sagt, woher die Werte sind", async () => {
    await invoice("2041-01-10T00:00:00Z", 15_000);
    await invoice("2041-08-10T00:00:00Z", 7_000);
    await invoice("2041-02-10T00:00:00Z", 1_000, { currency: "CHF" });
    await mkIncoming(orgId, { issueDate: new Date("2041-02-03T00:00:00Z"), grossCents: 1_190, taxCents: 190 });
    const c = await planCompare(orgId, 2041, NOW);
    expect(c).toMatchObject({ hasPlan: true, through: 7, throughRunning: false, source: { fromLedger: false, fromDocuments: true, withoutRate: 1 } });
    expect(c.totals.INCOME).toEqual({ planCents: 140_000, actualCents: 15_000, planYearCents: 240_000 });
    expect(c.totals.EXPENSE).toEqual({ planCents: 0, actualCents: 1_000, planYearCents: 0 });
    expect(c.rows.map((r) => r.groupKey)).toEqual(["SALES", "UNSORTED"]);
    expect(planCsv(c)).toContain("Einnahmen;Verkäufe;01.2041;200,00;150,00;-50,00");
    expect(await planCompare(orgId, 2041, new Date("2041-01-20T00:00:00Z"))).toMatchObject({ through: 1, throughRunning: true });
    expect((await planCompare(orgId, 2042, NOW)).through).toBe(0);
  });

  it("füllt das nächste Jahr aus dem Vorjahr und nimmt für fehlende Monate den Durchschnitt", async () => {
    // Januar bis Juli: 150 € Umsatz, Durchschnitt 21,43 €; August läuft noch und zählt nicht.
    const lines = await planFromPriorYear(orgId, 2042, { INCOME: 100, EXPENSE: -500 }, NOW);
    const sales = lines.find((l) => l.groupKey === "SALES");
    expect(sales).toMatchObject({ mode: "MONTHLY" });
    expect(sales?.mode === "MONTHLY" && sales.months).toEqual([16_500, 0, 0, 0, 0, 0, 0, 2_357, 2_357, 2_357, 2_357, 2_357]);
    const unsorted = lines.find((l) => l.groupKey === "UNSORTED");
    expect(unsorted?.mode === "MONTHLY" && unsorted.months[1]).toBe(500);
    await expect(planFromPriorYear(orgId, 2045, { INCOME: 0, EXPENSE: 0 }, NOW)).rejects.toThrow("noch keine Werte");
  });
});

describe("Ist aus der Buchhaltung", () => {
  it("nimmt Buchungen nach Belegdatum, ohne stornierte, und ergänzt Ungebuchtes", async () => {
    const o = await mkReportOrg({ year: 2041, name: "Plan Buchhaltung", now: NOW });
    await bookSale19(o, "2041-03-01", 50_000);
    await incomingOpen(o, "2041-04-02", [{ categoryKey: "MIETE", netCents: 80_000, taxCode: "VST19" }]);
    await depreciation(o, "2041-05-31", 9_000);
    await mkIncoming(o.orgId, { issueDate: new Date("2041-06-03T00:00:00Z"), grossCents: 300 });
    await bookJournal(o, "2041-06-05", [{ accountNumber: 4930, side: "D", amountCents: 700, taxCode: null }, { accountNumber: 1200, side: "C", amountCents: 700, taxCode: null }] as never);
    const c = await planCompare(o.orgId, 2041, NOW);
    expect(c.source).toMatchObject({ fromLedger: true, fromDocuments: true });
    const at = (key: string, month: number) => c.rows.find((r) => r.groupKey === key)?.actual[month - 1];
    expect([at("SALES", 3), at("ROOMS", 4), at("DEPRECIATION", 5), at("UNSORTED", 6), at("OFFICE", 6)]).toEqual([50_000, 80_000, 9_000, 300, 700]);
  });
});
