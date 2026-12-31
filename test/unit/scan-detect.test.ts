/** Randerkennung des Beleg-Scanners an synthetischen Fotos mit bekannter Lage: Fehler je Ecke in Prozent der langen Kante. */
import { describe, expect, it } from "vitest";
import { detectPaper, type Detection } from "@/lib/scan/detect";
import { distance, type Quad } from "@/lib/scan/geometry";
import { renderScene, rng, wood, type Scene } from "../helpers/scan-image";

const W = 300;
const H = 400;
const q = (...c: number[]): Quad => [0, 1, 2, 3].map((i) => ({ x: c[i * 2]!, y: c[i * 2 + 1]! })) as Quad;
const TILTED = q(62, 48, 246, 66, 228, 352, 40, 330);
const dark = () => 50;

/** Groesster Eckenfehler in Prozent der langen Bildkante. */
function worst(d: Detection, truth: Quad): number {
  if (d.kind !== "FOUND") return Infinity;
  return (100 * Math.max(...d.quad.map((p, i) => distance(p, truth[i]!)))) / H;
}
const run = (s: Partial<Scene>): Detection => detectPaper(renderScene({ width: W, height: H, background: dark, noise: 4, ...s }));

describe("Randerkennung: Papier wird gefunden", () => {
  const cases: [string, Partial<Scene>, number][] = [
    ["heller Beleg auf dunklem Grund", { paper: { quad: TILTED, text: true } }, 0.4],
    ["auf gemasertem Holz", { background: wood(70, 150), paper: { quad: TILTED, text: true } }, 0.6],
    ["auf hellem Holz mit wenig Abstand", { background: wood(130, 195), paper: { quad: TILTED, text: true, paper: 240 } }, 0.8],
    ["wenig Kontrast (20 Stufen)", { background: () => 205, paper: { quad: TILTED, text: true, paper: 225 }, noise: 3 }, 0.8],
    ["Schatten ueber dem halben Bild", { light: (x, y) => 0.45 + 0.55 / (1 + Math.exp((x + y * 0.3 - 210) / 12)), background: () => 70, paper: { quad: TILTED, text: true } }, 0.8],
    ["Tabelle mit Rahmen wird nicht mit dem Rand verwechselt", { paper: { quad: TILTED, text: true, frame: true } }, 0.4],
    ["um 25 Grad gedreht", { paper: { quad: q(130, 60, 262, 122, 172, 322, 40, 262), text: true } }, 0.5],
    ["stark perspektivisch", { paper: { quad: q(95, 70, 205, 70, 268, 345, 32, 345), text: true } }, 0.6],
    ["schmaler Kassenbon", { background: wood(60, 120), paper: { quad: q(112, 20, 192, 24, 186, 382, 104, 376), text: true } }, 0.6],
  ];
  it.each(cases)("%s", (_name, scene, limit) => {
    expect(worst(run(scene), scene.paper!.quad)).toBeLessThan(limit);
  });

  it("abgeknickte Ecke: die Ecke ergibt sich aus den Seiten", () => {
    const img = renderScene({ width: W, height: H, background: dark, noise: 4, paper: { quad: TILTED, text: true } });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x - 246 - (y - 66) > -34) img.data[y * W + x] = 50;
    expect(worst(detectPaper(img), TILTED)).toBeLessThan(0.6);
  });

  it("gewoelbter Kassenbon: Die Woelbung bleibt innerhalb des Zuschnitts", () => {
    const quad = q(100, 24, 200, 24, 200, 376, 100, 376);
    const d = run({ background: wood(60, 120), paper: { quad, text: true, bend: 0.025 } });
    if (d.kind !== "FOUND") throw new Error(d.kind);
    // Mitte der rechten Seite: Papier reicht bis 202,5; links beginnt es an den Enden bei 100.
    expect((d.quad[1].x + d.quad[2].x) / 2).toBeGreaterThan(201.5);
    expect((d.quad[0].x + d.quad[3].x) / 2).toBeLessThan(101.2);
    expect(worst(d, quad)).toBeLessThan(1.2);
  });

  it("40 zufaellige Lagen auf Holz: alle gefunden, Fehler im Mittel unter 0,3 %, nie ueber 1 %", () => {
    const r = rng(42);
    const errors: number[] = [];
    for (let i = 0; i < 40; i++) {
      const j = () => (r() - 0.5) * 36;
      const quad = q(58 + j(), 52 + j(), 242 + j(), 52 + j(), 242 + j(), 348 + j(), 58 + j(), 348 + j());
      errors.push(worst(run({ background: wood(60, 140), paper: { quad, text: i % 2 === 0, frame: i % 3 === 0 }, seed: i }), quad));
    }
    expect(Math.max(...errors)).toBeLessThan(1);
    expect(errors.reduce((a, b) => a + b, 0) / errors.length).toBeLessThan(0.3);
  });
});

describe("Randerkennung: nicht raten", () => {
  it.each<[string, Partial<Scene>]>([
    ["einfarbiger Grund", {}],
    ["Holz ohne Papier", { background: wood(60, 170) }],
    ["nur Rauschen", { background: () => 120, noise: 60 }],
    ["Foto ganz vom Papier gefuellt", { background: () => 235, paper: { quad: q(-60, -60, 360, -50, 370, 470, -70, 460), text: true, frame: true } }],
  ])("%s: kein Rand", (_name, scene) => {
    expect(run(scene).kind).toBe("NONE");
  });

  it("Ecke ausserhalb des Fotos: als angeschnitten gemeldet, kein Viereck", () => {
    expect(run({ paper: { quad: q(62, 48, 335, 66, 280, 352, 40, 330), text: true } })).toEqual({ kind: "CUT" });
  });

  it("winziges Bild", () => {
    expect(detectPaper({ width: 10, height: 10, data: new Float32Array(100) }).kind).toBe("NONE");
  });
});
