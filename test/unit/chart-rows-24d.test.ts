import { describe, expect, it } from "vitest";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";
import { categoryRows, chartRows } from "@/domain/accounting/chart";
import { EUER_KEYS } from "@/domain/accounting/chart/euer-keys";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { TAX_CODES } from "@/domain/accounting/tax-code/codes";

/**
 * Zeilen aus Plan 24d D17, Nummer und Bezeichnung gegen l10n_de 17.0 (account.account-de_skr03.csv / -de_skr04.csv, 2026-11-30).
 * [SKR03, SKR04 (null = nicht eindeutig belegt), Bezeichnung, Art, EÜR-Schlüssel, Steuerschlüssel]
 */
const D17: readonly (readonly [number, number | null, string, string, string, string | undefined])[] = [
  [4830, 6220, "Abschreibungen auf Sachanlagen (ohne AfA auf Kfz und Gebäude)", "EXPENSE", "BA_AFA_BEWEGLICH", undefined],
  [4832, 6222, "Abschreibungen auf Kfz", "EXPENSE", "BA_AFA_BEWEGLICH", undefined],
  [4822, 6200, "Abschreibungen auf immaterielle Vermögensgegenstände", "EXPENSE", "BA_AFA_IMMATERIELL", undefined],
  [4862, 6264, "Abschreibungen auf den Sammelposten Wirtschaftsgüter", "EXPENSE", "BA_SAMMELPOSTEN", undefined],
  [485, 675, "Wirtschaftsgüter (Sammelposten)", "ASSET", "NEUTRAL_ANLAGE", undefined],
  [480, 670, "Geringwertige Wirtschaftsgüter", "ASSET", "NEUTRAL_ANLAGE", undefined],
  [300, 500, "Andere Anlagen, Betriebs- und Geschäftsausstattung", "ASSET", "NEUTRAL_ANLAGE", undefined],
  [2310, 6895, "Anlagenabgänge Sachanlagen (Restbuchwert bei Buchverlust)", "EXPENSE", "BA_RESTBUCHWERT", undefined],
  [2315, 4855, "Anlagenabgänge Sachanlagen (Restbuchwert bei Buchgewinn)", "EXPENSE", "BA_RESTBUCHWERT", undefined],
  [8820, 4845, "Erlöse aus Verkäufen Sachanlagevermögen 19 % USt (bei Buchgewinn)", "REVENUE", "BE_ANLAGE_ABGANG", "UST19"],
  [8801, 6885, "Erlöse aus Verkäufen Sachanlagevermögen 19 % USt (bei Buchverlust)", "REVENUE", "BE_ANLAGE_ABGANG", "UST19"],
  [8910, 4620, "Entnahme durch den Unternehmer für Zwecke außerhalb des Unternehmens (Waren) 19 % USt", "REVENUE", "BE_ENTNAHME_SONST", "UST19"],
  [8915, null, "Entnahme durch den Unternehmer für Zwecke außerhalb des Unternehmens (Waren) 7 % USt", "REVENUE", "BE_ENTNAHME_SONST", "UST7"],
  [8921, 4645, "Verwendung von Gegenständen für Zwecke außerhalb des Unternehmens 19 % USt (Kfz-Nutzung)", "REVENUE", "BE_ENTNAHME_KFZ", "UST19"],
  [8924, 4639, "Verwendung von Gegenständen für Zwecke außerhalb des Unternehmens ohne USt (Kfz-Nutzung)", "REVENUE", "BE_ENTNAHME_KFZ", undefined],
  [8922, 4646, "Verwendung von Gegenständen für Zwecke außerhalb des Unternehmens 19 % USt (Telefon-Nutzung)", "REVENUE", "BE_ENTNAHME_SONST", "UST19"],
  [8925, 4660, "Unentgeltliche Erbringung einer sonstigen Leistung 19 % USt", "REVENUE", "BE_ENTNAHME_SONST", "UST19"],
  [8932, 4650, "Unentgeltliche Erbringung einer sonstigen Leistung 7 % USt", "REVENUE", "BE_ENTNAHME_SONST", "UST7"],
  [8929, 4659, "Unentgeltliche Erbringung einer sonstigen Leistung ohne USt", "REVENUE", "BE_ENTNAHME_SONST", undefined],
];

