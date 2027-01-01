/** OSS-Meldung je Quartal aus den Rechnungen, ohne eingeschaltete Buchhaltung. Testjahr 2031. */
import { beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { dashboardTodo } from "@/domain/dashboard/todo";
import { financeOverview } from "@/domain/reporting/finance-overview";
import { ossThreshold } from "@/domain/reporting/oss";
import { yearEndChecklist } from "@/domain/year-end/checklist";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { ossOverviewCsv, ossPortalBlock, ossPortalCsv } from "@/domain/oss/csv";
import { getOssReport, openOssReturns, type OssReport } from "@/domain/oss/report";
import { markOssReturn, reopenOssReturn } from "@/domain/oss/returns";
import { decideOssInvoices, saveOssSettings } from "@/domain/oss/settings";
import { allowEuRates, ossInvoice } from "../helpers/oss-fixtures";
import { mkPostingInvoice, mkPostingOrg, pay, type PostingTestOrg } from "../helpers/posting-fixtures";

const YEAR = 2031;
const at = (day: string, year = YEAR) => new Date(`${year}-${day}T10:00:00.000Z`);

let o: PostingTestOrg;
beforeEach(async () => {
  o = await mkPostingOrg({ year: YEAR, enabled: false });
  await allowEuRates(o.orgId);
  await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "SERVICE" }, "tester", at("01-02"));
});

const report = async (quarter: number, now: Date): Promise<OssReport> => {
  const r = await getOssReport(o.orgId, { year: YEAR, quarter }, now);
  if (!r) throw new Error("keine Meldung");
  return r;
};
const mark = async (quarter: number, now: Date) => markOssReturn(o.orgId, { year: YEAR, quarter }, (await report(quarter, now)).valuesSha256, "tester", now);
const credit = (id: string, netCents: number, taxRate: number, now: Date) =>
  createPartialCreditNote(id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: netCents, taxRate, taxCategory: "S" }] }, { orgId: o.orgId, now, actor: "tester" });

describe("Umsätze des Quartals", () => {
  it("je Land, Art und Satz; deutsche Kunden und Firmen zählen nicht; Gutschrift im selben Quartal wird abgezogen", async () => {
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await ossInvoice(o, "BE", 21, at("02-04"), { ossCategory: "GOODS_DISTANCE", netCents: 5000 });
    await ossInvoice(o, "FI", 25.5, at("03-31"));
    await ossInvoice(o, "CY", 19, at("03-01"));
    await ossInvoice(o, "FR", 7, at("03-01"));
    await ossInvoice(o, "FR", 20, at("04-01"));
    await mkPostingInvoice(o, at("02-02"));
    await credit(be.id, 2000, 21, at("03-10"));
    const r = await report(1, at("04-05"));
    expect(r.rows.map((x) => [x.countryCode, x.kind, x.rateBasisPoints, x.rateType, x.netCents, x.taxCents])).toEqual([
      ["BE", "SERVICE", 2100, "STANDARD", 8000, 1680],
      ["BE", "GOODS", 2100, "STANDARD", 5000, 1050],
      ["CY", "SERVICE", 1900, "STANDARD", 10000, 1900],
      ["FI", "SERVICE", 2550, "STANDARD", 10000, 2550],
    ]);
    expect(r).toMatchObject({ dueOn: `${YEAR}-04-30`, ended: true, nil: false, netCents: 33000, taxCents: 7180, payableCents: 7180, corrections: [], submission: null });
    // 7 % in Frankreich: offen, bis jemand antwortet.
    expect(r.undecided).toMatchObject([{ countryCode: "FR", rateBasisPoints: 700 }]);
    await decideOssInvoices(o.orgId, { invoiceIds: r.undecided.map((u) => u.id), decision: "DOMESTIC" }, "tester", at("04-05"));
    expect((await report(1, at("04-05"))).undecided).toEqual([]);
  });

  it("Skonto mindert den Umsatz", async () => {
    const be = await ossInvoice(o, "BE", 21, at("02-03"), { skonto: true });
    await pay(o, be.id, 11858, at("02-05"), { applySkonto: true });
    expect(await report(1, at("04-05"))).toMatchObject({ netCents: 9800, taxCents: 2058 });
  });

  it("ohne Umsätze ist eine Nullmeldung nötig; vor dem Beginn und ohne Einstellung gibt es keine Meldung", async () => {
    const r = await report(1, at("04-05"));
    expect(r.nil).toBe(true);
    expect(r.notices.map((n) => n.code)).toEqual(["NIL_RETURN"]);
    expect(ossPortalBlock(r)).toContain("Nullmeldung");
    expect(await getOssReport(o.orgId, { year: YEAR - 1, quarter: 4 }, at("04-05"))).toBeNull();
    await saveOssSettings(o.orgId, { since: null, defaultKind: "SERVICE" }, "tester", at("04-05"));
    expect(await getOssReport(o.orgId, { year: YEAR, quarter: 1 }, at("04-05"))).toBeNull();
  });
});

