/** Einnahmen ohne eigene Rechnung mit der Steuer des Käuferlands (One-Stop-Shop): Maske, Buchung, Meldung, Schwelle. */
import { describe, expect, it } from "vitest";
import { createIncome, confirmIncome } from "@/domain/income/save";
import { recordIncomePayment } from "@/domain/income/payment";
import { getOssReport } from "@/domain/oss/report";
import { ossThreshold } from "@/domain/reporting/oss";
import { saveOssSettings } from "@/domain/oss/settings";
import { dbInternal } from "@/lib/db";
import type { IncomeSaveInput } from "@/schemas/income";
import { mkPostingOrg } from "../helpers/posting-fixtures";

const YEAR = 2031;
const at = (day: string) => new Date(`${YEAR}-${day}T10:00:00.000Z`);
const sale = (over: Partial<IncomeSaveInput> = {}): IncomeSaveInput => ({
  kind: "MARKETPLACE", issueDate: `${YEAR}-02-03`, buyerName: "Testladen", taxScheme: "REGULAR", buyerCountry: "AT", ossKind: "GOODS", lines: [{ taxRate: 20, netCents: 10_000, taxCents: 2_000 }], ...over,
});
async function booked(orgId: string, over: Partial<IncomeSaveInput> = {}): Promise<string> {
  const { id } = await createIncome(orgId, sale(over), "tester", { now: at("03-01") });
  await confirmIncome(orgId, id, { acknowledgeDuplicate: true }, "tester", { now: at("03-01") });
  return id;
}

describe("Einnahme im One-Stop-Shop", () => {
  it("steht in der Meldung, die Korrektur mindert sie im selben Zeitraum", async () => {
    const o = await mkPostingOrg({ year: YEAR, enabled: false });
    await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "GOODS" }, "tester", at("01-02"));
    const id = await booked(o.orgId);
    await booked(o.orgId, { ossKind: null });
    let r = await getOssReport(o.orgId, { year: YEAR, quarter: 1 }, at("04-05"));
    expect(r?.rows.map((x) => [x.countryCode, x.kind, x.rateBasisPoints, x.netCents, x.taxCents])).toEqual([["AT", "GOODS", 2000, 10_000, 2_000]]);
    // Kein Kundenstamm noetig, weil das Original ein Verkauf ueber einen Shop ist.
    const c = await createIncome(o.orgId, sale({ kind: "CREDIT_NOTE", number: "E1", correctsId: id, issueDate: `${YEAR}-02-20`, lines: [{ taxRate: 20, netCents: 4_000, taxCents: 800 }] }), "tester", { now: at("03-01") });
    await confirmIncome(o.orgId, c.id, { acknowledgeDuplicate: true }, "tester", { now: at("03-01") });
    r = await getOssReport(o.orgId, { year: YEAR, quarter: 1 }, at("04-05"));
    expect(r).toMatchObject({ netCents: 6_000, taxCents: 1_200 });
  });

  it("Korrektur mit anderem Land oder ohne Shop-Original wird abgelehnt", async () => {
    const o = await mkPostingOrg({ year: YEAR, enabled: false });
    const id = await booked(o.orgId);
    const c = await createIncome(o.orgId, sale({ kind: "CREDIT_NOTE", number: "E1", correctsId: id, buyerCountry: "FR" }), "tester", { now: at("03-01") });
    await expect(confirmIncome(o.orgId, c.id, { acknowledgeDuplicate: true }, "tester", { now: at("03-01") })).rejects.toMatchObject({ code: "SCHEME_NOT_ALLOWED" });
    const old = await createIncome(o.orgId, sale({ kind: "INVOICE", number: "ALT-1", customerId: o.customerId, buyerCountry: null, ossKind: null }), "tester", { now: at("03-01") });
    await confirmIncome(o.orgId, old.id, { acknowledgeDuplicate: true }, "tester", { now: at("03-01") });
    const d = await createIncome(o.orgId, sale({ kind: "CREDIT_NOTE", number: "E2", correctsId: old.id, buyerCountry: null, ossKind: null }), "tester", { now: at("03-01") });
    await expect(confirmIncome(o.orgId, d.id, { acknowledgeDuplicate: true }, "tester", { now: at("03-01") })).rejects.toMatchObject({ code: "FIELD_MISSING" });
  });

  it("nur für Privatkunden in einem anderen EU-Land mit Steuer", async () => {
    const o = await mkPostingOrg({ year: YEAR, enabled: false });
    for (const over of [{ buyerCountry: "DE" }, { buyerCountry: "CH" }, { buyerCountry: null }, { buyerVatId: "ATU12345678" }, { taxScheme: "AUSFUHR" as const }]) {
      await expect(createIncome(o.orgId, sale(over), "tester")).rejects.toMatchObject({ code: "OSS_COUNTRY" });
    }
  });

  it("bucht auf die Konten des One-Stop-Shops und die Zahlung des Shops auf Geldtransit", async () => {
    const o = await mkPostingOrg({ year: YEAR });
    await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "GOODS" }, "tester", at("01-02"));
    const id = await booked(o.orgId);
    await recordIncomePayment(o.orgId, id, { amountCents: 12_000, paidAt: `${YEAR}-02-03`, method: "ONLINE" }, "tester", { now: at("03-01") });
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: { in: ["INCOME", "INCOME_PAYMENT"] } }, select: { origin: true, lines: { select: { accountNumber: true, side: true, amountCents: true } } }, orderBy: { origin: "asc" } });
    const keys = new Map((await dbInternal.ledgerAccount.findMany({ where: { orgId: o.orgId, systemKey: { not: null } }, select: { number: true, systemKey: true } })).map((a) => [a.number, a.systemKey]));
    const flat = entries.map((e) => [e.origin, ...e.lines.map((l) => `${l.side} ${keys.get(l.accountNumber)} ${l.amountCents}`).sort()]);
    expect(flat).toEqual([
      ["INCOME", "C OSS_REVENUE_GOODS 10000", "C OSS_TAX_GOODS 2000", "D RECEIVABLES 12000"],
      ["INCOME_PAYMENT", "C RECEIVABLES 12000", "D TRANSIT 12000"],
    ]);
  });

  it("ohne eingestellten One-Stop-Shop wird nicht gebucht, sondern geklärt", async () => {
    const o = await mkPostingOrg({ year: YEAR });
    const id = await booked(o.orgId);
    expect(await dbInternal.postingTask.findFirst({ where: { orgId: o.orgId, originId: id }, select: { status: true, reasonCode: true } })).toEqual({ status: "BLOCKED", reasonCode: "OSS_NOT_SET" });
  });

  it("zählt zur Schwelle für Verkäufe ins EU-Ausland, auch mit deutscher Steuer", async () => {
    const o = await mkPostingOrg({ year: YEAR, enabled: false });
    await booked(o.orgId, { ossKind: null, lines: [{ taxRate: 19, netCents: 900_000, taxCents: 171_000 }] });
    const t = await ossThreshold(o.orgId, YEAR, at("03-01"));
    expect(t).toMatchObject({ level: "WARN", current: { netEurCents: 900_000, documentCount: 1, byCountry: [{ countryCode: "AT", netEurCents: 900_000 }] } });
  });
});
