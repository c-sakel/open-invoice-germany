/**
 * Buchungsregeln der Anlagenbuchhaltung (rein): AfA-, Abgangs- und Eröffnungsbuchung, Konten je Zweck aus der Kontenliste
 * (nie geraten), Abschreibungsplan je Gut, Ereignisschlüssel, Hinweis „Anlagegut anlegen“. Testjahr 2477 (ohne Datenbank).
 */
import { describe, expect, it } from "vitest";
import { chartRows } from "@/domain/accounting/chart";
import { AccountingError } from "@/domain/accounting/errors";
import { validateEntryDraft } from "@/domain/accounting/journal/draft";
import {
  ASSET_ACCOUNTS,
  assetBasis,
  assetDay,
  assetHint,
  cancelEventKey,
  depreciationEventKey,
  depreciationPurpose,
  disposalEventKey,
  monthlySchedule,
  planDepreciation,
  planDisposal,
  planOpening,
  planSteps,
  plannedYears,
  resolveAssetAccount,
  type AssetLedgerAccount,
  type AssetPlanFacts,
} from "@/domain/accounting/posting/asset";
import type { AccountingChart } from "@/schemas/accounting";

function ledger(chart: AccountingChart): AssetLedgerAccount[] {
  return chartRows(chart)
    .filter((r): r is typeof r & { number: number } => r.number !== null)
    .map((r) => ({ number: r.number, kind: r.kind, systemKey: r.systemKey ?? null, euerKey: r.euerKey ?? null, archived: false }));
}
const skr03 = ledger("SKR03");
const skr04 = ledger("SKR04");

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccountingError);
    expect((e as AccountingError).code).toBe(code);
    return;
  }
  throw new Error(`kein Fehler, erwartet ${code}`);
}

const day = assetDay("2477-12-31");
const office = { number: 7, method: "LINEAR" as const, group: "OFFICE" as const, accountNumber: 420 };

describe("Konten je Zweck", () => {
  it("jede Nummer steht in der Kontenliste beider Rahmen mit Art EXPENSE und dem erwarteten EÜR-Schlüssel", () => {
    for (const [purpose, ref] of Object.entries(ASSET_ACCOUNTS)) {
      for (const [chart, number] of [["SKR03", ref.skr03], ["SKR04", ref.skr04]] as const) {
        const row = chartRows(chart).find((r) => r.number === number);
        expect(row, `${purpose} ${chart}`).toMatchObject({ kind: "EXPENSE", euerKey: ref.euerKey });
      }
    }
  });

  it("Zweck je Methode und Gruppe", () => {
    expect(depreciationPurpose("GWG", "OFFICE")).toBe("GWG_WRITE_OFF");
    expect(depreciationPurpose("POOL", "VEHICLE")).toBe("DEPRECIATION_POOL");
    expect(depreciationPurpose("LINEAR", "INTANGIBLE")).toBe("DEPRECIATION_INTANGIBLE");
    expect(depreciationPurpose("LINEAR", "VEHICLE")).toBe("DEPRECIATION_VEHICLE");
    expect(depreciationPurpose("LINEAR", "OFFICE")).toBe("DEPRECIATION_TANGIBLE");
    expect(depreciationPurpose("LINEAR", "OTHER")).toBe("DEPRECIATION_TANGIBLE");
  });

  it("SKR03/SKR04: Nummer nach Rahmen; fehlt, archiviert, andere Art oder anderer EÜR-Schlüssel -> ASSET_ACCOUNT_MISSING", () => {
    expect(resolveAssetAccount("DEPRECIATION_TANGIBLE", "SKR03", skr03)).toBe(4830);
    expect(resolveAssetAccount("DEPRECIATION_TANGIBLE", "SKR04", skr04)).toBe(6220);
    expect(resolveAssetAccount("DISPOSAL_LOSS", "SKR04", skr04)).toBe(6895);
    // SKR04 4830 = Sonstige Erträge: die Nummer des anderen Rahmens trifft nie.
    expectCode(() => resolveAssetAccount("DEPRECIATION_TANGIBLE", "SKR03", skr04), "ASSET_ACCOUNT_MISSING");
    expectCode(() => resolveAssetAccount("DEPRECIATION_VEHICLE", "SKR03", skr03.filter((a) => a.number !== 4832)), "ASSET_ACCOUNT_MISSING");
    expectCode(() => resolveAssetAccount("DEPRECIATION_VEHICLE", "SKR03", skr03.map((a) => (a.number === 4832 ? { ...a, archived: true } : a))), "ASSET_ACCOUNT_MISSING");
    expectCode(() => resolveAssetAccount("DEPRECIATION_VEHICLE", "SKR03", skr03.map((a) => (a.number === 4832 ? { ...a, kind: "REVENUE" as const } : a))), "ASSET_ACCOUNT_MISSING");
    expectCode(() => resolveAssetAccount("DEPRECIATION_VEHICLE", "SKR03", skr03.map((a) => (a.number === 4832 ? { ...a, euerKey: "BA_SONSTIGE" } : a))), "ASSET_ACCOUNT_MISSING");
  });
});

