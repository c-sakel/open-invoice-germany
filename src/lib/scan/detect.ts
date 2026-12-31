/**
 * Randerkennung fuer fotografierte Belege: reines TypeScript auf einem verkleinerten Helligkeitsbild, keine Bibliothek,
 * kein Dienst. Ablauf: Glaetten, Kanten mit Richtung (hell liegt innen), Geraden per Hough-Abstimmung, Vierecke aus je
 * zwei Gegenseiten, Bewertung nach durchgehender Kante und Helligkeitsunterschied, Nachmessen der Seiten auf Bruchteile
 * eines Pixels. Was nicht sicher ist, wird nicht geraten: Dann gilt das ganze Bild.
 */
import { distance, isUsableQuad, quadArea, type Point, type Quad } from "./geometry";

/** Lange Kante des Suchbildes; groesser bringt kaum Genauigkeit, kostet aber Zeit. */
export const DETECT_EDGE = 400;

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

export type Detection =
  /** Rand sicher erkannt. */
  | { kind: "FOUND"; quad: Quad; confidence: number }
  /** Papier erkannt, aber mindestens eine Ecke liegt ausserhalb des Fotos. */
  | { kind: "CUT" }
  /** Kein sicherer Rand. */
  | { kind: "NONE" };

/** Gerade x*nx + y*ny = d; die Normale zeigt nach innen (zum Papier). */
interface Line {
  nx: number;
  ny: number;
  d: number;
  votes: number;
}

const THETA_STEPS = 180; // 2 Grad je Schritt ueber den vollen Kreis (Richtung hell/dunkel zaehlt)
const MAX_LINES = 28;
/** Ecke knapp ausserhalb des Bildes (Anteil der langen Kante) gilt noch als am Rand. */
const EDGE_TOLERANCE = 0.015;
const MIN_AREA = 0.08;
/** Mindestanteil der Kante je Seite, im Mittel und Mindestunterschied der Helligkeit innen/aussen (0 bis 255). */
const MIN_SIDE_SUPPORT = 0.45;
const MIN_MEAN_SUPPORT = 0.65;
const MIN_CONTRAST = 6;

/** Zwei Durchgaenge [1 4 6 4 1]/16: nimmt Rauschen und feine Struktur, die Papierkante bleibt. */
function blur(img: GrayImage): GrayImage {
  const { width: w, height: h } = img;
  const pass = (src: Float32Array, step: number, count: number, lineStep: number, lines: number): Float32Array => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) {
      const o = l * lineStep;
      for (let i = 0; i < count; i++) {
        const at = (k: number) => src[o + Math.min(count - 1, Math.max(0, k)) * step]!;
        out[o + i * step] = (at(i - 2) + 4 * at(i - 1) + 6 * at(i) + 4 * at(i + 1) + at(i + 2)) / 16;
      }
    }
    return out;
  };
  return { width: w, height: h, data: pass(pass(img.data, 1, w, w, h), w, h, 1, w) };
}

