/**
 * Skonto mindert die Anschaffungskosten eines Anlageguts: vor und nach dem Anlegen, nach dem AfA-Lauf, im Folgejahr, nach dem
 * Abgang und mit Gegenbuchung der Zahlung. Immer gilt: Buchwert im Verzeichnis = Saldo des Anlagekontos.
 * Dazu Gutschrift des Lieferanten (nur Hinweis). Testjahre 2484/2485, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { previewDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { getAsset, listAssetCandidates } from "@/domain/accounting/asset/read";
import { assetRegister } from "@/domain/accounting/asset/register";
import { recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { bookedIncomingFixture } from "../helpers/accounting-incoming";
import { atOf, incomingOpen, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { linesOf } from "../helpers/bank-accounting";

const Y = 2484;
const FORM = 2026;
const NOW = new Date(`${Y + 2}-02-01T10:00:00.000Z`);
const opts = { now: NOW };
const key = () => randomUUID();

let o: ReportTestOrg;
beforeAll(async () => {
  o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Anlagen Skonto" });
});

const asset = (netCents: number): AllocationLineInput => ({ categoryKey: "ANLAGE_BUEROEINRICHTUNG", netCents, taxCode: "VST19" });

async function buy(org: ReportTestOrg, day: string, ...net: number[]) {
  const inc = await incomingOpen(org, day, net.map(asset));
  const lines = await dbInternal.journalLine.findMany({ where: { entryId: inc.entryId, accountNumber: 420 }, orderBy: { lineNo: "asc" }, select: { id: true } });
  return { ...inc, lineIds: lines.map((l) => l.id) };
}
const pay = (org: ReportTestOrg, inc: { incomingId: string; grossCents: number }, day: string, permille: number) => {
  const skontoCents = Math.round((inc.grossCents * permille) / 1000);
  return recordIncomingPayment(org.orgId, inc.incomingId, { amountCents: inc.grossCents - skontoCents, skontoCents, paidAt: day, moneyAccountNumber: 1890, idempotencyKey: key() }, "tester", opts);
};
const create = async (org: ReportTestOrg, lineId: string, method: "LINEAR" | "GWG" | "POOL", usefulLifeMonths?: number) =>
  (await createFixedAsset(org.orgId, { source: "LINE", acquisitionLineId: lineId, name: "Gerät Muster", group: "OFFICE", method, ...(usefulLifeMonths ? { usefulLifeMonths } : {}), idempotencyKey: key() }, "tester", opts)).asset;
async function run(org: ReportTestOrg, year: number) {
  const p = await previewDepreciation(org.orgId, year, opts);
  const r = await runDepreciation(org.orgId, { year, previewHash: p.previewHash, idempotencyKey: key() }, "tester", opts);
  return r.events.map((e) => e.amountCents);
}
const balance = async (org: ReportTestOrg, account = 420) => {
  const rows = await dbInternal.journalLine.findMany({ where: { orgId: org.orgId, accountNumber: account }, select: { side: true, amountCents: true } });
  return rows.reduce((s, l) => s + (l.side === "D" ? l.amountCents : -l.amountCents), 0);
};
/** Buchwerte aller Güter = Saldo des Anlagekontos, im Verzeichnis und in den Gruppensummen. */
async function matches(org: ReportTestOrg, year: number) {
  const register = await assetRegister(org.orgId, year, { formYear: FORM });
  const account = (await getAccountBalances(org.orgId, year)).rows.find((r) => r.accountNumber === 420)?.balanceCents ?? 0;
  expect(register.assets.reduce((s, a) => s + a.bookValueEndCents, 0)).toBe(account);
  return register;
}

describe("Skonto vor dem Lauf", () => {
  it("vor und nach dem Anlegen gleich: 1.000,00 mit 2 % ergibt 980,00", async () => {
    const before = await buy(o, `${Y}-01-10`, 100_000);
    await pay(o, before, `${Y}-01-15`, 20);
    expect((await listAssetCandidates(o.orgId)).find((c) => c.lineId === before.lineIds[0])?.amountCents).toBe(98_000);
    const a = await create(o, before.lineIds[0], "LINEAR", 12);
    const after = await buy(o, `${Y}-01-10`, 100_000);
    const b = await create(o, after.lineIds[0], "LINEAR", 12);
    expect(b.costCents).toBe(100_000);
    await pay(o, after, `${Y}-01-15`, 20);
    for (const id of [a.id, b.id]) expect(await getAsset(o.orgId, id, opts)).toMatchObject({ costCents: 98_000, bookValueCents: 98_000, plan: [{ year: Y, plannedCents: 98_000 }] });
  });

  it("810,00 mit 3 % Skonto ist geringwertig (785,70), ohne Skonto nicht", async () => {
    const inc = await buy(o, `${Y}-02-10`, 81_000);
    await expect(create(o, inc.lineIds[0], "GWG")).rejects.toMatchObject({ code: "ASSET_LIMIT" });
    await pay(o, inc, `${Y}-02-15`, 30);
    expect((await create(o, inc.lineIds[0], "GWG")).costCents).toBe(78_570);
  });

  it("zwei gleiche Zeilen eines Belegs teilen das Skonto nach Betrag; der Lauf bucht die geminderten Beträge", async () => {
    const inc = await buy(o, `${Y}-03-10`, 60_000, 30_000);
    await pay(o, inc, `${Y}-03-15`, 20);
    const costs = [];
    for (const id of inc.lineIds) costs.push((await create(o, id, "GWG")).costCents);
    expect(costs).toEqual([58_800, 29_400]);
    expect(await run(o, Y)).toEqual([98_000, 98_000, 78_570, 58_800, 29_400]);
    expect(await balance(o)).toBe(0);
    const register = await matches(o, Y);
    expect(register.gwg.map((g) => g.costCents)).toEqual([78_570, 58_800, 29_400]);
  });
});

