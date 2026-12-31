import { describe, it, expect } from "vitest";
import { MAX_IMAGE_DIMENSION } from "@/domain/incoming/limits";
import { addPages, captureMaxEdge, fitWithin, movePage, remainingPages, removePage, suggestDocType } from "@/components/incoming/capture-ui";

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

describe("captureMaxEdge (lange Kassenbons)", () => {
  it("A4/Foto: 2480; hohes Format ueber 2:1: 4000, beide unter der Server-Grenze", () => {
    expect(captureMaxEdge(3000, 4000)).toBe(2480);
    expect(captureMaxEdge(4000, 3000)).toBe(2480);
    expect(captureMaxEdge(1500, 3000)).toBe(2480); // genau 2:1 gilt noch nicht als hoch
    expect(captureMaxEdge(1200, 3600)).toBe(4000);
    expect(captureMaxEdge(3600, 1200)).toBe(4000);
    expect(captureMaxEdge(0, 5000)).toBe(2480);
    expect(captureMaxEdge(1200, 3600)).toBeLessThanOrEqual(MAX_IMAGE_DIMENSION);
    const bon = fitWithin(1500, 6000, captureMaxEdge(1500, 6000));
    expect(bon).toEqual({ width: 1000, height: 4000 });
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

describe("Vorschlag fuer den Belegtyp", () => {
  it("A4 und mehrere Seiten: Rechnung; schmaler Bon: Quittung", () => {
    expect(suggestDocType([{ width: 1754, height: 2480 }])).toBe("INVOICE");
    expect(suggestDocType([{ width: 2480, height: 1754 }])).toBe("INVOICE");
    expect(suggestDocType([{ width: 1000, height: 4000 }])).toBe("RECEIPT");
    expect(suggestDocType([{ width: 1000, height: 1050 }])).toBe("RECEIPT");
    expect(suggestDocType([{ width: 1000, height: 4000 }, { width: 1000, height: 4000 }])).toBe("INVOICE");
    expect(suggestDocType([])).toBe("INVOICE");
  });
});
