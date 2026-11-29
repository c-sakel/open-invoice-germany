import { describe, it, expect } from "vitest";
import { addPages, fitWithin, movePage, remainingPages, removePage } from "@/components/incoming/capture-ui";

describe("fitWithin", () => {
  it("verkleinert die lange Kante, Seitenverhaeltnis bleibt", () => {
    expect(fitWithin(4000, 3000, 2480)).toEqual({ width: 2480, height: 1860 });
    expect(fitWithin(3000, 4000, 2480)).toEqual({ width: 1860, height: 2480 });
  });
  it("vergroessert nie und ignoriert ungueltige Masse", () => {
    expect(fitWithin(1000, 800, 2480)).toEqual({ width: 1000, height: 800 });
    expect(fitWithin(2480, 100, 2480)).toEqual({ width: 2480, height: 100 });
    expect(fitWithin(0, 5000, 2480)).toEqual({ width: 0, height: 5000 });
  });
});

describe("Seitenliste", () => {
  it("umsortieren und entfernen", () => {
    expect(movePage(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(movePage(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
    expect(movePage(["a", "b"], 0, 5)).toEqual(["a", "b"]);
    expect(removePage(["a", "b", "c"], 1)).toEqual(["a", "c"]);
  });
  it("hoechstens 20 Seiten", () => {
    const full = Array.from({ length: 19 }, (_, i) => i);
    expect(remainingPages(full.length)).toBe(1);
    const res = addPages(full, [100, 101, 102]);
    expect(res.list.length).toBe(20);
    expect(res.list[19]).toBe(100);
    expect(res.dropped).toBe(2);
    expect(addPages([], [1]).dropped).toBe(0);
  });
});