function sample(img: GrayImage, x: number, y: number): number {
  const cx = Math.min(img.width - 1.001, Math.max(0, x));
  const cy = Math.min(img.height - 1.001, Math.max(0, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const i = y0 * img.width + x0;
  const d = img.data;
  return (d[i]! * (1 - fx) + d[i + 1]! * fx) * (1 - fy) + (d[i + img.width]! * (1 - fx) + d[i + img.width + 1]! * fx) * fy;
}

/** Schwelle fuer Kanten: ueber dem Grundrauschen des Bildes, aber nie so hoch, dass schwacher Kontrast ganz ausfaellt. */
function edgeThreshold(mag: Float32Array): number {
  const hist = new Uint32Array(256);
  for (const m of mag) hist[Math.min(255, Math.floor(m))]!++;
  let rest = mag.length * 0.12;
  for (let i = 255; i > 0; i--) {
    rest -= hist[i]!;
    if (rest <= 0) return Math.min(14, Math.max(2.5, i));
  }
  return 2.5;
}

/** Kantenpunkte (nur lokale Maxima quer zur Kante) stimmen fuer Geraden ab; die staerksten bleiben. */
function findLines(img: GrayImage): Line[] {
  const { width: w, height: h, data } = img;
  const mag = new Float32Array(w * h);
  const gxs = new Float32Array(w * h);
  const gys = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (data[i - w + 1]! + 2 * data[i + 1]! + data[i + w + 1]! - data[i - w - 1]! - 2 * data[i - 1]! - data[i + w - 1]!) / 8;
      const gy = (data[i + w - 1]! + 2 * data[i + w]! + data[i + w + 1]! - data[i - w - 1]! - 2 * data[i - w]! - data[i - w + 1]!) / 8;
      gxs[i] = gx;
      gys[i] = gy;
      mag[i] = Math.hypot(gx, gy);
    }
  }
  const threshold = edgeThreshold(mag);
  const cos = new Float32Array(THETA_STEPS);
  const sin = new Float32Array(THETA_STEPS);
  for (let t = 0; t < THETA_STEPS; t++) {
    cos[t] = Math.cos((t * 2 * Math.PI) / THETA_STEPS);
    sin[t] = Math.sin((t * 2 * Math.PI) / THETA_STEPS);
  }
  // Mit gerichteter Normale laeuft d von -diag bis +diag.
  const diag = Math.ceil(Math.hypot(w, h));
  const span = 2 * diag + 1;
  const acc = new Float32Array(THETA_STEPS * span);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const m = mag[i]!;
      if (m < threshold) continue;
      const gx = gxs[i]!;
      const gy = gys[i]!;
      const ax = Math.abs(gx);
      const ay = Math.abs(gy);
      const step = Math.min(ax, ay) > 0.4 * Math.max(ax, ay) ? (gx * gy > 0 ? w + 1 : w - 1) : ax > ay ? 1 : w;
      if (m < mag[i - step]! || m < mag[i + step]!) continue;
      const theta = (Math.atan2(gy, gx) / (2 * Math.PI)) * THETA_STEPS;
      const base = Math.round(theta);
      // Laenge zaehlt mehr als Staerke: eine lange schwache Kante schlaegt kurze harte Schrift.
      const weight = 1 + Math.min(1, m / 24);
      for (let k = -4; k <= 4; k++) {
        const t = (base + k + 2 * THETA_STEPS) % THETA_STEPS;
        const d = Math.round(x * cos[t]! + y * sin[t]!) + diag;
        acc[t * span + d]! += weight;
      }
    }
  }
  const lines: Line[] = [];
  const minVotes = Math.min(w, h) * 0.15;
  while (lines.length < MAX_LINES) {
    let best = -1;
    let bestVotes = minVotes;
    for (let i = 0; i < acc.length; i++) {
      if (acc[i]! > bestVotes) {
        bestVotes = acc[i]!;
        best = i;
      }
    }
    if (best < 0) break;
    const t = Math.floor(best / span);
    const d = best % span;
    lines.push({ nx: cos[t]!, ny: sin[t]!, d: d - diag, votes: bestVotes });
    for (let k = -4; k <= 4; k++) {
      const row = ((t + k + THETA_STEPS) % THETA_STEPS) * span;
      // Naehe an der Bildmitte messen: Dreht die Gerade, wandert d um bis zu diag/2 * sin(Winkel).
      const mid = d - diag - (w / 2) * cos[t]! - (h / 2) * sin[t]!;
      const tk = (t + k + THETA_STEPS) % THETA_STEPS;
      const centre = Math.round(mid + (w / 2) * cos[tk]! + (h / 2) * sin[tk]!) + diag;
      for (let e = Math.max(0, centre - 5); e <= Math.min(span - 1, centre + 5); e++) acc[row + e] = 0;
    }
  }
  return lines;
}

function intersect(a: Line, b: Line): Point | null {
  const det = a.nx * b.ny - a.ny * b.nx;
  if (Math.abs(det) < 0.3) return null; // flacher als etwa 17 Grad: keine Ecke
  return { x: (a.d * b.ny - b.d * a.ny) / det, y: (a.nx * b.d - b.nx * a.d) / det };
}

interface SideScore {
  support: number;
  contrast: number;
  /** Anteil der Stellen, an denen es weiter innen nicht noch einmal heller wird (sonst liegt dort noch Untergrund). */
  flat: number;
}

/** Anteil der Seite mit passender Kante (dunkel nach hell, von aussen nach innen) und Helligkeitsunterschied daneben. */
function scoreSide(img: GrayImage, a: Point, b: Point, threshold: number): SideScore {
  const len = distance(a, b);
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;
  const n = Math.max(8, Math.min(64, Math.round(len / 4)));
  let hits = 0;
  let counted = 0;
  let flat = 0;
  const diffs: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = 0.03 + (0.94 * (i + 0.5)) / n;
    const x = a.x + (b.x - a.x) * s;
    const y = a.y + (b.y - a.y) * s;
    // Der Streifen daneben muss im Foto liegen, sonst gibt es nichts zu vergleichen.
    const ox = x - nx * 5;
    const oy = y - ny * 5;
    if (Math.min(x, ox) < 1 || Math.min(y, oy) < 1 || Math.max(x, ox) > img.width - 2 || Math.max(y, oy) > img.height - 2) continue;
    counted++;
    const at = (o: number) => sample(img, x + nx * o, y + ny * o);
    let best = 0;
    for (let o = -2; o <= 2; o++) best = Math.max(best, at(o + 1.5) - at(o - 1.5));
    if (best >= threshold) hits++;
    diffs.push((at(5) + at(8) - at(-5) - at(-8)) / 2);
    if (Math.max(at(5), at(8)) >= 0.93 * Math.max(at(12), at(16), at(20))) flat++;
  }
  // Liegt ein Teil der Seite ausserhalb des Fotos, zaehlt der sichtbare Teil (Ergebnis ist dann CUT).
  if (counted < n * 0.25) return { support: 0, contrast: 0, flat: 0 };
  diffs.sort((p, q) => p - q);
  return { support: hits / counted, contrast: diffs[Math.floor(diffs.length / 2)]!, flat: flat / counted };
}

