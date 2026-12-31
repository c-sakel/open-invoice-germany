/** Synthetische Belegfotos fuer die Tests des Scanners: gekipptes Papier mit Schrift auf waehlbarem Grund, Schatten, Rauschen. */
import { unitSquareTo, type Quad } from "@/lib/scan/geometry";
import type { GrayImage } from "@/lib/scan/detect";

/** Fester Zufall (mulberry32), damit die Bilder reproduzierbar sind. */
export function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ScenePaper {
  quad: Quad;
  /** Helligkeit des Papiers (0 bis 255). */
  paper?: number;
  /** Zeilen Schrift, Tabelle mit Rahmen. */
  text?: boolean;
  frame?: boolean;
  /** Woelbung: seitlicher Versatz in der Mitte, Anteil der Breite. */
  bend?: number;
}

export interface Scene {
  width: number;
  height: number;
  /** Helligkeit des Grundes je Punkt. */
  background: (x: number, y: number) => number;
  paper?: ScenePaper;
  /** Beleuchtung: Faktor je Punkt. */
  light?: (x: number, y: number) => number;
  noise?: number;
  seed?: number;
}

export const wood = (dark: number, light: number) => (x: number, y: number): number => {
  const grain = Math.sin(y * 0.55 + Math.sin(x * 0.021) * 5 + Math.sin(x * 0.13 + y * 0.02) * 0.8);
  const plank = Math.floor(y / 90) % 2 === 0 ? 0.12 : 0;
  return dark + (light - dark) * (0.5 + 0.38 * grain + plank);
};

/** Umkehrung der Abbildung Einheitsquadrat -> Viereck (Newton, hier reichen wenige Schritte). */
function inverse(q: Quad): (x: number, y: number) => { u: number; v: number } {
  const m = unitSquareTo(q)!;
  const A = m.e - m.f * m.h;
  const B = m.c * m.h - m.b;
  const C = m.b * m.f - m.c * m.e;
  const D = m.f * m.g - m.d;
  const E = m.a - m.c * m.g;
  const F = m.c * m.d - m.a * m.f;
  const G = m.d * m.h - m.e * m.g;
  const H = m.b * m.g - m.a * m.h;
  const I = m.a * m.e - m.b * m.d;
  return (x, y) => {
    const w = G * x + H * y + I;
    return { u: (A * x + B * y + C) / w, v: (D * x + E * y + F) / w };
  };
}

export function ink(u: number, v: number, p: ScenePaper): boolean {
  if (p.frame) {
    const onX = u > 0.1 && u < 0.9 && (Math.abs(v - 0.35) < 0.004 || Math.abs(v - 0.8) < 0.004);
    const onY = v > 0.35 && v < 0.8 && (Math.abs(u - 0.1) < 0.005 || Math.abs(u - 0.9) < 0.005);
    if (onX || onY) return true;
  }
  if (!p.text) return false;
  const line = Math.floor(v * 40);
  if (line < 3 || line > 36 || line % 2 === 0 || u < 0.12 || u > 0.12 + 0.7 * (0.5 + 0.5 * Math.sin(line * 7.3) ** 2)) return false;
  return v * 40 - line > 0.25 && v * 40 - line < 0.75 && Math.sin(u * 260 + line * 3) > -0.1;
}

export function renderScene(s: Scene): GrayImage {
  const rand = rng(s.seed ?? 1);
  const data = new Float32Array(s.width * s.height);
  const inv = s.paper ? inverse(s.paper.quad) : null;
  const S = 3;
  for (let y = 0; y < s.height; y++) {
    for (let x = 0; x < s.width; x++) {
      let sum = 0;
      for (let j = 0; j < S; j++) {
        for (let i = 0; i < S; i++) {
          const px = x + (i + 0.5) / S;
          const py = y + (j + 0.5) / S;
          let value = s.background(px, py);
          if (inv && s.paper) {
            const { u: u0, v } = inv(px, py);
            const u = u0 - (s.paper.bend ?? 0) * Math.sin(Math.PI * Math.min(1, Math.max(0, v)));
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) value = ink(u, v, s.paper) ? 45 : (s.paper.paper ?? 235);
          }
          sum += value * (s.light?.(px, py) ?? 1);
        }
      }
      data[y * s.width + x] = Math.min(255, Math.max(0, sum / (S * S) + (rand() - 0.5) * 2 * (s.noise ?? 0)));
    }
  }
  return { width: s.width, height: s.height, data };
}