describe("Berichtigungen", () => {
  it("Gutschrift nach der Abgabe steht im nächsten Quartal getrennt je Zeitraum und Land, die alte Meldung bleibt gleich", async () => {
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await ossInvoice(o, "FI", 25.5, at("02-03"));
    await mark(1, at("04-05"));
    await cancelInvoice(be.id, { orgId: o.orgId, now: at("04-20") });
    await ossInvoice(o, "FI", 25.5, at("05-02"));
    // Der Zeitpunkt der Erfassung zählt, nicht nur das Belegdatum.
    const first = await report(1, at("07-02"));
    expect(first).toMatchObject({ taxCents: 4650, submission: { changed: false, by: "tester" } });
    const second = await report(2, at("07-02"));
    expect(second.rows).toMatchObject([{ countryCode: "FI", taxCents: 2550 }]);
    expect(second.corrections).toEqual([{ year: YEAR, quarter: 1, countryCode: "BE", beforeTaxCents: 2100, afterTaxCents: 0, diffTaxCents: -2100 }]);
    // Guthaben eines Landes mindert die Zahlung nicht.
    expect(second.payableCents).toBe(2550);
    expect(second.notices.map((n) => n.code)).toContain("REFUND");
    expect(ossPortalCsv(second).split("\n")).toEqual(["#v2.0", "1,BE", "1,FI", "2,FI,STANDARD,25.50,100.00,25.50", `6,BE,${YEAR},1,21.00,0.00`]);
  });

  it("zwei Berichtigungen desselben Zeitraums bauen aufeinander auf", async () => {
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await mark(1, at("04-05"));
    await credit(be.id, 2000, 21, at("05-02"));
    await mark(2, at("07-02"));
    await credit(be.id, 1000, 21, at("08-02"));
    expect((await report(2, at("10-02"))).corrections).toMatchObject([{ beforeTaxCents: 2100, afterTaxCents: 1680 }]);
    expect((await report(3, at("10-02"))).corrections).toMatchObject([{ quarter: 1, beforeTaxCents: 1680, afterTaxCents: 1470 }]);
  });

  it("bis zur Frist gehört eine Gutschrift noch in die offene Meldung, danach in die nächste", async () => {
    const a = await ossInvoice(o, "BE", 21, at("02-03"));
    const b = await ossInvoice(o, "BE", 21, at("02-03"));
    await cancelInvoice(a.id, { orgId: o.orgId, now: at("04-30") });
    await cancelInvoice(b.id, { orgId: o.orgId, now: at("05-02") });
    expect((await report(1, at("07-02"))).taxCents).toBe(2100);
    expect((await report(2, at("07-02"))).corrections).toMatchObject([{ beforeTaxCents: 2100, afterTaxCents: 0 }]);
  });
});