/** Misst die Seite nach: staerkste Kante quer zur Seite, Ausgleichsgerade ueber die Mehrheit der Punkte (`o` negativ = aussen). */
function refineSide(img: GrayImage, a: Point, b: Point): Line {
  const len = distance(a, b);
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;
  const base: Line = { nx, ny, d: a.x * nx + a.y * ny, votes: 0 };
  const pts: { s: number; o: number }[] = [];
  const n = Math.max(12, Math.min(120, Math.round(len / 2)));
  for (let i = 0; i < n; i++) {
    const s = 0.04 + (0.92 * i) / (n - 1);
    const x = a.x + (b.x - a.x) * s;
    const y = a.y + (b.y - a.y) * s;
    if (x < 6 || y < 6 || x > img.width - 7 || y > img.height - 7) continue;
    const grad = (o: number) => sample(img, x + nx * (o + 1), y + ny * (o + 1)) - sample(img, x + nx * (o - 1), y + ny * (o - 1));
    let best = 0;
    let bestO = 0;
    for (let o = -4; o <= 4; o += 0.5) {
      const g = grad(o);
      if (g > best) {
        best = g;
        bestO = o;
      }
    }
    if (best < 1.5) continue;
    const l = grad(bestO - 0.5);
    const r = grad(bestO + 0.5);
    const curve = l - 2 * best + r;
    pts.push({ s: s * len, o: bestO + (curve < 0 ? (0.25 * (l - r)) / curve : 0) });
  }
  if (pts.length < 8) return base;
  let slope = 0;
  let offset = 0;
  let used = pts;
  for (let round = 0; round < 4; round++) {
    const m = used.length;
    let ss = 0;
    let so = 0;
    for (const p of used) {
      ss += p.s;
      so += p.o;
    }
    let num = 0;
    let den = 0;
    for (const p of used) {
      num += (p.s - ss / m) * (p.o - so / m);
      den += (p.s - ss / m) ** 2;
    }
    slope = den > 0 ? num / den : 0;
    offset = so / m - (slope * ss) / m;
    const errors = pts.map((p) => Math.abs(p.o - offset - slope * p.s));
    const limit = Math.max(0.4, 2 * [...errors].sort((p, q) => p - q)[Math.floor(errors.length / 2)]!);
    const next = pts.filter((_, i) => errors[i]! <= limit);
    if (next.length < 8) break;
    used = next;
  }
  // Gewoelbtes Papier: Die Gerade rueckt so weit nach aussen, dass die Woelbung (und Schrift am Rand) nicht abgeschnitten wird.
  const outward = pts.map((p) => offset + slope * p.s - p.o).filter((v) => Math.abs(v) <= 3).sort((p, q) => p - q);
  const bulge = outward.length > 0 ? outward[Math.floor(outward.length * 0.9)]! : 0;
  if (bulge > 0.6) offset -= bulge;
  // Punkte P(s) = a + s*t + (offset + slope*s)*n; neue Normale steht senkrecht auf t + slope*n.
  const norm = Math.hypot(1, slope);
  const tx = (b.x - a.x) / len;
  const ty = (b.y - a.y) / len;
  const rx = (nx - slope * tx) / norm;
  const ry = (ny - slope * ty) / norm;
  return { nx: rx, ny: ry, d: (a.x + offset * nx) * rx + (a.y + offset * ny) * ry, votes: 0 };
}

/** Sortiert zyklisch so, dass die Ecke am weitesten oben links zuerst kommt (Reihenfolge bleibt im Uhrzeigersinn). */
function startTopLeft(q: Quad): Quad {
  let first = 0;
  for (let i = 1; i < 4; i++) if (q[i]!.x + q[i]!.y < q[first]!.x + q[first]!.y) first = i;
  return [q[first]!, q[(first + 1) % 4]!, q[(first + 2) % 4]!, q[(first + 3) % 4]!];
}

