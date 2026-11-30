import { describe, expect, it } from "vitest";
import { ACCOUNTING_CHARTS, CATEGORY_DIRECTIONS } from "@/schemas/accounting";
import { datevTemplateRows } from "@/domain/export/datev/templates";
import { categoryRows, chartRows, systemAccountNumber } from "@/domain/accounting/chart";
import { SYSTEM_KEYS } from "@/domain/accounting/chart/system-keys";
import { EUER_KEYS } from "@/domain/accounting/chart/euer-keys";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { TAX_CODES } from "@/domain/accounting/tax-code/codes";

describe.each(ACCOUNTING_CHARTS)("Kontenrahmen %s", (chart) => {
  const rows = chartRows(chart);
  const numbers = rows.flatMap((r) => (r.number === null ? [] : [r.number]));

  it("keine doppelte Nummer, höchstens 4 Stellen", () => {
    expect(new Set(numbers).size).toBe(numbers.length);
    for (const n of numbers) {
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThanOrEqual(9999);
    }
  });

  it("enthält alle Konten der DATEV-Vorlage mit gleicher Nummer", () => {
    for (const t of datevTemplateRows(chart)) {
      if (t.account === null) continue;
      expect(numbers, `${t.kind} ${t.key}`).toContain(t.account);
    }
    expect(numbers).toContain(chart === "SKR03" ? 1200 : 1800);
    expect(numbers).toContain(chart === "SKR03" ? 1000 : 1600);
  });

  it("jeder Systemschlüssel ist genau einmal definiert (Nummer oder ausdrücklich null)", () => {
    for (const key of SYSTEM_KEYS) {
      expect(rows.filter((r) => r.systemKey === key), key).toHaveLength(1);
      const n = systemAccountNumber(chart, key);
      expect(n === null || typeof n === "number").toBe(true);
    }
  });

  it("Erlös-, Aufwands- und Steuerkonten tragen einen gültigen EÜR-Schlüssel", () => {
    for (const r of rows) {
      if (r.kind === "REVENUE" || r.kind === "EXPENSE" || r.kind === "TAX") {
        expect(r.euerKey, `${r.number} ${r.name}`).toBeDefined();
      }
      if (r.euerKey) expect(Object.keys(EUER_KEYS)).toContain(r.euerKey);
    }
  });

  it("Steuer-Systemschlüssel zeigen auf Steuerkonten, Geld-Schlüssel auf Geldkonten", () => {
    for (const r of rows) {
      if (r.systemKey && /^(VAT_|INPUT_VAT)/.test(r.systemKey)) expect(r.kind, r.systemKey).toBe("TAX");
      if (r.systemKey && ["BANK", "CASH", "TRANSIT"].includes(r.systemKey)) expect(r.kind, r.systemKey).toBe("MONEY");
    }
  });

  it("Eingangssteuer-Sonderkonten: 13b, ig. Erwerb 19 %, EUSt belegt; ig. Erwerb 7 % ausdrücklich null", () => {
    const n = (k: (typeof SYSTEM_KEYS)[number]) => systemAccountNumber(chart, k);
    const [v13, o13, vi, oi, eu] = chart === "SKR03" ? [1577, 1787, 1574, 1774, 1588] : [1407, 3837, 1404, 3804, 1433];
    expect([n("INPUT_VAT_13B_19"), n("VAT_OUT_13B_19"), n("INPUT_VAT_IGE_19"), n("VAT_OUT_IGE_19"), n("INPUT_VAT_EUST")]).toEqual([v13, o13, vi, oi, eu]);
    expect(n("INPUT_VAT_IGE_7")).toBeNull();
    expect(n("VAT_OUT_IGE_7")).toBeNull();
  });

  it("Automatikkonten der Vorlage sind gekennzeichnet", () => {
    for (const t of datevTemplateRows(chart)) {
      if (t.account === null || !t.label.endsWith("(AM)")) continue;
      expect(rows.find((r) => r.number === t.account)?.automatic, `${t.key}`).toBe(true);
    }
  });

  it("Standard-Steuerschlüssel der Konten existieren", () => {
    for (const r of rows) if (r.defaultTaxCode) expect(TAX_CODES).toContain(r.defaultTaxCode);
  });

  it("jede Kategorie verweist auf ein vorhandenes Konto oder null", () => {
    for (const c of categoryRows(chart)) {
      if (c.accountNumber !== null) expect(numbers, c.key).toContain(c.accountNumber);
    }
  });

  it("Kategoriekonto passt zur Richtung", () => {
    const want: Record<string, string> = { INCOME: "REVENUE", PRIVATE: "PRIVATE", EXPENSE: "EXPENSE", ASSET: "ASSET" };
    for (const c of categoryRows(chart)) {
      const acc = rows.find((r) => r.number === c.accountNumber);
      if (acc && want[c.direction]) expect(acc.kind, c.key).toBe(want[c.direction]);
    }
  });
});

