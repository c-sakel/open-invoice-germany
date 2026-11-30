/**
 * Anlagenverzeichnis je Jahr mit AVEÜR-Werten (Formularjahr 2026) und GWG-Verzeichnis: linear, Altbestand, Abgang, Storno,
 * GWG über/unter 250 EUR (Anlage und Journalzeile der Kategorie GWG), Sammelposten mit Abgang (mindert den Pool nicht) und
 * Folgejahr (Zeilen des älteren Postens). Werte nur aus gebuchten Ereignissen. Testjahr 2477 (Folgejahr 2478).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { cancelFixedAsset } from "@/domain/accounting/asset/cancel";
import { assetRegister, type AssetRegister } from "@/domain/accounting/asset/register";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { setupAccountingOrg } from "../helpers/accounting";
import { mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";
import { accountId, addFiscalYear, bookDepreciation, buyAssetViaBank } from "../helpers/accounting-asset";

const NOW = new Date("2477-06-15T08:00:00.000Z");
const opts = { now: NOW };
const key = () => `ar-${randomUUID()}`;
const reason = "Gerät ausgesondert und verkauft";

let r: BankAccountingOrg;
let q: BankAccountingOrg;
const ids: Record<string, string> = {};

async function manual(orgId: string, extra: Record<string, unknown>) {
  return createFixedAsset(
    orgId,
    { source: "MANUAL", acquisitionDate: "2477-02-01", name: "Gut Muster", group: "OFFICE", method: "LINEAR", idempotencyKey: key(), ...extra },
    "tester",
    opts,
  );
}

async function gwgLine(o: BankAccountingOrg, grossCents: number, day: string): Promise<string> {
  const txId = await mkAccountingTx(o, { amountCents: grossCents, day, direction: "DBIT" });
  const res = await assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "GWG", amountCents: grossCents }] }, "tester", { now: NOW, createdBy: "user" });
  return res.assignments[0]!.journalEntryId!;
}

const line = (reg: AssetRegister, n: number) => {
  const l = reg.aveuer?.find((x) => x.line === n);
  if (!l) throw new Error(`AVEÜR-Zeile ${n} fehlt`);
  return l.valueCents;
};

beforeAll(async () => {
  r = await mkBankAccountingOrg({ year: 2477, name: "Anlagenverzeichnis" });
  q = await mkBankAccountingOrg({ year: 2477, name: "Anlagenverzeichnis Pool" });
  await addFiscalYear(r.orgId, 2478);
  await addFiscalYear(q.orgId, 2478);

  // Büro linear aus Bankkauf 1.190,00 (36 Monate ab März), AfA 2477 gebucht.
  const buy = await buyAssetViaBank(r, { day: "2477-03-10", grossCents: 119_000, now: NOW });
  ids.office = (await createFixedAsset(r.orgId, { source: "LINE", acquisitionLineId: buy.assetLineId, name: "Schreibtisch", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: key() }, "tester", opts)).asset.id;
  await bookDepreciation(r.orgId, ids.office, 2477, 27_778, NOW);
  // Kfz linear 24.000,00 über 72 Monate ab Juni.
  ids.car = (await manual(r.orgId, { acquisitionDate: "2477-06-01", costCents: 2_400_000, usefulLifeMonths: 72, group: "VEHICLE", ledgerAccountId: await accountId(r.orgId, 320) })).asset.id;
  await bookDepreciation(r.orgId, ids.car, 2477, 233_333, NOW);
  // Altbestand Büro 500,00, 7 Restmonate ab Januar.
  ids.opening = (
    await createFixedAsset(
      r.orgId,
      { source: "OPENING", costCents: 150_000, openingBookValueCents: 50_000, openingRemainingMonths: 7, ledgerAccountId: await accountId(r.orgId, 420), acquisitionDate: "2477-01-01", name: "Altbestand", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 60, idempotencyKey: key() },
      "tester",
      opts,
    )
  ).asset.id;
  await bookDepreciation(r.orgId, ids.opening, 2477, 50_000, NOW);
  // Büro 1.200,00 ab Februar, Abgang Mai: AfA 133,33, Restbuchwert 1.066,67.
  ids.sold = (await manual(r.orgId, { costCents: 120_000, usefulLifeMonths: 36, ledgerAccountId: await accountId(r.orgId, 420) })).asset.id;
  await disposeFixedAsset(r.orgId, ids.sold, { date: "2477-05-20", kind: "SALE", reason, idempotencyKey: key() }, "tester", opts);
  // Storniert: zählt nicht.
  ids.cancelled = (await manual(r.orgId, { costCents: 99_900, usefulLifeMonths: 12, ledgerAccountId: await accountId(r.orgId, 420) })).asset.id;
  await cancelFixedAsset(r.orgId, ids.cancelled, { reason: "Doppelt erfasst worden", idempotencyKey: key() }, "tester", opts);
  // GWG 600,00 (Verzeichnis) und 200,00 (nicht), Sofortabschreibung gebucht.
  ids.gwg = (await manual(r.orgId, { acquisitionDate: "2477-04-05", costCents: 60_000, method: "GWG", ledgerAccountId: await accountId(r.orgId, 480) })).asset.id;
  await bookDepreciation(r.orgId, ids.gwg, 2477, 60_000, NOW);
  ids.gwgSmall = (await manual(r.orgId, { acquisitionDate: "2477-04-06", costCents: 20_000, method: "GWG", ledgerAccountId: await accountId(r.orgId, 480) })).asset.id;
  // Journalzeilen der Kategorie GWG: netto 400,00 (Verzeichnis) und 200,00 (nicht).
  ids.gwgEntry = await gwgLine(r, 47_600, "2477-05-03");
  await gwgLine(r, 23_800, "2477-05-04");

  // Sammelposten 2477: 500,00 und 300,00, Auflösung 2477 und 2478 gebucht, das zweite Gut geht im Mai ab.
  ids.poolA = (await manual(q.orgId, { costCents: 50_000, method: "POOL", ledgerAccountId: await accountId(q.orgId, 485) })).asset.id;
  ids.poolB = (await manual(q.orgId, { costCents: 30_000, method: "POOL", ledgerAccountId: await accountId(q.orgId, 485) })).asset.id;
  await disposeFixedAsset(q.orgId, ids.poolB, { date: "2477-05-02", kind: "SALE", reason, idempotencyKey: key() }, "tester", opts);
  for (const y of [2477, 2478]) {
    await bookDepreciation(q.orgId, ids.poolA, y, 10_000, NOW);
    await bookDepreciation(q.orgId, ids.poolB, y, 6_000, NOW);
  }
}, 240_000);

describe("Anlagenverzeichnis 2477", () => {
  it("je Gut: Anschaffung, AK, AfA, Abgang, Buchwerte; storniertes Gut fehlt", async () => {
    const reg = await assetRegister(r.orgId, 2477, { formYear: 2026 });
    const by = (id: string) => reg.assets.find((a) => a.id === id);
    expect(by(ids.cancelled!)).toBeUndefined();
    expect(by(ids.office!)).toMatchObject({ acquisitionDate: "2477-03-10", costCents: 100_000, bookValueStartCents: 0, additionsCents: 100_000, depreciationCents: 27_778, plannedDepreciationCents: 27_778, disposalCents: 0, bookValueEndCents: 72_222, disposal: null });
    expect(by(ids.car!)).toMatchObject({ group: "VEHICLE", additionsCents: 2_400_000, depreciationCents: 233_333, bookValueEndCents: 2_166_667 });
    expect(by(ids.opening!)).toMatchObject({ source: "OPENING", costCents: 150_000, openingDate: "2477-01-01", openingBookValueCents: 50_000, bookValueStartCents: 50_000, additionsCents: 0, depreciationCents: 50_000, bookValueEndCents: 0 });
    expect(by(ids.sold!)).toMatchObject({ depreciationCents: 13_333, disposalCents: 106_667, bookValueEndCents: 0, disposal: { date: "2477-05-20", kind: "SALE" } });
    expect(by(ids.gwg!)).toMatchObject({ method: "GWG", depreciationCents: 60_000, bookValueEndCents: 0 });
    expect(by(ids.gwgSmall!)).toMatchObject({ method: "GWG", depreciationCents: 0, plannedDepreciationCents: 20_000, bookValueEndCents: 20_000 });
    expect(reg.assets.map((a) => a.number)).toEqual([...reg.assets.map((a) => a.number)].sort((x, y) => x - y));
  });

  it("AVEÜR 2026: Gruppen Büro und Kfz (ohne GWG), Summe AfA beweglich, Sammelposten leer", async () => {
    const reg = await assetRegister(r.orgId, 2477, { formYear: 2026 });
    expect(reg.formYearMissing).toBe(false);
    // Büroausstattung (Zeilen 48–54): AK 1.000 + 1.500 (Altbestand, echte AK) + 1.200; Buchwert Beginn = Restbuchwert des
    // Altbestands im Übernahmejahr (kein Zugang); AfA 277,78 + 500 + 133,33; Abgang 1.066,67.
    expect([48, 49, 50, 51, 52, 53, 54].map((n) => line(reg, n))).toEqual([370_000, 50_000, 220_000, 0, 91_111, 106_667, 72_222]);
    // Kfz (Zeilen 40–46).
    expect([40, 41, 42, 43, 44, 45, 46].map((n) => line(reg, n))).toEqual([2_400_000, 0, 2_400_000, 0, 233_333, 0, 2_166_667]);
    expect([34, 35, 36, 37, 38, 39].map((n) => line(reg, n))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(line(reg, 63)).toBe(91_111 + 233_333);
    expect(reg.aveuer?.find((x) => x.line === 63)).toMatchObject({ kz: 490, kind: "TOTAL_DEPRECIATION_MOVABLE" });
    expect([64, 65, 66, 82].map((n) => line(reg, n))).toEqual([0, 0, 0, 0]);
    expect(reg.groups.OFFICE).toEqual({ beginCents: 50_000, additionsCents: 220_000, afaCents: 91_111, disposalsCents: 106_667, endCents: 72_222 });
    expect(reg.groups.total.afaCents).toBe(91_111 + 233_333);
  });

  it("GWG-Verzeichnis: Anlagen und Journalzeilen der Kategorie GWG über 250 EUR", async () => {
    const reg = await assetRegister(r.orgId, 2477, { formYear: 2026 });
    expect(reg.gwg).toEqual([
      expect.objectContaining({ source: "ASSET", date: "2477-04-05", costCents: 60_000, assetId: ids.gwg, accountNumber: 480 }),
      expect.objectContaining({ source: "JOURNAL", date: "2477-05-03", costCents: 40_000, journalEntryId: ids.gwgEntry, accountNumber: 4855 }),
    ]);
  });

  it("Formularjahr ohne Tabelle: nur Verzeichnis, keine AVEÜR-Zeilen; ungültiges Jahr -> VALIDATION", async () => {
    const reg = await assetRegister(r.orgId, 2477);
    expect(reg).toMatchObject({ formYear: 2477, formYearMissing: true, aveuer: null });
    expect(reg.assets.length).toBeGreaterThan(0);
    await expect(assetRegister(r.orgId, 1999)).rejects.toBeInstanceOf(AccountingError);
    await expect(assetRegister(r.orgId, 2477, { formYear: 2026.5 })).rejects.toBeInstanceOf(AccountingError);
  });

  it("Folgejahr: Buchwert zu Beginn, abgegangene Güter fehlen", async () => {
    const reg = await assetRegister(r.orgId, 2478, { formYear: 2026 });
    expect(reg.assets.find((a) => a.id === ids.sold)).toBeUndefined();
    expect(reg.assets.find((a) => a.id === ids.office)).toMatchObject({ bookValueStartCents: 72_222, additionsCents: 0, depreciationCents: 0, plannedDepreciationCents: 33_333 });
    expect([48, 49, 50].map((n) => line(reg, n))).toEqual([250_000, 72_222, 0]);
  });
});

describe("Storno = Korrektur (Ruling P11)", () => {
  it("BGA 3.000,00 aus Buchung (15.11.), am 10.01. des Folgejahres storniert und neu angelegt, AfA 100,00: Kz 412 = 3.000,00, Kz 416 = 2.900,00", async () => {
    const s = await mkBankAccountingOrg({ year: 2477, name: "Anlagenverzeichnis Storno" });
    await addFiscalYear(s.orgId, 2478);
    const jan = { now: new Date("2478-01-10T09:00:00.000Z") };
    const buy = await buyAssetViaBank(s, { day: "2477-11-15", grossCents: 357_000, now: jan.now });
    const create = () =>
      createFixedAsset(s.orgId, { source: "LINE", acquisitionLineId: buy.assetLineId, name: "Regal", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 60, idempotencyKey: key() }, "tester", jan);
    const first = (await create()).asset.id;
    await cancelFixedAsset(s.orgId, first, { reason: "Falsche Nutzungsdauer erfasst", idempotencyKey: key() }, "tester", jan);
    const second = (await create()).asset.id;
    await bookDepreciation(s.orgId, second, 2477, 10_000, jan.now);

    const reg = await assetRegister(s.orgId, 2477, { formYear: 2026 });
    expect(reg.assets.map((a) => a.id)).toEqual([second]);
    expect(reg.aveuer?.find((x) => x.line === 50)).toMatchObject({ kz: 412, valueCents: 300_000 });
    expect(reg.aveuer?.find((x) => x.line === 54)).toMatchObject({ kz: 416, valueCents: 290_000 });
    expect([48, 49, 50, 52, 53, 54].map((n) => line(reg, n))).toEqual([300_000, 0, 300_000, 10_000, 0, 290_000]);
    const next = await assetRegister(s.orgId, 2478, { formYear: 2026 });
    expect(next.assets.map((a) => a.id)).toEqual([second]);
    expect([49, 50].map((n) => line(next, n))).toEqual([290_000, 0]);
  });
});

describe("Altbestand (Ruling P8)", () => {
  it("Kauf 05/2024 für 1.200,00, Übernahme 09/2026 mit 500,00: Verzeichnis mit echten AK, AVEÜR Buchwert zu Beginn statt Zugang", async () => {
    const alt = await setupAccountingOrg({ year: 2027, start: "2026-09-01", enabled: true, name: "Verzeichnis Altbestand" });
    const altNow = new Date("2027-06-15T08:00:00.000Z");
    const a = await createFixedAsset(
      alt.orgId,
      { source: "OPENING", costCents: 120_000, openingBookValueCents: 50_000, openingRemainingMonths: 7, ledgerAccountId: await accountId(alt.orgId, 420), acquisitionDate: "2024-05-10", name: "Altbestand 2024", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 60, idempotencyKey: key() },
      "tester",
      { now: altNow },
    );
    await bookDepreciation(alt.orgId, a.asset.id, 2026, 28_571, altNow);
    const reg = await assetRegister(alt.orgId, 2026, { formYear: 2026 });
    expect(reg.assets).toEqual([
      expect.objectContaining({ acquisitionDate: "2024-05-10", costCents: 120_000, openingDate: "2026-09-01", openingBookValueCents: 50_000, bookValueStartCents: 50_000, additionsCents: 0, depreciationCents: 28_571, plannedDepreciationCents: 28_571, bookValueEndCents: 21_429 }),
    ]);
    expect([48, 49, 50, 51, 52, 53, 54].map((n) => line(reg, n))).toEqual([120_000, 50_000, 0, 0, 28_571, 0, 21_429]);
    const next = await assetRegister(alt.orgId, 2027, { formYear: 2026 });
    expect(next.assets[0]).toMatchObject({ bookValueStartCents: 21_429, additionsCents: 0, plannedDepreciationCents: 21_429 });
    expect((await assetRegister(alt.orgId, 2025, { formYear: 2026 })).assets).toEqual([]);

    // Datenfehler: Altbestand ohne Eröffnungsbuchung -> Klärhinweis am Gut, übriges Verzeichnis unverändert.
    const broken = await dbInternal.fixedAsset.create({
      data: { orgId: alt.orgId, number: 99, name: "Ohne Eröffnung", group: "OFFICE", method: "LINEAR", acquisitionDate: new Date("2024-05-09T22:00:00.000Z"), costCents: 10_000, usefulLifeMonths: 60, ledgerAccountId: await accountId(alt.orgId, 420), source: "OPENING", openingBookValueCents: 5_000, openingRemainingMonths: 12, createdBy: "test", updatedBy: "test" },
      select: { id: true },
    });
    const withHint = await assetRegister(alt.orgId, 2026, { formYear: 2026 });
    expect(withHint.assets.find((x) => x.id === broken.id)).toMatchObject({ hint: { code: "OPENING_ENTRY_MISSING", text: "Eröffnungsbuchung des Altbestands fehlt, bitte klären" }, bookValueEndCents: 0 });
    expect([48, 49, 52, 54].map((n) => line(withHint, n))).toEqual([120_000, 50_000, 28_571, 21_429]);
    expect(withHint.assets.find((x) => x.id === a.asset.id)?.hint).toBeNull();
  });
});

describe("Sammelposten", () => {
  it("Bildungsjahr: Zeilen „aus 2026“ = Berichtsjahr; Abgang mindert den Pool nicht", async () => {
    const reg = await assetRegister(q.orgId, 2477, { formYear: 2026 });
    expect(reg.assets.find((a) => a.id === ids.poolB)).toMatchObject({ disposal: { date: "2477-05-02", kind: "SALE" }, disposalCents: 0, bookValueEndCents: 24_000 });
    expect([64, 65, 66, 82].map((n) => line(reg, n))).toEqual([80_000, 16_000, 64_000, 16_000]);
    expect(reg.aveuer?.find((x) => x.line === 64)).toMatchObject({ formPoolYear: 2026, poolYear: 2477 });
    expect(reg.pools).toEqual([{ poolYear: 2477, costCents: 80_000, bookValueStartCents: 0, releaseCents: 16_000, bookValueEndCents: 64_000 }]);
    // Sammelposten zählen nicht in die Gruppen der beweglichen Wirtschaftsgüter.
    expect(reg.groups.total).toEqual({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });
  });

  it("Folgejahr: Zeilen des ein Jahr älteren Postens (Vordruck „aus 2025“)", async () => {
    const reg = await assetRegister(q.orgId, 2478, { formYear: 2026 });
    expect([67, 68, 69, 70].map((n) => line(reg, n))).toEqual([80_000, 64_000, 16_000, 48_000]);
    expect([64, 65, 66].map((n) => line(reg, n))).toEqual([0, 0, 0]);
    expect(line(reg, 82)).toBe(16_000);
    expect(reg.aveuer?.find((x) => x.line === 67)).toMatchObject({ formPoolYear: 2025, poolYear: 2477 });
  });

  it("Buchhaltung aus -> NOT_ENABLED", async () => {
    const off = (await setupAccountingOrg({ year: 2477, enabled: false, name: "Verzeichnis Aus" })).orgId;
    await expect(assetRegister(off, 2477)).rejects.toMatchObject({ code: "NOT_ENABLED" });
  });
});