describe("Buchungsentwürfe", () => {
  it("AfA: D AfA-Konto / C Anlagekonto, Herkunft ASSET mit Ereignis-Id, Berliner Tag", () => {
    const d = planDepreciation({ asset: office, eventId: "evt-1", year: 2477, amountCents: 33_333, day, chart: "SKR03", accounts: skr03 });
    expect(d).toMatchObject({ origin: "ASSET", originId: "evt-1", text: "Abschreibung 2477 Anlagegut Nr. 7" });
    expect(d.lines).toEqual([
      { accountNumber: 4830, side: "D", amountCents: 33_333 },
      { accountNumber: 420, side: "C", amountCents: 33_333 },
    ]);
    expect(validateEntryDraft(d).totalCents).toBe(33_333);
    expect(planDepreciation({ asset: { ...office, group: "VEHICLE", accountNumber: 320 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }).lines[0]!.accountNumber).toBe(4832);
    expect(planDepreciation({ asset: { ...office, group: "INTANGIBLE", accountNumber: 27 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }).lines[0]!.accountNumber).toBe(4822);
    expect(planDepreciation({ asset: { ...office, method: "GWG", accountNumber: 480 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }).lines[0]!.accountNumber).toBe(4855);
    expect(planDepreciation({ asset: { ...office, method: "POOL", accountNumber: 485 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }).lines[0]!.accountNumber).toBe(4862);
    expect(planDepreciation({ asset: { ...office, method: "POOL", accountNumber: 675 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR04", accounts: skr04 }).lines[0]!.accountNumber).toBe(6264);
  });

  it("AfA: Betrag, Ereignis-Id und Anlagekonto geprüft", () => {
    expectCode(() => planDepreciation({ asset: office, eventId: "e", year: 2477, amountCents: 0, day, chart: "SKR03", accounts: skr03 }), "AMOUNT_INVALID");
    expectCode(() => planDepreciation({ asset: office, eventId: " ", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }), "ORIGIN_MISSING");
    expectCode(() => planDepreciation({ asset: { ...office, accountNumber: 4900 }, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03 }), "ASSET_ACCOUNT_MISSING");
    expectCode(() => planDepreciation({ asset: office, eventId: "e", year: 2477, amountCents: 1, day, chart: "SKR03", accounts: skr03.filter((a) => a.number !== 4830) }), "ASSET_ACCOUNT_MISSING");
  });

  it("Abgang: Restbuchwert D Anlagenabgang Buchverlust / C Anlagekonto; Restbuchwert 0 -> keine Buchung", () => {
    const d = planDisposal({ asset: office, eventId: "evt-2", bookValueCents: 46_667, day, chart: "SKR03", accounts: skr03 });
    expect(d?.lines).toEqual([
      { accountNumber: 2310, side: "D", amountCents: 46_667 },
      { accountNumber: 420, side: "C", amountCents: 46_667 },
    ]);
    expect(d).toMatchObject({ origin: "ASSET", originId: "evt-2" });
    expect(planDisposal({ asset: office, eventId: "evt-3", bookValueCents: 0, day, chart: "SKR03", accounts: skr03 })).toBeNull();
    expectCode(() => planDisposal({ asset: office, eventId: "e", bookValueCents: 1, day, chart: "SKR03", accounts: skr03.filter((a) => a.number !== 2310) }), "ASSET_ACCOUNT_MISSING");
    expectCode(() => planDisposal({ asset: office, eventId: "e", bookValueCents: -1, day, chart: "SKR03", accounts: skr03 }), "AMOUNT_INVALID");
  });

  it("Eröffnung Altbestand: D Anlagekonto / C Saldenvorträge, Herkunft IMPORT mit Schlüssel und fester Begründung", () => {
    const d = planOpening({ assetId: "asset-1", assetNumber: 3, accountNumber: 420, bookValueCents: 50_000, day: assetDay("2477-09-01"), accounts: skr03 });
    expect(d).toMatchObject({ origin: "IMPORT", originId: null, idempotencyKey: "asset-opening:asset-1", reason: "Eröffnungsbuchung Altbestand Anlagegut", text: "Eröffnung Anlagegut Nr. 3" });
    expect(d.lines).toEqual([
      { accountNumber: 420, side: "D", amountCents: 50_000 },
      { accountNumber: 9000, side: "C", amountCents: 50_000 },
    ]);
    validateEntryDraft(d);
    expectCode(() => planOpening({ assetId: "a", assetNumber: 1, accountNumber: 420, bookValueCents: 1, day, accounts: skr03.filter((a) => a.systemKey !== "OPENING") }), "ACCOUNT_UNKNOWN");
    expectCode(() => planOpening({ assetId: "a", assetNumber: 1, accountNumber: 4900, bookValueCents: 1, day, accounts: skr03 }), "ASSET_ACCOUNT_MISSING");
  });
});

describe("Plan je Gut und Schlüssel", () => {
  const base: AssetPlanFacts = {
    method: "LINEAR",
    source: "LINE",
    costCents: 120_000,
    acquisitionDate: assetDay("2477-03-15"),
    usefulLifeMonths: 36,
    openingBookValueCents: null,
    openingRemainingMonths: null,
    openingDate: null,
    poolYear: null,
  };

  it("linear 1.200,00 / 36 Monate ab März, Altbestand 500,00 / 7 Monate ab September, GWG voll, Pool je Gut in Fünfteln", () => {
    expect(plannedYears(base)).toEqual([
      { year: 2477, amountCents: 33_333 },
      { year: 2478, amountCents: 40_000 },
      { year: 2479, amountCents: 40_000 },
      { year: 2480, amountCents: 6_667 },
    ]);
    // Altbestand: Kauf 05/2474 für 1.200,00, Übernahme 01.09.2477 mit Restbuchwert 500,00; Basis und Beginn aus der Übernahme.
    expect(plannedYears({ ...base, source: "OPENING", costCents: 120_000, openingBookValueCents: 50_000, openingRemainingMonths: 7, acquisitionDate: assetDay("2474-05-10"), openingDate: assetDay("2477-09-01") })).toEqual([
      { year: 2477, amountCents: 28_571 },
      { year: 2478, amountCents: 21_429 },
    ]);
    expect(plannedYears({ ...base, method: "GWG", costCents: 80_000, usefulLifeMonths: null })).toEqual([{ year: 2477, amountCents: 80_000 }]);
    expect(plannedYears({ ...base, method: "POOL", costCents: 33_333, usefulLifeMonths: null, poolYear: 2477 }).map((y) => y.amountCents)).toEqual([6_667, 6_666, 6_667, 6_666, 6_667]);
    expect(monthlySchedule({ ...base, method: "POOL", usefulLifeMonths: null })).toBeNull();
    expectCode(() => monthlySchedule({ ...base, usefulLifeMonths: null }), "ASSET_STATE");
    expectCode(() => monthlySchedule({ ...base, source: "OPENING", openingBookValueCents: 1, openingRemainingMonths: 1, openingDate: null }), "ASSET_STATE");
    expect(assetBasis({ ...base, source: "OPENING", openingBookValueCents: 50_000, openingRemainingMonths: 7, openingDate: assetDay("2477-09-01") })).toEqual({ basisCents: 50_000, startDate: assetDay("2477-09-01") });
    expect(assetBasis(base)).toEqual({ basisCents: 120_000, startDate: base.acquisitionDate });
  });

  it("ohne Kostenänderung liefert der Plan mit Änderungen dieselben Jahre wie der Monatsplan", () => {
    for (const costCents of [1, 99, 33_333, 120_000]) {
      for (const usefulLifeMonths of [1, 7, 12, 36, 97]) {
        const facts = { ...base, costCents, usefulLifeMonths };
        expect(planSteps(facts).map(({ year, amountCents }) => ({ year, amountCents }))).toEqual(plannedYears(facts));
      }
      const pool = { ...base, method: "POOL" as const, usefulLifeMonths: null, poolYear: 2477, costCents };
      expect(planSteps(pool).map(({ year, amountCents }) => ({ year, amountCents }))).toEqual(plannedYears(pool));
    }
  });

  it("Skonto: Jahr der Buchung zählt, Σ AfA = Kosten nach Skonto, egal wann gebucht und gelaufen wird", () => {
    const changed = (cents: number, year: number, extra: Partial<AssetPlanFacts> = {}) => plannedYears({ ...base, costChanges: [{ year, cents }], ...extra });
    // Im Anschaffungsjahr: wie von Anfang an 1.176,00.
    expect(changed(2_400, 2477)).toEqual(plannedYears({ ...base, costCents: 117_600 }));
    // Im Folgejahr: 2477 bleibt 333,33, der Rest 842,67 verteilt sich auf 26 Monate.
    expect(changed(2_400, 2478).map((y) => y.amountCents)).toEqual([33_333, 38_892, 38_893, 6_482]);
    const gwg = { method: "GWG" as const, usefulLifeMonths: null, costCents: 80_000 };
    expect(changed(1_600, 2477, gwg)).toEqual([{ year: 2477, amountCents: 78_400 }]);
    expect(changed(1_600, 2478, gwg)).toEqual([{ year: 2477, amountCents: 80_000 }, { year: 2478, amountCents: -1_600 }]);
    // Gebuchte AfA zu hoch (Lauf vor dem Skonto, Jahr geschlossen): Ausgleich ab dem Folgejahr.
    expect(changed(1_600, 2477, { ...gwg, bookedByYear: new Map([[2477, 80_000]]) })).toEqual([{ year: 2477, amountCents: 78_400 }, { year: 2478, amountCents: -1_600 }]);
    // Abgang 2478 mit Restbuchwert 500,00, danach Skonto: der Unterschied trifft das Abgangsjahr bzw. das Jahr des Skontos.
    const gone = { bookedByYear: new Map([[2477, 33_333], [2478, 36_667]]), disposal: { year: 2478, amountCents: 50_000 } };
    expect(changed(2_400, 2478, gone).map((y) => y.amountCents).slice(0, 2)).toEqual([33_333, 34_267]);
    expect(changed(2_400, 2479, gone).map((y) => y.amountCents).slice(0, 3)).toEqual([33_333, 36_667, -2_400]);

    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let i = 0; i < 500; i++) {
      const costCents = 1_000 + rnd(200_000);
      const method = (["LINEAR", "GWG", "POOL"] as const)[rnd(3)];
      const facts: AssetPlanFacts = { ...base, method, costCents, usefulLifeMonths: method === "LINEAR" ? 1 + rnd(60) : null, poolYear: method === "POOL" ? 2477 : null };
      const booked = new Map<number, number>();
      const changes: { year: number; cents: number }[] = [];
      let total = 0;
      for (let year = 2477; year < 2490; year++) {
        const plan = () => plannedYears({ ...facts, costChanges: changes, bookedByYear: booked }).find((y) => y.year === year)?.amountCents ?? 0;
        const add = () => {
          const cents = rnd(Math.floor(costCents / 20));
          changes.push({ year, cents });
          total += cents;
        };
        if (rnd(4) === 0) add();
        booked.set(year, plan());
        // Skonto nach dem Lauf, mal mit, mal ohne Berichtigung im selben Jahr.
        if (year < 2488 && rnd(5) === 0) {
          add();
          if (rnd(2) === 0) booked.set(year, plan());
        }
      }
      expect([...booked.values()].reduce((s, v) => s + v, 0)).toBe(costCents - total);
    }
  });

  it("Ereignisschlüssel und Tage", () => {
    expect(depreciationEventKey("a1", 2477, 0)).toBe("DEPR:a1:2477:0");
    expect(disposalEventKey("a1")).toBe("DISP:a1");
    expect(cancelEventKey("a1")).toBe("CANCEL:a1");
    expect(assetDay("2477-07-01").toISOString()).toBe("2477-06-30T22:00:00.000Z");
    expectCode(() => assetDay("2477-02-30"), "VALIDATION");
  });

  it("Hinweis nur mit Zeilen", () => {
    expect(assetHint([])).toBeNull();
    expect(assetHint(["l1"])).toEqual({ code: "ASSET_CREATE", text: "Anlagegut anlegen", lineIds: ["l1"] });
  });
});