describe("Kontenrahmen im Vergleich", () => {
  it("gleiche Zeilenzahl, Systemschlüssel, EÜR-Schlüssel und Art je Zeile", () => {
    const a = chartRows("SKR03");
    const b = chartRows("SKR04");
    expect(a.length).toBe(b.length);
    a.forEach((r, i) => {
      expect(b[i].systemKey).toBe(r.systemKey);
      expect(b[i].euerKey).toBe(r.euerKey);
      expect(b[i].kind).toBe(r.kind);
    });
  });

  it("Stichprobe Systemkonten", () => {
    expect(systemAccountNumber("SKR03", "BANK")).toBe(1200);
    expect(systemAccountNumber("SKR03", "VAT_OUT_19")).toBe(1776);
    expect(systemAccountNumber("SKR04", "VAT_OUT_19")).toBe(3806);
    expect(systemAccountNumber("SKR03", "INPUT_VAT_19")).toBe(1576);
    expect(systemAccountNumber("SKR04", "INPUT_VAT_19")).toBe(1406);
  });
});

describe("Systemkategorien", () => {
  it("mindestens 40, eindeutige Schlüssel, gültige Richtung und Steuerschlüssel", () => {
    expect(SYSTEM_CATEGORIES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(SYSTEM_CATEGORIES.map((c) => c.key)).size).toBe(SYSTEM_CATEGORIES.length);
    for (const c of SYSTEM_CATEGORIES) {
      expect(CATEGORY_DIRECTIONS).toContain(c.direction);
      if (c.defaultTaxCode) expect(TAX_CODES).toContain(c.defaultTaxCode);
      expect(c.deductibleBasisPoints).toBeGreaterThanOrEqual(0);
      expect(c.deductibleBasisPoints).toBeLessThanOrEqual(10000);
    }
  });

  it("Bewirtung 70/30 auf zwei Konten, abzugsfähiger Anteil je Zeile (keine doppelte Kürzung), Miete/Versicherung/Beiträge wiederkehrend", () => {
    const by = new Map(SYSTEM_CATEGORIES.map((c) => [c.key, c]));
    expect(by.get("BEWIRTUNG_ABZ")).toMatchObject({ deductibleBasisPoints: 10000, account: { skr03: 4650, skr04: 6640 } });
    expect(by.get("BEWIRTUNG_NICHT_ABZ")).toMatchObject({ deductibleBasisPoints: 0, account: { skr03: 4654, skr04: 6644 } });
    expect(by.get("GESCHENKE_NICHT_ABZ")).toMatchObject({ deductibleBasisPoints: 0, defaultTaxCode: "VST_NICHT_ABZ" });
    expect(by.get("GESCHENKE_ABZ")).toMatchObject({ deductibleBasisPoints: 10000 });
    // Alle übrigen Kategorien voll abzugsfähig.
    const partial = SYSTEM_CATEGORIES.filter((c) => c.deductibleBasisPoints !== 10000).map((c) => c.key).sort();
    expect(partial).toEqual(["BEWIRTUNG_NICHT_ABZ", "GESCHENKE_NICHT_ABZ"]);
    for (const k of ["MIETE", "VERSICHERUNGEN", "BEITRAEGE"]) expect(by.get(k)?.recurring, k).toBe(true);
  });
});
