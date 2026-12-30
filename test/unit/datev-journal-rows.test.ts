/** Journalbuchung → Zeilen des DATEV-Stapels: Automatikkonto, Steuerschlüssel, getrennte Steuer; je Konto gleich dem Journal. */
import { describe, expect, it } from "vitest";
import { chartRows } from "@/domain/accounting/chart";
import { datevAutomaticCode } from "@/domain/accounting/chart/datev-automatic";
import { batchRows, simulate, type RowSourceLine } from "@/domain/accounting/datev/rows";

const TAX03 = new Set([1571, 1572, 1574, 1576, 1577, 1588, 1761, 1766, 1771, 1772, 1774, 1776, 1787]);
const ctx = { chart: "SKR03" as "SKR03" | "SKR04", taxAccounts: TAX03 };
const SKR04 = { chart: "SKR04" as const, taxAccounts: new Set([1401, 1402, 1404, 1406, 1407, 3801, 3802, 3804, 3806, 3837]) };

const line = (account: number, side: "D" | "C", amountCents: number, taxCode: string | null = null, extra: Partial<RowSourceLine> = {}): RowSourceLine => ({ account, side, amountCents, taxCode, vatKz: null, ...extra });

/** Kurzform: Konto, Gegenkonto, Seite, Betrag, Schlüssel. */
function run(lines: RowSourceLine[], c = ctx) {
  const r = batchRows(c, lines);
  // Gegenprobe unabhängig von der Prüfung im Code.
  const want = new Map<string, number>();
  for (const l of lines) {
    const id = l.person === undefined ? `S${l.account}` : `P${l.person}`;
    want.set(id, (want.get(id) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
  }
  const nonZero = (m: ReadonlyMap<string, number>) => Object.fromEntries([...m].filter(([, v]) => v !== 0).sort());
  expect(nonZero(simulate(c.chart, r.rows))).toEqual(nonZero(want));
  return { rows: r.rows.map((x) => [x.account, x.counterAccount, x.side, x.cents, x.buKey]), openKz: r.openKz };
}

const debtor = { person: 10001 };
const creditor = { person: 70001 };

describe("Zeilen des DATEV-Stapels", () => {
  it("Automatikkonto: brutto ohne Schlüssel", () => {
    expect(run([line(1400, "D", 11900, null, debtor), line(8400, "C", 10000, "UST19"), line(1776, "C", 1900, "UST19", { vatKz: "81" })])).toEqual({ rows: [[10001, 8400, "S", 11900, null]], openKz: [] });
  });

  it("Konto ohne Automatik: brutto mit Schlüssel 9, 8, 3 und 2", () => {
    expect(run([line(4930, "D", 10000, "VST19"), line(1576, "D", 1900, "VST19", { vatKz: "66" }), line(1600, "C", 11900, null, creditor)])).toEqual({ rows: [[70001, 4930, "H", 11900, "0009"]], openKz: [] });
    expect(run([line(4940, "D", 10000, "VST7"), line(1571, "D", 700, "VST7", { vatKz: "66" }), line(1200, "C", 10700)]).rows).toEqual([[1200, 4940, "H", 10700, "0008"]]);
    expect(run([line(1200, "D", 11900), line(8499, "C", 10000, "UST19"), line(1776, "C", 1900, "UST19", { vatKz: "81" })]).rows).toEqual([[1200, 8499, "S", 11900, "0003"]]);
    expect(run([line(1200, "D", 10700), line(8499, "C", 10000, "UST7"), line(1771, "C", 700, "UST7", { vatKz: "86" })]).rows).toEqual([[1200, 8499, "S", 10700, "0002"]]);
  });

  it("§ 13b und ig. Erwerb: netto mit 506, 511, 19 und 18", () => {
    const self = (code: string, input: number, owed: number, tax: number) => run([line(4900, "D", 10000, code), line(owed, "C", tax, code, { vatKz: "46" }), line(input, "D", tax, code, { vatKz: "67" }), line(1600, "C", 10000, null, creditor)]);
    expect(self("RC13B_EU", 1577, 1787, 1900)).toEqual({ rows: [[70001, 4900, "H", 10000, "0506"]], openKz: [] });
    expect(self("RC13B_OTHER", 1577, 1787, 1900).rows).toEqual([[70001, 4900, "H", 10000, "0511"]]);
    expect(self("IGE19", 1574, 1774, 1900).rows).toEqual([[70001, 4900, "H", 10000, "0019"]]);
    expect(self("IGE7", 1572, 1772, 700).rows).toEqual([[70001, 4900, "H", 10000, "0018"]]);
  });

  it("SKR04: Automatikkonto, Vorsteuerschlüssel, § 13b und Wertabgabe des Kleinunternehmers", () => {
    expect(run([line(1200, "D", 11900, null, debtor), line(4400, "C", 10000, "UST19"), line(3806, "C", 1900, "UST19", { vatKz: "81" })], SKR04)).toEqual({ rows: [[10001, 4400, "S", 11900, null]], openKz: [] });
    expect(run([line(6815, "D", 10000, "VST19"), line(1406, "D", 1900, "VST19", { vatKz: "66" }), line(3300, "C", 11900, null, creditor)], SKR04).rows).toEqual([[70001, 6815, "H", 11900, "0009"]]);
    expect(run([line(5900, "D", 10000, "RC13B_EU"), line(3837, "C", 1900, "RC13B_EU", { vatKz: "46" }), line(1407, "D", 1900, "RC13B_EU", { vatKz: "67" }), line(3300, "C", 10000, null, creditor)], SKR04)).toEqual({ rows: [[70001, 5900, "H", 10000, "0506"]], openKz: [] });
    expect(run([line(2100, "D", 10000), line(4620, "C", 10000, "UST0_KU")], SKR04).rows).toEqual([[2100, 4620, "S", 10000, "0040"]]);
  });

  it("Kleinunternehmer mit § 13b: getrennte Zeilen ohne Vorsteuer, Kennzahl als Hinweis", () => {
    const r = run([line(4900, "D", 10000, "RC13B_EU"), line(1787, "C", 1900, "RC13B_EU", { vatKz: "46" }), line(4900, "D", 1900, "RC13B_EU"), line(1600, "C", 10000, null, creditor)]);
    expect(r.rows.every((x) => x[4] === null)).toBe(true);
    expect(r.openKz).toEqual(["46"]);
  });

  it("Wertabgabe: 19 % über das Automatikkonto, Kleinunternehmer mit aufgehobener Automatik und ohne Steuer", () => {
    expect(run([line(1880, "D", 11900), line(8910, "C", 10000, "UST19"), line(1776, "C", 1900, "UST19", { vatKz: "81" })]).rows).toEqual([[1880, 8910, "S", 11900, null]]);
    expect(run([line(1880, "D", 10000), line(8910, "C", 10000, "UST0_KU")]).rows).toEqual([[1880, 8910, "S", 10000, "0040"]]);
    expect(run([line(1880, "D", 10000), line(8924, "C", 10000)]).rows).toEqual([[1880, 8924, "S", 10000, null]]);
  });

  it("Ist-Versteuerung: Netto und nicht fällige Steuer getrennt, Umbuchung nennt die Kennzahl", () => {
    expect(run([line(1400, "D", 11900, null, debtor), line(8400, "C", 10000, "UST19"), line(1766, "C", 1900, "UST19")]).rows).toEqual([[10001, 8400, "S", 10000, "0040"], [10001, 1766, "S", 1900, null]]);
    expect(run([line(1766, "D", 1900, "UST19"), line(1776, "C", 1900, "UST19", { vatKz: "81" })])).toEqual({ rows: [[1766, 1776, "S", 1900, null]], openKz: ["81"] });
  });

  it("steuerfrei: passendes Automatikkonto trägt die Kennzahl, ein anderes Konto nicht", () => {
    expect(run([line(1400, "D", 10000, null, debtor), line(8125, "C", 10000, "UST0_IGL", { vatKz: "41" })])).toEqual({ rows: [[10001, 8125, "S", 10000, null]], openKz: [] });
    expect(run([line(1400, "D", 10000, null, debtor), line(8499, "C", 10000, "UST0_IGL", { vatKz: "41" })])).toEqual({ rows: [[10001, 8499, "S", 10000, null]], openKz: ["41"] });
  });

  it("Skonto, Storno und Schlussrechnung mit Abschlag", () => {
    expect(run([line(1200, "D", 11662), line(8736, "D", 200, "UST19"), line(1776, "D", 38, "UST19", { vatKz: "81" }), line(1400, "C", 11900, null, debtor)]).rows).toEqual([[10001, 8736, "H", 238, null], [10001, 1200, "H", 11662, null]]);
    expect(run([line(1400, "C", 11900, null, debtor), line(8400, "D", 10000, "UST19"), line(1776, "D", 1900, "UST19", { vatKz: "81" })]).rows).toEqual([[10001, 8400, "H", 11900, null]]);
    const r = run([line(1400, "D", 59500, null, debtor), line(8400, "C", 100000, "UST19"), line(1776, "C", 19000, "UST19", { vatKz: "81" }), line(1718, "D", 50000, "UST19"), line(1776, "D", 9500, "UST19", { vatKz: "81" })]);
    expect(r.rows).toEqual([[10001, 8400, "S", 59500, null], [10001, 8400, "S", 59500, null], [10001, 1718, "H", 59500, null]]);
  });

  it("Rundung: mehrere Positionen, abweichende Belegsteuer und geteilte Gegenkonten bleiben centgenau", () => {
    expect(run([line(4930, "D", 333, "VST19"), line(4940, "D", 333, "VST19"), line(4980, "D", 333, "VST19"), line(1576, "D", 190, "VST19"), line(1600, "C", 1189, null, creditor)]).rows).toHaveLength(4);
    expect(run([line(4930, "D", 10000, "VST19"), line(1576, "D", 1902, "VST19"), line(1200, "C", 11902)]).rows).toEqual([[1200, 4930, "H", 11900, "0009"], [1576, 1200, "S", 2, null]]);
    run([line(1200, "D", 4001), line(1000, "D", 3333), line(1360, "D", 4566), line(8400, "C", 10000, "UST19"), line(1776, "C", 1900, "UST19")]);
  });

  it("Beträge aller Größen ergeben je Konto das Journal", () => {
    for (let net = 1; net < 4000; net += 7) {
      const tax = Math.floor((net * 19 + 50) / 100);
      const lines = [line(1200, "D", net + tax), line(8400, "C", net, "UST19"), ...(tax > 0 ? [line(1776, "C", tax, "UST19", { vatKz: "81" })] : [])];
      expect(run(lines).rows).toEqual([[1200, 8400, "S", net + tax, null]]);
    }
  });

  it("eine unausgeglichene Buchung bricht ab", () => {
    expect(() => batchRows(ctx, [line(1200, "D", 100), line(8400, "C", 90)])).toThrow();
  });

  it("automatic im Kontenrahmen folgt den Kontofunktionen", () => {
    for (const chart of ["SKR03", "SKR04"] as const) {
      for (const r of chartRows(chart)) {
        if (r.number === null) continue;
        const code = datevAutomaticCode(chart, r.number);
        expect([chart, r.number, r.automatic === true]).toEqual([chart, r.number, code !== undefined]);
        // Automatik und Standardschlüssel des Kontos widersprechen sich nie.
        if (code && r.defaultTaxCode) expect([r.number, r.defaultTaxCode]).toEqual([r.number, code]);
      }
    }
  });
});