describe("Abgeben", () => {
  it("markiert nur abgelaufene, geprüfte und unveränderte Meldungen; nur die jüngste Markierung geht zurück", async () => {
    await ossInvoice(o, "BE", 21, at("02-03"));
    await expect(mark(1, at("03-05"))).rejects.toThrow(/läuft noch/);
    await expect(markOssReturn(o.orgId, { year: YEAR, quarter: 1 }, "0".repeat(64), "tester", at("04-05"))).rejects.toThrow(/Zahlen haben sich/);
    await mark(1, at("04-05"));
    await expect(mark(1, at("04-05"))).rejects.toThrow(/schon/);
    await expect(saveOssSettings(o.orgId, { since: `${YEAR}-02-01`, defaultKind: "SERVICE" }, "tester", at("04-06"))).rejects.toThrow(/nicht mehr ändern/);
    await mark(2, at("07-02"));
    await expect(reopenOssReturn(o.orgId, { year: YEAR, quarter: 1 }, "tester", at("07-03"))).rejects.toThrow(/spätere/);
    await reopenOssReturn(o.orgId, { year: YEAR, quarter: 2 }, "tester", at("07-03"));
    expect(await openOssReturns(o.orgId, at("07-03"))).toEqual([{ year: YEAR, quarter: 2, due: `${YEAR}-07-31`, overdue: false }]);
  });

  it("offene Rechnungen verhindern das Markieren und die Datei", async () => {
    await ossInvoice(o, "AT", 19, at("02-03"));
    await expect(mark(1, at("04-05"))).rejects.toThrow(/bestätige zuerst/);
    expect(ossPortalBlock(await report(1, at("04-05")))).toContain("bestätige");
  });

  it("steht auf der Startseite, auch ohne Buchhaltung, und verschwindet nach der Abgabe", async () => {
    expect((await dashboardTodo(o.orgId, at("03-20"))).map((t) => t.key)).not.toContain("OSS_RETURN");
    expect((await dashboardTodo(o.orgId, at("04-20")))[0]).toMatchObject({ key: "OSS_RETURN", count: 1, oss: { year: YEAR, quarter: 1, due: `${YEAR}-04-30`, overdue: false } });
    expect((await dashboardTodo(o.orgId, at("05-02")))[0]).toMatchObject({ key: "OSS_RETURN", oss: { overdue: true } });
    await mark(1, at("05-02"));
    expect((await dashboardTodo(o.orgId, at("05-02"))).map((t) => t.key)).not.toContain("OSS_RETURN");
  });

  it("Finanzübersicht rechnet die Steuer anderer Länder nicht zur deutschen Umsatzsteuer", async () => {
    await mkPostingInvoice(o, at("02-02"));
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await pay(o, be.id, be.grossCents, at("02-10"));
    for (const [basis, cents] of [["SOLL", 1900], ["IST", 0]] as const) {
      const f = await financeOverview(o.orgId, { year: YEAR, basis }, at("04-05"));
      expect(f.totals).toMatchObject({ outputVatCents: cents, incomeNetCents: 10000 });
    }
  });

  it("Jahreswechsel: offene Meldungen, auch ohne Buchhaltung; ohne One-Stop-Shop kein Punkt", async () => {
    const item = async () => (await yearEndChecklist(o.orgId, YEAR, at("01-05", YEAR + 1))).items.find((i) => i.key === "OSS_RETURNS");
    expect(await item()).toMatchObject({ state: "OPEN", count: 4, oss: { quarter: 1, overdue: true } });
    await saveOssSettings(o.orgId, { since: null, defaultKind: "SERVICE" }, "tester", at("04-05"));
    expect(await item()).toBeUndefined();
  });

  it("die Schwelle warnt nicht mehr, sobald der One-Stop-Shop läuft", async () => {
    expect((await ossThreshold(o.orgId, YEAR, at("01-02"))).ossSince).toBe(`${YEAR}-01-01`);
    expect((await ossThreshold(o.orgId, YEAR - 1, at("12-31", YEAR - 1))).ossSince).toBeNull();
  });

  it("Übersicht als CSV mit deutschen Zahlen", async () => {
    await ossInvoice(o, "FI", 25.5, at("02-03"));
    const csv = ossOverviewCsv(await report(1, at("04-05")));
    expect(csv).toContain(`Umsatz;Finnland;${YEAR} Q1;Dienstleistungen;25,5 %;100,00;25,50`);
    expect(csv).toContain(`Zu zahlen;;${YEAR} Q1;;;;25,50`);
  });

  it("fremde Firmen sehen und entscheiden nichts", async () => {
    const other = await mkPostingOrg({ year: YEAR, enabled: false });
    const inv = await ossInvoice(o, "AT", 19, at("02-03"));
    await expect(decideOssInvoices(other.orgId, { invoiceIds: [inv.id], decision: "DOMESTIC" }, "tester")).rejects.toThrow(/nicht gefunden/);
    expect(await dbInternal.ossInvoiceDecision.count({ where: { invoiceId: inv.id } })).toBe(0);
  });
});
