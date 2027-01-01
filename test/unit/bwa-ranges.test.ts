/**
 * Zuordnung der Erfolgskonten zu BWA und GuV: keine Überschneidung, jedes Erfolgskonto beider Kontenrahmen hat eine Zeile,
 * SKR03 und SKR04 führen denselben Sachverhalt in dieselbe Zeile, Stichproben gegen die Kontenrahmenbeschreibung.
 */
import { describe, expect, it } from "vitest";
import { chartRows } from "@/domain/accounting/chart";
import { BWA_RANGES, bwaLineOf, GUV_RANGES, guvLineOf } from "@/domain/accounting/report/bwa/ranges";
import { BWA_LAYOUT } from "@/domain/accounting/report/bwa/bwa";
import { GUV_LAYOUT } from "@/domain/accounting/report/bwa/guv";

const CHARTS = ["SKR03", "SKR04"] as const;

describe("Kontenbereiche", () => {
  for (const chart of CHARTS) {
    for (const [name, ranges] of [["BWA", BWA_RANGES[chart]], ["GuV", GUV_RANGES[chart]]] as const) {
      it(`${name} ${chart}: aufsteigend, ohne Überschneidung`, () => {
        let last = 0;
        for (const [from, to] of ranges) {
          expect(from, String(from)).toBeGreaterThan(last);
          expect(to, String(from)).toBeGreaterThanOrEqual(from);
          last = to;
        }
      });
    }
    it(`${chart}: jedes Erfolgskonto des Rahmens hat eine Zeile in BWA und GuV, andere Konten nur ausnahmsweise`, () => {
      const missing = chartRows(chart).filter((r) => r.number !== null && (r.kind === "REVENUE" || r.kind === "EXPENSE") && (bwaLineOf(chart, r.number) === null || guvLineOf(chart, r.number) === null));
      expect(missing.map((r) => `${r.number} ${r.name}`)).toEqual([]);
    });
  }

  it("SKR03 und SKR04: derselbe Sachverhalt steht in derselben Zeile (Ausnahmen belegt)", () => {
    const a = chartRows("SKR03");
    const b = chartRows("SKR04");
    const diff: string[] = [];
    a.forEach((r, i) => {
      const s = b[i];
      if (r.number === null || s === undefined || s.number === null || (r.kind !== "REVENUE" && r.kind !== "EXPENSE")) return;
      const x = [bwaLineOf("SKR03", r.number), guvLineOf("SKR03", r.number)].join("/");
      const y = [bwaLineOf("SKR04", s.number), guvLineOf("SKR04", s.number)].join("/");
      if (x !== y) diff.push(`${r.number}/${s.number} ${r.name}: ${x} ${y}`);
    });
    // Die Kontenrahmenbeschreibungen selbst weichen hier ab: „Sonstige Erträge“ ist in SKR03 neutral, in SKR04 betrieblich.
    expect(diff).toEqual(["2700/4830 Sonstige Erträge: neutral_ertrag/4 sonst_erloese/4"]);
  });

  it.each([
    ["SKR03", 8400, "umsatz", "1"],
    ["SKR03", 3400, "material", "5a"],
    ["SKR03", 3100, "material", "5b"],
    ["SKR03", 4120, "personal", "6a"],
    ["SKR03", 4130, "personal", "6b"],
    ["SKR03", 4210, "raum", "8"],
    ["SKR03", 4510, "betr_steuern", "16"],
    ["SKR03", 4360, "versicherung", "8"],
    ["SKR03", 4530, "kfz", "8"],
    ["SKR03", 4650, "werbung_reise", "8"],
    ["SKR03", 4830, "abschreibung", "7a"],
    ["SKR03", 4970, "sonst_kosten", "8"],
    ["SKR03", 2110, "zinsaufwand", "13"],
    ["SKR03", 4320, "steuern", "14"],
    ["SKR04", 4400, "umsatz", "1"],
    ["SKR04", 5400, "material", "5a"],
    ["SKR04", 5900, "material", "5b"],
    ["SKR04", 6020, "personal", "6a"],
    ["SKR04", 6110, "personal", "6b"],
    ["SKR04", 6310, "raum", "8"],
    ["SKR04", 7685, "betr_steuern", "16"],
    ["SKR04", 6400, "versicherung", "8"],
    ["SKR04", 6640, "werbung_reise", "8"],
    ["SKR04", 6220, "abschreibung", "7a"],
    ["SKR04", 7310, "zinsaufwand", "13"],
  ] as const)("%s %i steht in %s und Posten %s", (chart, account, bwa, guv) => {
    expect(bwaLineOf(chart, account)).toBe(bwa);
    expect(guvLineOf(chart, account)).toBe(guv);
  });

  it("längere Sachkonten zählen mit den ersten vier Stellen, unbelegte Nummern haben keine Zeile", () => {
    expect(bwaLineOf("SKR03", 84001)).toBe("umsatz");
    expect(guvLineOf("SKR04", 631000)).toBe("8");
    expect(bwaLineOf("SKR03", 2480)).toBeNull();
    expect(bwaLineOf("SKR03", 5000)).toBeNull();
    expect(guvLineOf("SKR03", 2260)).toBeNull();
  });

  it("jede Zeile der Tabellen kommt im Aufbau genau einmal vor und zählt im Ergebnis genau einmal", () => {
    const bwaLines = BWA_LAYOUT.filter((d) => !("of" in d)).map((d) => d.key);
    const guvLines = GUV_LAYOUT.filter((d) => d.type === "LINE").map((d) => d.key);
    for (const chart of CHARTS) {
      for (const [, , k] of BWA_RANGES[chart]) expect(bwaLines).toContain(k);
      for (const [, , k] of GUV_RANGES[chart]) expect(guvLines).toContain(k);
    }
    const last = BWA_LAYOUT[BWA_LAYOUT.length - 1];
    expect("of" in last && [...last.of].sort()).toEqual([...bwaLines].sort());
    expect([...GUV_LAYOUT[GUV_LAYOUT.length - 1].of].sort()).toEqual([...guvLines].sort());
  });
});