interface Candidate {
  quad: Quad;
  score: number;
  minSupport: number;
  meanSupport: number;
  contrast: number;
}

function searchQuads(img: GrayImage, lines: Line[]): Candidate | null {
  const { width: w, height: h } = img;
  const slack = Math.max(w, h) * 0.25;
  const inside = (p: Point) => p.x > -slack && p.y > -slack && p.x < w + slack && p.y < h + slack;
  const facing: [Line, Line][] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i]!;
      const b = lines[j]!;
      if (a.nx * b.nx + a.ny * b.ny < -0.75) facing.push([a, b]); // Gegenseiten: Normalen zeigen aufeinander zu
    }
  }
  const cache = new Map<string, SideScore>();
  const side = (a: Point, b: Point): SideScore => {
    const key = `${a.x.toFixed(1)},${a.y.toFixed(1)},${b.x.toFixed(1)},${b.y.toFixed(1)}`;
    let s = cache.get(key);
    if (!s) cache.set(key, (s = scoreSide(img, a, b, 3)));
    return s;
  };
  let best: Candidate | null = null;
  for (let i = 0; i < facing.length; i++) {
    for (let j = i + 1; j < facing.length; j++) {
      const [a, c] = facing[i]!;
      const [b0, d0] = facing[j]!;
      if (a === b0 || a === d0 || c === b0 || c === d0) continue;
      // Umlauf im Uhrzeigersinn: die Normale der naechsten Seite ist die um 90 Grad weitergedrehte.
      const [b, d] = a.nx * b0.ny - a.ny * b0.nx > 0 ? [b0, d0] : [d0, b0];
      const p0 = intersect(d, a);
      const p1 = intersect(a, b);
      const p2 = intersect(b, c);
      const p3 = intersect(c, d);
      if (!p0 || !p1 || !p2 || !p3 || !inside(p0) || !inside(p1) || !inside(p2) || !inside(p3)) continue;
      const quad: Quad = [p0, p1, p2, p3];
      const share = quadArea(quad) / (w * h);
      if (share < MIN_AREA || !isUsableQuad(quad, w, h)) continue;
      const sides = [side(p0, p1), side(p1, p2), side(p2, p3), side(p3, p0)];
      const minSupport = Math.min(...sides.map((s) => s.support));
      if (minSupport < 0.3) continue;
      const meanSupport = sides.reduce((s, x) => s + x.support, 0) / 4;
      const contrast = Math.min(...sides.map((s) => s.contrast));
      if (contrast < 2) continue;
      const flat = Math.min(...sides.map((s) => s.flat));
      if (flat < 0.75) continue;
      const score = flat + meanSupport + minSupport + 0.5 * Math.min(1, contrast / 40) + 0.4 * Math.min(1, share);
      if (!best || score > best.score) best = { quad, score, minSupport, meanSupport, contrast };
    }
  }
  return best;
}

/** Sucht das Papier. Koordinaten beziehen sich auf das uebergebene (verkleinerte) Bild. */
export function detectPaper(source: GrayImage): Detection {
  if (source.width < 40 || source.height < 40) return { kind: "NONE" };
  const img = blur(source);
  const found = searchQuads(img, findLines(img));
  if (!found || found.minSupport < MIN_SIDE_SUPPORT || found.meanSupport < MIN_MEAN_SUPPORT || found.contrast < MIN_CONTRAST) return { kind: "NONE" };
  const q = found.quad;
  const s = q.map((p, i) => refineSide(img, p, q[(i + 1) % 4]!));
  const corners = [intersect(s[3]!, s[0]!), intersect(s[0]!, s[1]!), intersect(s[1]!, s[2]!), intersect(s[2]!, s[3]!)];
  const quad = corners.every((p) => p !== null) ? (corners as Quad) : q;
  const { width: w, height: h } = img;
  const tolerance = Math.max(w, h) * EDGE_TOLERANCE;
  if (quad.some((p) => p.x < -tolerance || p.y < -tolerance || p.x > w - 1 + tolerance || p.y > h - 1 + tolerance)) return { kind: "CUT" };
  const clamped = quad.map((p) => ({ x: Math.min(w, Math.max(0, p.x + 0.5)), y: Math.min(h, Math.max(0, p.y + 0.5)) })) as Quad;
  if (!isUsableQuad(clamped, w, h)) return { kind: "NONE" };
  return { kind: "FOUND", quad: startTopLeft(clamped), confidence: Math.min(1, found.meanSupport * (0.6 + 0.4 * Math.min(1, found.contrast / 25))) };
}
