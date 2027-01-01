import { describe, expect, it } from "vitest";
import { analyzeSeries, subtract, type NumberCounter, type SeriesInput } from "@/domain/audit/controls/number-series";
import { readRangeLog } from "@/domain/audit/controls/number-read";

const PATTERN = "{PREFIX}{YYYY}-{SEQ}";
const num = (year: number, seq: number): string => `RE-${year}-${String(seq).padStart(4, "0")}`;
const counter = (year: number, currentValue: number, extra: Partial<NumberCounter> = {}): NumberCounter => ({ pattern: PATTERN, prefix: "RE-", yearly: year !== 0, year, currentValue, seqPadding: 4, active: true, ...extra });
const run = (input: Partial<SeriesInput>) => analyzeSeries({ numbers: [], patterns: [], counters: [], jumps: [], explanations: [], ...input });
const seq = (year: number, from: number, to: number, without: number[] = []): string[] => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((n) => !without.includes(n)).map((n) => num(year, n));

describe("Nummernkreise: Lücken und Doppelte", () => {
  it("lückenlos, zwei Jahre mit Neubeginn", () => {
    const r = run({ numbers: [...seq(2025, 1, 30), ...seq(2026, 1, 12)], counters: [counter(2025, 30), counter(2026, 12)] });
    expect(r).toEqual({ gaps: [], explained: 0, duplicates: [], foreign: 0 });
  });

  it("nennt die fehlende Nummer wie auf dem Beleg und fasst Nachbarn zusammen", () => {
    const r = run({ numbers: seq(2026, 1, 12, [4, 8, 9]), counters: [counter(2026, 12)] });
    expect(r.gaps.map((g) => [g.fromNumber, g.toNumber, g.count])).toEqual([["RE-2026-0004", "RE-2026-0004", 1], ["RE-2026-0008", "RE-2026-0009", 2]]);
  });

  it("Beginn mitten im Kreis ist erlaubt, im Folgejahr beginnt der Kreis bei 1", () => {
    expect(run({ numbers: seq(2025, 417, 430), counters: [counter(2025, 430)] }).gaps).toEqual([]);
    const r = run({ numbers: [...seq(2025, 417, 430), ...seq(2026, 3, 5)], counters: [counter(2025, 430), counter(2026, 5)] });
    expect(r.gaps.map((g) => [g.fromNumber, g.toNumber])).toEqual([["RE-2026-0001", "RE-2026-0002"]]);
  });

  it("Zähler weiter als die höchste Nummer: am Ende fehlt etwas", () => {
    const r = run({ numbers: seq(2026, 1, 5), counters: [counter(2026, 7)] });
    expect(r.gaps.map((g) => [g.fromNumber, g.toNumber])).toEqual([["RE-2026-0006", "RE-2026-0007"]]);
  });

  it("Zähler hat vergeben, aber kein Beleg ist da", () => {
    expect(run({ counters: [counter(2026, 1)] }).gaps.map((g) => g.fromNumber)).toEqual(["RE-2026-0001"]);
    expect(run({ counters: [counter(2026, 0)] }).gaps).toEqual([]);
  });

  it("vorgestellter Zähler und Erklärung decken nur ihren Bereich", () => {
    const key = `RE-|${PATTERN}|2026`;
    const numbers = [...seq(2026, 1, 3), ...seq(2026, 101, 110, [105, 106])];
    const jumped = run({ numbers, counters: [counter(2026, 110)], jumps: [{ from: 4, to: 100, year: 2026 }] });
    expect(jumped).toMatchObject({ explained: 97, gaps: [{ seriesKey: key, from: 105, to: 106 }] });
    expect(run({ numbers, counters: [counter(2026, 110)], jumps: [{ from: 4, to: 100, year: 2026 }], explanations: [{ seriesKey: key, from: 105, to: 106 }] })).toMatchObject({ explained: 99, gaps: [] });
    // Ein Sprung in einem anderen Jahr hilft nicht.
    expect(run({ numbers, counters: [counter(2026, 110)], jumps: [{ from: 4, to: 100, year: 2025 }] }).gaps[0]).toMatchObject({ from: 4, to: 100 });
  });

  it("fortlaufend über die Jahre: auch die Lücke am Jahreswechsel zählt", () => {
    const r = run({ numbers: [...seq(2025, 1, 30), ...seq(2026, 33, 35)], counters: [counter(0, 35)] });
    expect(r.gaps.map((g) => [g.from, g.to])).toEqual([[31, 32]]);
  });

  it("Umstellung von fortlaufend auf jährlich erzeugt keine erfundene Lücke", () => {
    const r = run({ numbers: [...seq(2025, 1, 30), ...seq(2026, 1, 3)], counters: [counter(0, 30, { active: false }), counter(2026, 3)] });
    expect(r.gaps).toEqual([]);
  });

  it("übernommene Nummern eines anderen Musters: nur Doppelte zählen", () => {
    const r = run({ numbers: ["ALT/7", "ALT/9", "ALT/9", ...seq(2026, 1, 2)], counters: [counter(2026, 2)] });
    expect(r).toMatchObject({ gaps: [], foreign: 2, duplicates: [{ number: "ALT/9", times: 2 }] });
  });

  it("Muster mit zweistelligem Jahr, Monat und fester Stellenzahl", () => {
    const pattern = "{PREFIX}{YY}{MM}/{SEQ:3}";
    const r = run({ numbers: ["R2601/001", "R2602/002", "R2602/004"], counters: [counter(2026, 4, { pattern, prefix: "R" })] });
    expect(r.gaps.map((g) => g.from)).toEqual([3]);
    expect(r.gaps[0].fromNumber).toBe("R2602/003");
  });

  it("Protokoll der Einstellungen: Muster und Sprung", () => {
    const at = new Date("2026-05-04T10:00:00Z");
    const before = { pattern: PATTERN, prefix: "RE-", yearlyReset: true, currentValue: 3 };
    const log = readRangeLog([{ at, diffJson: JSON.stringify({ before, after: { ...before, prefix: "R-", currentValue: 99 } }) }, { at, diffJson: "kaputt" }]);
    expect(log.jumps).toEqual([{ from: 4, to: 99, year: 2026 }]);
    expect(log.patterns.map((p) => p.prefix)).toEqual(["RE-", "R-"]);
    expect(readRangeLog([{ at, diffJson: JSON.stringify({ before, after: before }) }]).jumps).toEqual([]);
  });

  it("subtract teilt Bereiche", () => {
    expect(subtract({ from: 1, to: 10 }, [{ from: 3, to: 4 }, { from: 9, to: 20 }])).toEqual([{ from: 1, to: 2 }, { from: 5, to: 8 }]);
  });
});
