/**
 * Geometrie des Beleg-Scanners (rein, ohne Browser testbar): Viereck pruefen, Zielgroesse, perspektivische Abbildung.
 * Koordinaten in Pixeln, Reihenfolge der Ecken immer oben links, oben rechts, unten rechts, unten links.
 */
export interface Point {
  x: number;
  y: number;
}
export type Quad = [Point, Point, Point, Point];

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export const scaleQuad = (q: Quad, sx: number, sy = sx): Quad => q.map((p) => ({ x: p.x * sx, y: p.y * sy })) as Quad;

/** Das ganze Bild als Viereck. */
export const fullQuad = (width: number, height: number): Quad => [
  { x: 0, y: 0 },
  { x: width, y: 0 },
  { x: width, y: height },
  { x: 0, y: height },
];

/** Flaeche mit Vorzeichen; positiv in der erwarteten Reihenfolge (im Bild im Uhrzeigersinn). */
export function quadArea(q: Quad): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** Brauchbar: konvex, nicht verdreht und nicht winzig (mindestens 1 % des Bildes); sonst gibt es keine Entzerrung. */
export function isUsableQuad(q: Quad, width: number, height: number): boolean {
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    const c = q[(i + 2) % 4]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return false;
  }
  return quadArea(q) >= width * height * 0.01;
}

/** Zielgroesse: laengere der jeweils gegenueberliegenden Kanten, auf ganze Pixel. */
export function targetSize(q: Quad): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(Math.max(distance(q[0], q[1]), distance(q[3], q[2])))),
    height: Math.max(1, Math.round(Math.max(distance(q[0], q[3]), distance(q[1], q[2])))),
  };
}

/** Abbildung x = (a*u + b*v + c) / (g*u + h*v + 1), y entsprechend mit d, e, f. */
export interface Homography {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  h: number;
}

/** Abbildung des Einheitsquadrats (u, v von 0 bis 1) auf das Viereck; `null`, wenn das Viereck entartet ist. */
export function unitSquareTo(q: Quad): Homography | null {
  const [p0, p1, p2, p3] = q;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-9) return null;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return { a: p1.x - p0.x + g * p1.x, b: p3.x - p0.x + h * p3.x, c: p0.x, d: p1.y - p0.y + g * p1.y, e: p3.y - p0.y + h * p3.y, f: p0.y, g, h };
}

export function applyHomography(m: Homography, u: number, v: number): Point {
  const w = m.g * u + m.h * v + 1;
  return { x: (m.a * u + m.b * v + m.c) / w, y: (m.d * u + m.e * v + m.f) / w };
}