describe.each(ACCOUNTING_CHARTS)("Kontenzeilen Plan 24d, %s", (chart) => {
  const rows = chartRows(chart);
  const idx = chart === "SKR03" ? 0 : 1;

  it.each(D17.map((r) => [r[idx] ?? `null (${r[2]})`, r] as const))("Zeile %s mit Nummer, Bezeichnung, Art und Schlüsseln aus D17", (_label, r) => {
    const [, , name, kind, euerKey, tax] = r;
    const number = r[idx];
    const row = rows.find((x) => x.name === name);
    expect(row, name).toBeDefined();
    expect(row?.number).toBe(number);
    expect(row?.kind).toBe(kind);
    expect(row?.euerKey).toBe(euerKey);
    expect(row?.defaultTaxCode).toBe(tax);
    expect(row?.systemKey).toBeUndefined();
  });

  it("SKR04-Wertabgabe Waren 7 % ist ausdrücklich null (Liste nicht eindeutig)", () => {
    const row = rows.find((x) => x.name.includes("(Waren) 7 % USt"));
    expect(row).toBeDefined();
    if (chart === "SKR04") expect(row?.number).toBeNull();
    else expect(row?.number).toBe(8915);
  });

  it("neue Nummern kollidieren mit keiner anderen Zeile", () => {
    const numbers = rows.flatMap((r) => (r.number === null ? [] : [r.number]));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("Systemkategorien der Plan-Ergänzung verweisen nur auf vorhandene Zeilen passender Art", () => {
    const wantKind: Record<string, string> = { ASSET: "ASSET", INCOME: "REVENUE", WITHDRAWAL: "REVENUE" };
    const keys = [
      "ANLAGE_BGA", "ANLAGE_GWG", "ANLAGE_SAMMELPOSTEN", "ANLAGENVERKAUF_19", "WERTABGABE_WAREN_19", "WERTABGABE_WAREN_7", "WERTABGABE_KFZ_19",
      "WERTABGABE_KFZ_OHNE", "WERTABGABE_TELEFON_19", "WERTABGABE_LEISTUNG_19", "WERTABGABE_LEISTUNG_7", "WERTABGABE_LEISTUNG_OHNE",
    ];
    const cats = categoryRows(chart);
    for (const k of keys) {
      const c = cats.find((x) => x.key === k);
      expect(c, k).toBeDefined();
      if (c?.accountNumber === null) {
        expect(chart === "SKR04" && k === "WERTABGABE_WAREN_7", k).toBe(true);
        continue;
      }
      const row = rows.find((r) => r.number === c?.accountNumber);
      expect(row, k).toBeDefined();
      expect(row?.kind, k).toBe(wantKind[c?.direction ?? ""]);
    }
  });

  it("alle EÜR- und Steuerschlüssel der neuen Zeilen existieren", () => {
    for (const r of D17) {
      expect(Object.keys(EUER_KEYS)).toContain(r[4]);
      if (r[5]) expect(TAX_CODES).toContain(r[5]);
    }
  });
});

describe("Systemkategorien Plan 24d", () => {
  const by = (k: string) => SYSTEM_CATEGORIES.find((c) => c.key === k);

  it("Richtung, Steuerschlüssel und Belegpflicht", () => {
    for (const k of ["ANLAGE_BGA", "ANLAGE_GWG", "ANLAGE_SAMMELPOSTEN"]) {
      expect(by(k)?.direction, k).toBe("ASSET");
      expect(by(k)?.receiptRequired, k).toBe(true);
    }
    expect(by("ANLAGENVERKAUF_19")?.direction).toBe("INCOME");
    expect(by("ANLAGENVERKAUF_19")?.defaultTaxCode).toBe("UST19");
    const expected: Record<string, string | null> = {
      WERTABGABE_WAREN_19: "UST19",
      WERTABGABE_WAREN_7: "UST7",
      WERTABGABE_KFZ_19: "UST19",
      WERTABGABE_KFZ_OHNE: null,
      WERTABGABE_TELEFON_19: "UST19",
      WERTABGABE_LEISTUNG_19: "UST19",
      WERTABGABE_LEISTUNG_7: "UST7",
      WERTABGABE_LEISTUNG_OHNE: null,
    };
    for (const [k, tax] of Object.entries(expected)) {
      expect(by(k)?.direction, k).toBe("WITHDRAWAL");
      expect(by(k)?.defaultTaxCode, k).toBe(tax);
      expect(by(k)?.receiptRequired, k).toBe(false);
    }
  });
});
