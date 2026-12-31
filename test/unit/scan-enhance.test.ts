/** Beleg-Scanner: perspektivische Entzerrung, Verkleinern, Beleuchtungsausgleich und Rechnen in Abschnitten. */
import { describe, expect, it } from "vitest";
import { filterRows, inSlices, measureShading, toDetectImage, warpRows, type Pixels, type ScanFilter } from "@/lib/scan/enhance";
import { applyHomography, fullQuad, isUsableQuad, quadArea, targetSize, unitSquareTo, type Quad } from "@/lib/scan/geometry";
import { limitPixels, MAX_WORK_PIXELS, rotateQuad } from "@/lib/scan/photo";
import { ink, renderScene } from "../helpers/scan-image";

const QUAD: Quad = [
  { x: 62, y: 48 },
  { x: 246, y: 66 },
  { x: 228, y: 352 },
  { x: 40, y: 330 },
];

function image(width: number, height: number, at: (x: number, y: number) => [number, number, number]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...at(x, y), 255], (y * width + x) * 4);
  return { width, height, data };
}
const grey = (p: Pixels, x: number, y: number) => p.data[(Math.round(y) * p.width + Math.round(x)) * 4]!;

describe("Geometrie", () => {
  it("bildet die Ecken des Einheitsquadrats genau auf das Viereck ab", () => {
    const m = unitSquareTo(QUAD)!;
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
      const p = applyHomography(m, u!, v!);
      expect(p.x).toBeCloseTo(QUAD[i]!.x, 6);
      expect(p.y).toBeCloseTo(QUAD[i]!.y, 6);
    });
  });
  it("entartete, verdrehte und winzige Vierecke werden abgelehnt", () => {
    const p = { x: 5, y: 5 };
    expect(unitSquareTo([p, p, p, p])).toBeNull();
    expect(isUsableQuad(QUAD, 300, 400)).toBe(true);
    expect(isUsableQuad([QUAD[0], QUAD[2], QUAD[1], QUAD[3]], 300, 400)).toBe(false);
    expect(isUsableQuad([QUAD[3], QUAD[2], QUAD[1], QUAD[0]], 300, 400)).toBe(false);
    expect(isUsableQuad(fullQuad(10, 10), 300, 400)).toBe(false);
    expect(quadArea(fullQuad(30, 40))).toBe(1200);
  });
  it("Drehen beginnt an einer anderen Ecke und tauscht Breite und Hoehe", () => {
    const full = fullQuad(200, 100);
    expect(rotateQuad(full, 1)[0]).toEqual({ x: 0, y: 100 }); // im Uhrzeigersinn: unten links wandert nach oben links
    expect(targetSize(rotateQuad(full, 1))).toEqual({ width: 100, height: 200 });
    expect(rotateQuad(full, 4)).toEqual(full);
    expect(rotateQuad(rotateQuad(full, 1), -1)).toEqual(full);
  });
  it("Arbeitsbild: 12 bis 48 Megapixel werden auf hoechstens 9 verkleinert, kleine Bilder nie vergroessert", () => {
    for (const [w, h] of [[3024, 4032], [8064, 6048], [1200, 14000]] as const) {
      const s = limitPixels(w, h);
      expect(s.width * s.height).toBeLessThanOrEqual(MAX_WORK_PIXELS);
      expect(s.width / s.height / (w / h)).toBeCloseTo(1, 2);
    }
    expect(limitPixels(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe("Entzerren", () => {
  it("Schrift und Tabelle liegen nach dem Entzerren wieder gerade an der erwarteten Stelle", () => {
    const paper = { quad: QUAD, frame: true, text: false };
    const g = renderScene({ width: 300, height: 400, background: () => 40, paper });
    const src = image(300, 400, (x, y) => [g.data[y * 300 + x]!, g.data[y * 300 + x]!, g.data[y * 300 + x]!]);
    const size = targetSize(QUAD);
    const out = image(size.width, size.height, () => [0, 0, 0]);
    warpRows(src, unitSquareTo(QUAD)!, out, 0, size.height);
    let wrong = 0;
    let checked = 0;
    for (let y = 3; y < size.height - 3; y++) {
      for (let x = 3; x < size.width - 3; x++) {
        const here = [0, 0.5, 1].flatMap((dx) => [0, 0.5, 1].map((dy) => ink((x + dx) / size.width, (y + dy) / size.height, paper)));
        const near = [-2, 2].flatMap((d) => [ink((x + d + 0.5) / size.width, (y + 0.5) / size.height, paper), ink((x + 0.5) / size.width, (y + d + 0.5) / size.height, paper)]);
        if (here.every((v) => v === here[0]) && near.every((v) => v === here[0])) {
          checked++;
          if (grey(out, x, y) < 140 !== here[0]) wrong++;
        }
      }
    }
    expect(checked).toBeGreaterThan(30_000);
    expect(wrong).toBe(0);
  });
  it("ganzes Bild in gleicher Groesse bleibt unveraendert, um 90 Grad gedreht stimmt jeder Punkt", () => {
    const src = image(40, 30, (x, y) => [x * 6, y * 8, 100]);
    const same = image(40, 30, () => [0, 0, 0]);
    warpRows(src, unitSquareTo(fullQuad(40, 30))!, same, 0, 30);
    expect([...same.data]).toEqual([...src.data]);
    const turned = image(30, 40, () => [0, 0, 0]);
    warpRows(src, unitSquareTo(rotateQuad(fullQuad(40, 30), 1))!, turned, 0, 40);
    for (const [x, y] of [[0, 0], [29, 0], [5, 33]] as const) expect([...turned.data.slice((y * 30 + x) * 4, (y * 30 + x) * 4 + 2)]).toEqual([y * 6, (29 - x) * 8]);
  });
});

describe("Filter", () => {
  /** Papier mit starkem Schattenverlauf (100 % auf 45 %), Schrift mit `contrast` des Papiers und ein grosses dunkles Logo. */
  const page = (contrast: number, withLogo = true) =>
    image(600, 800, (x, y) => {
      const light = 1 - (0.55 * x) / 600;
      const isText = y > 300 && y % 20 < 4 && x % 12 < 7;
      const logo = withLogo && x > 60 && x < 180 && y > 40 && y < 120;
      const v = 235 * light * (logo ? 0.15 : isText ? contrast : 1);
      return [v, v * 0.97, v * 0.9];
    });
  const run = (p: Pixels, f: Exclude<ScanFilter, "original">) => {
    const s = measureShading(p);
    filterRows(p, s, f, 0, p.height);
    return p;
  };

  it.each(["color", "bw"] as const)("%s: Papier wird ueberall hell, normale Schrift bleibt dunkel, das Logo wird nicht aufgehellt", (f) => {
    const p = run(page(0.25), f);
    for (const x of [30, 300, 570]) {
      expect(grey(p, x, 250)).toBeGreaterThan(235);
      const tx = Math.floor(x / 12) * 12 + 3;
      expect(grey(p, tx, 401)).toBeLessThan(90);
    }
    expect(grey(p, 120, 80)).toBeLessThan(60);
  });

  it("blasser Thermobon: Schwarz-Weiss verstaerkt die Schrift, statt sie verschwinden zu lassen", () => {
    const before = page(0.75, false);
    const contrastBefore = grey(before, 300, 250) - grey(before, 303, 401);
    const p = run(before, "bw");
    const contrast = grey(p, 300, 250) - grey(p, 303, 401);
    expect(contrast).toBeGreaterThan(2 * contrastBefore);
    expect(contrast).toBeGreaterThan(90);
  });

  it("Farbe bleibt Farbe: Rot bleibt rot, Schwarz-Weiss ist grau mit Zwischentoenen", () => {
    const stamp = () => image(400, 400, (x, y) => (x > 150 && x < 200 && y > 150 && y < 200 ? [200, 30, 40] : [240, 238, 230]));
    const c = run(stamp(), "color").data.slice((170 * 400 + 170) * 4, (170 * 400 + 170) * 4 + 3);
    expect(c[0]! - c[1]!).toBeGreaterThan(120);
    const soft = image(400, 400, (x) => (x > 180 && x < 220 ? [150, 150, 150] : x >= 300 && x < 320 ? [40, 40, 40] : [240, 240, 240]));
    const b = run(soft, "bw");
    expect(grey(b, 200, 200)).toBeGreaterThan(40);
    expect(grey(b, 200, 200)).toBeLessThan(220);
  });
});

describe("Rechnen in Abschnitten und Suchbild", () => {
  it("gibt den Browser spaetestens nach dem Zeitfenster frei und laesst keine Zeile aus", async () => {
    let clock = 0;
    let pauses = 0;
    const seen: number[] = [];
    await inSlices(500, (from, to) => { for (let y = from; y < to; y++) seen.push(y); clock += 5; }, async () => { pauses++; }, () => clock);
    expect(seen).toEqual(Array.from({ length: 500 }, (_, i) => i));
    expect(pauses).toBeGreaterThanOrEqual(6);
  });
  it("Suchbild nimmt den schwaechsten Farbkanal: Papier hell, gleich helles Holz dunkel", () => {
    const g = toDetectImage(image(800, 600, (x) => (x < 400 ? [230, 180, 90] : [200, 198, 190])), 400);
    expect([g.width, g.height]).toEqual([400, 300]);
    expect(g.data[0]).toBeCloseTo(90);
    expect(g.data[399]).toBeCloseTo(190);
  });
});
