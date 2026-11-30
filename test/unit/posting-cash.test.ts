import { describe, expect, it } from "vitest";
import { cashRunningCheck, planCashEntry, type CashEntryInput } from "@/domain/accounting/posting/cash";
import type { ManualAccount, ManualCategory } from "@/domain/accounting/posting/manual";
import { categoryRows, chartRows } from "@/domain/accounting/chart";
import { validateEntryDraft } from "@/domain/accounting/journal/draft";
import { AccountingError } from "@/domain/accounting/errors";

// Testjahr 2459 (rein).
const accounts: ManualAccount[] = chartRows("SKR03")
  .filter((r): r is typeof r & { number: number } => r.number !== null)
  .map((r) => ({ number: r.number, kind: r.kind, systemKey: r.systemKey ?? null, archived: false }));
const categories: ManualCategory[] = categoryRows("SKR03").map((c) => ({
  key: c.key,
  direction: c.direction,
  accountNumber: c.accountNumber,
  defaultTaxCode: c.defaultTaxCode,
  deductibleBasisPoints: c.deductibleBasisPoints,
  archived: false,
}));

function plan(over: Partial<CashEntryInput> = {}, key = "PORTO") {
  return planCashEntry({
    direction: "OUT",
    amountCents: 11900,
    day: "2459-05-10",
    category: categories.find((c) => c.key === key),
    cashAccount: 1000,
    accounts,
    cashEntryId: "cash-2459-0001",
    text: "Kasse",
    ...over,
  });
}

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

describe("Kassenbuchung", () => {
  it("Ausgabe mit Vorsteuer: Herkunft CASH, Id = Kassenbucheintrag, Soll = Haben", () => {
    const d = plan({ taxCode: "VST19" }, "BUEROBEDARF");
    expect(d.origin).toBe("CASH");
    expect(d.originId).toBe("cash-2459-0001");
    expect(d.lines.find((l) => l.accountNumber === 1000)).toMatchObject({ side: "C", amountCents: 11900 });
    expect(d.lines.find((l) => l.vatKz === "66")).toMatchObject({ side: "D", amountCents: 1900 });
    expect(validateEntryDraft(d).totalCents).toBe(11900);
  });

  it("Einnahme mit Umsatzsteuer: Kasse im Soll, Kennzahl an der Steuerzeile", () => {
    const d = plan({ direction: "IN", taxCode: "UST19" }, "EINNAHME_19");
    expect(d.lines.find((l) => l.accountNumber === 1000)).toMatchObject({ side: "D", amountCents: 11900 });
    expect(d.lines.find((l) => l.vatKz === "81")).toMatchObject({ side: "C", amountCents: 1900, vatBaseCents: 10000 });
    validateEntryDraft(d);
  });

  it("Richtung wie D8, Anlagenkauf nur als Ausgabe (Plan 24d D8)", () => {
    expectCode(() => plan({ direction: "IN" }, "PORTO"), "BANK_DIRECTION_MISMATCH");
    expectCode(() => plan({ direction: "OUT", taxCode: "UST19" }, "EINNAHME_19"), "BANK_DIRECTION_MISMATCH");
    expectCode(() => plan({ direction: "IN" }, "ANLAGE_PKW"), "BANK_DIRECTION_MISMATCH");
    const asset = plan({ amountCents: 119_000 }, "ANLAGE_BUEROEINRICHTUNG");
    expect(asset.lines).toEqual([
      expect.objectContaining({ accountNumber: 420, side: "D", amountCents: 100_000, taxCode: "VST19" }),
      expect.objectContaining({ accountNumber: 1576, side: "D", amountCents: 19_000, vatKz: "66" }),
      expect.objectContaining({ accountNumber: 1000, side: "C", amountCents: 119_000 }),
    ]);
    validateEntryDraft(asset);
    expectCode(() => plan({ cashEntryId: " " }), "ORIGIN_MISSING");
    expectCode(() => plan({ amountCents: 0 }), "AMOUNT_INVALID");
  });

  it("Privateinlage in die Kasse (IN), Privatentnahme (OUT)", () => {
    validateEntryDraft(plan({ direction: "IN" }, "PRIVATEINLAGE"));
    validateEntryDraft(plan({ direction: "OUT" }, "PRIVATENTNAHME"));
    expectCode(() => plan({ direction: "OUT" }, "PRIVATEINLAGE"), "BANK_DIRECTION_MISMATCH");
  });
});

describe("Kassenstand laufend", () => {
  const days = [
    { day: "2459-05-01", deltaCents: 10000 },
    { day: "2459-05-05", deltaCents: -4000 },
    { day: "2459-05-09", deltaCents: -5000 },
  ];

  it("Eintrag am Ende, der im Plus bleibt, ist ok", () => {
    expect(cashRunningCheck(days, "2459-05-10", -1000)).toEqual({ ok: true });
  });

  it("Eintrag, der die Kasse am eigenen Tag negativ macht", () => {
    expect(cashRunningCheck(days, "2459-05-10", -1500)).toEqual({ ok: false, code: "CASH_NEGATIVE", day: "2459-05-10" });
  });

  it("rückdatierte Ausgabe lässt einen späteren Tag negativ werden: erster betroffener Tag", () => {
    // 10000 -4000(05-05) = 6000; Ausgabe -2000 am 05-03 -> 05-09: 10000-2000-4000-5000 = -1000
    expect(cashRunningCheck(days, "2459-05-03", -2000)).toEqual({ ok: false, code: "CASH_NEGATIVE", day: "2459-05-09" });
  });

  it("rückdatierte Einnahme macht nichts negativ; frühere negative Tage vor dem Eintrag zählen nicht", () => {
    expect(cashRunningCheck(days, "2459-05-03", 500)).toEqual({ ok: true });
    const negativeEarly = [{ day: "2459-04-01", deltaCents: -100 }, { day: "2459-04-02", deltaCents: 5000 }];
    expect(cashRunningCheck(negativeEarly, "2459-04-20", -100)).toEqual({ ok: true });
  });

  it("mehrere Einträge am selben Tag werden zusammengerechnet; Anfangsbestand", () => {
    expect(cashRunningCheck([{ day: "2459-06-01", deltaCents: 1000 }, { day: "2459-06-01", deltaCents: -500 }], "2459-06-01", -600)).toEqual({ ok: false, code: "CASH_NEGATIVE", day: "2459-06-01" });
    expect(cashRunningCheck([], "2459-06-01", -600, 1000)).toEqual({ ok: true });
    expect(cashRunningCheck([], "2459-06-01", -1)).toEqual({ ok: false, code: "CASH_NEGATIVE", day: "2459-06-01" });
  });

  it("Einlage oder Korrektur bei bereits negativem Bestand wird nicht abgelehnt", () => {
    const negative = [{ day: "2459-07-01", deltaCents: -100 }];
    expect(cashRunningCheck(negative, "2459-07-02", 50)).toEqual({ ok: true });
    expect(cashRunningCheck(negative, "2459-07-02", 0)).toEqual({ ok: true });
    expect(cashRunningCheck(negative, "2459-07-02", -1)).toEqual({ ok: false, code: "CASH_NEGATIVE", day: "2459-07-02" });
  });

  it("Genau Null ist erlaubt", () => {
    expect(cashRunningCheck(days, "2459-05-10", -1000 + 0)).toEqual({ ok: true });
    expect(cashRunningCheck([{ day: "2459-06-01", deltaCents: 700 }], "2459-06-02", -700)).toEqual({ ok: true });
  });
});