describe("Skonto nach dem Lauf", () => {
  it("im selben Jahr: ein weiterer Lauf bucht den Unterschied, die EÜR zeigt 932,96 Ausgaben", async () => {
    const x = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Anlagen Skonto spät" });
    const inc = await buy(x, `${Y}-12-01`, 80_000);
    const a = await create(x, inc.lineIds[0], "GWG");
    expect(await run(x, Y)).toEqual([80_000]);
    await pay(x, inc, `${Y}-12-20`, 20);
    const preview = await previewDepreciation(x.orgId, Y, opts);
    expect(preview.items.map((i) => [i.amountCents, i.reason, i.generation])).toEqual([[-1_600, null, 1]]);
    expect(await run(x, Y)).toEqual([-1_600]);
    const last = (await getAsset(x.orgId, a.id, opts)).events.at(-1)!;
    expect(await linesOf(last.journalEntryId!)).toEqual([[420, "D", 1_600], [4855, "C", 1_600]]);
    expect((await previewDepreciation(x.orgId, Y, opts)).items.map((i) => i.reason)).toEqual(["ALREADY_BOOKED"]);
    expect(await run(x, Y + 1)).toEqual([]);
    expect(await balance(x)).toBe(0);
    await matches(x, Y);
    const euer = await getEuerReport(x.orgId, { year: Y, formYear: FORM, now: NOW });
    const expenses = euer.lines.filter((l) => l.line === 38 || l.line === 58 || l.line === 36 || l.line === 37).reduce((s, l) => s + l.amountCents, 0);
    expect(Math.abs(expenses)).toBe(93_296);
  });

  it("im Folgejahr: das Vorjahr bleibt, das neue Jahr gleicht aus; Gegenbuchung der Zahlung hebt es wieder auf", async () => {
    const x = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Anlagen Skonto Folgejahr" });
    const g = await buy(x, `${Y}-12-20`, 80_000);
    await create(x, g.lineIds[0], "GWG");
    const l = await buy(x, `${Y}-12-20`, 120_000);
    const linear = await create(x, l.lineIds[0], "LINEAR", 12);
    expect(await run(x, Y)).toEqual([80_000, 10_000]);
    const paidGwg = await pay(x, g, `${Y + 1}-01-05`, 20);
    await pay(x, l, `${Y + 1}-01-05`, 20);
    const before = await matches(x, Y);
    expect(before.assets.map((a) => a.costCents)).toEqual([80_000, 120_000]);
    expect(await run(x, Y + 1)).toEqual([-1_600, 107_600]);
    const register = await matches(x, Y + 1);
    expect(register.assets.find((a) => a.id === linear.id)).toMatchObject({ costCents: 117_600, bookValueStartCents: 110_000, additionsCents: -2_400, depreciationCents: 107_600, bookValueEndCents: 0 });
    expect(register.groups.OFFICE).toEqual({ beginCents: 110_000, additionsCents: -2_400, afaCents: 107_600, disposalsCents: 0, endCents: 0 });
    expect(await balance(x)).toBe(0);
    await reverseIncomingPayment(x.orgId, paidGwg.paymentId, { reason: "Zahlung doppelt erfasst" }, "tester", { now: new Date(`${Y + 1}-12-31T10:00:00.000Z`) });
    expect(await run(x, Y + 1)).toEqual([1_600]);
    expect(await balance(x)).toBe(0);
  });

  it("Abgang: Restbuchwert nach Skonto; Skonto nach dem Abgang berichtigt der Lauf", async () => {
    const x = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Anlagen Skonto Abgang" });
    const sell = (id: string) => disposeFixedAsset(x.orgId, id, { date: `${Y}-06-15`, kind: "SALE", reason: "Gerät verkauft und übergeben", idempotencyKey: key() }, "tester", opts);
    const early = await buy(x, `${Y}-01-10`, 120_000);
    const a = await create(x, early.lineIds[0], "LINEAR", 12);
    await pay(x, early, `${Y}-01-20`, 20);
    expect(await sell(a.id)).toMatchObject({ depreciationCents: 58_800, bookValueCents: 58_800 });
    expect(await balance(x)).toBe(0);
    const late = await buy(x, `${Y}-01-10`, 120_000);
    const b = await create(x, late.lineIds[0], "LINEAR", 12);
    expect(await sell(b.id)).toMatchObject({ depreciationCents: 60_000, bookValueCents: 60_000 });
    await pay(x, late, `${Y}-07-01`, 20);
    expect(await balance(x)).toBe(-2_400);
    expect(await run(x, Y)).toEqual([-2_400]);
    expect(await balance(x)).toBe(0);
    await matches(x, Y);
    expect((await previewDepreciation(x.orgId, Y, opts)).items.map((i) => i.reason)).toEqual(["DISPOSED", "DISPOSED"]);
  });
});

it("Gutschrift des Lieferanten zum Anlagenkauf: die Vorschau weist darauf hin", async () => {
  const x = await mkReportOrg({ year: Y, now: NOW, name: "Anlagen Gutschrift" });
  const inc = await buy(x, `${Y}-04-01`, 100_000);
  await create(x, inc.lineIds[0], "LINEAR", 36);
  await bookedIncomingFixture({ orgId: x.orgId, year: Y, lines: [asset(10_000)], mode: "OPEN", docType: "CREDIT_NOTE", issueDate: atOf(`${Y}-05-01`), now: NOW });
  const p = await previewDepreciation(x.orgId, Y, opts);
  expect(p.credits.map((c) => [c.accountNumber, c.amountCents])).toEqual([[420, 10_000]]);
  expect(p.candidates).toEqual([]);
});
