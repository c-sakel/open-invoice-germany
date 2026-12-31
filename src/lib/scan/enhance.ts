/**
 * Bildrechnung des Beleg-Scanners auf RGBA-Pixeln (rein, ohne Browser testbar): Verkleinern fuer die Randerkennung,
 * perspektivisches Entzerren (bilinear) und Ausgleich der Beleuchtung. Alles arbeitet zeilenweise, damit der Aufrufer
 * zwischen den Abschnitten die Oberflaeche atmen lassen kann (`inSlices`).
 */
import type { GrayImage } from "./detect";
import type { Homography } from "./geometry";

export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export const SCAN_FILTERS = ["original", "color", "bw"] as const;
export type ScanFilter = (typeof SCAN_FILTERS)[number];

/** Arbeitet die Zeilen in Abschnitten von etwa 12 ms ab und gibt dazwischen den Browser frei. */
export async function inSlices(
  rows: number,
  work: (from: number, to: number) => void,
  pause: () => Promise<void> = () => new Promise((r) => setTimeout(r)),
  now: () => number = () => performance.now(),
): Promise<void> {
  let y = 0;
  while (y < rows) {
    const start = now();
    do {
      const to = Math.min(rows, y + 24);
      work(y, to);
      y = to;
    } while (y < rows && now() - start < 12);
    if (y < rows) await pause();
  }
}

/**
 * Verkleinertes Suchbild (Mittelwert je Feld). Genommen wird der schwaechste Farbkanal: Papier ist in allen Kanaelen hell,
 * Holz, Karton oder eine farbige Decke nicht. Das trennt auch, was in reinem Grau gleich hell waere.
 */
export function toDetectImage(src: Pixels, maxEdge: number): GrayImage {
  const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));
  const data = new Float32Array(width * height);
  const s = src.data;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * src.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * src.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = y0; j < y1; j++) {
        for (let i = (j * src.width + x0) * 4; i < (j * src.width + x1) * 4; i += 4) {
          r += s[i]!;
          g += s[i + 1]!;
          b += s[i + 2]!;
        }
      }
      data[y * width + x] = Math.min(r, g, b) / ((y1 - y0) * (x1 - x0));
    }
  }
  return { width, height, data };
}

/** Entzerrt die Zeilen `from` bis `to` von `out`; `m` bildet das Einheitsquadrat auf das Viereck in `src` ab. */
export function warpRows(src: Pixels, m: Homography, out: Pixels, from: number, to: number): void {
  const s = src.data;
  const o = out.data;
  const maxX = src.width - 1;
  const maxY = src.height - 1;
  const stride = src.width * 4;
  for (let y = from; y < to; y++) {
    const v = (y + 0.5) / out.height;
    let k = y * out.width * 4;
    for (let x = 0; x < out.width; x++, k += 4) {
      const u = (x + 0.5) / out.width;
      const w = m.g * u + m.h * v + 1;
      let sx = (m.a * u + m.b * v + m.c) / w - 0.5;
      let sy = (m.d * u + m.e * v + m.f) / w - 0.5;
      sx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
      sy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const i = y0 * stride + x0 * 4;
      const right = x0 < maxX ? 4 : 0;
      const down = y0 < maxY ? stride : 0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      o[k] = s[i]! * w00 + s[i + right]! * w10 + s[i + down]! * w01 + s[i + down + right]! * w11;
      o[k + 1] = s[i + 1]! * w00 + s[i + right + 1]! * w10 + s[i + down + 1]! * w01 + s[i + down + right + 1]! * w11;
      o[k + 2] = s[i + 2]! * w00 + s[i + right + 2]! * w10 + s[i + down + 2]! * w01 + s[i + down + right + 2]! * w11;
      o[k + 3] = 255;
    }
  }
}

const luma = (d: Uint8ClampedArray, i: number): number => (77 * d[i]! + 150 * d[i + 1]! + 29 * d[i + 2]!) / 256;

/** Helligkeit des Papiers je Feld und die Tiefe der Schrift: Grundlage beider Filter. */
export interface Shading {
  cols: number;
  rows: number;
  tile: number;
  paper: Float32Array;
  /** Helligkeit der dunkelsten Schrift im Verhaeltnis zum Papier (blasser Thermobon: hoch). */
  ink: number;
  /** Farbstich des Papiers je Kanal, auf hoechstens 12 % begrenzt (gelbes Lampenlicht). */
  balance: [number, number, number];
}

/** Wert, unter dem der Anteil `share` der Eintraege liegt. */
function percentile(hist: Uint32Array, share: number): number {
  let total = 0;
  for (const n of hist) total += n;
  let rest = total * share;
  for (let i = 0; i < hist.length; i++) {
    rest -= hist[i]!;
    if (rest <= 0) return i;
  }
  return hist.length - 1;
}

export function measureShading(img: Pixels): Shading {
  const { width, height, data } = img;
  const tile = Math.max(16, Math.round(Math.max(width, height) / 48));
  const cols = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const step = Math.max(1, Math.floor(tile / 12));
  const raw = new Float32Array(cols * rows);
  let brightest = 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const hist = new Uint32Array(256);
      for (let y = r * tile; y < Math.min(height, (r + 1) * tile); y += step) {
        for (let x = c * tile; x < Math.min(width, (c + 1) * tile); x += step) hist[Math.round(luma(data, (y * width + x) * 4))]!++;
      }
      raw[r * cols + c] = percentile(hist, 0.85);
      brightest = Math.max(brightest, raw[r * cols + c]!);
    }
  }
  // Dunkle Felder (Logo, Foto) uebernehmen das Papier der Umgebung, sonst wuerden sie aufgehellt; danach glaetten.
  const around = (src: Float32Array, radius: number, pick: (values: number[]) => number): Float32Array => {
    const out = new Float32Array(src.length);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const values: number[] = [];
        for (let j = Math.max(0, r - radius); j <= Math.min(rows - 1, r + radius); j++) {
          for (let i = Math.max(0, c - radius); i <= Math.min(cols - 1, c + radius); i++) values.push(src[j * cols + i]!);
        }
        out[r * cols + c] = pick(values);
      }
    }
    return out;
  };
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const paper = around(around(raw, 2, (v) => Math.max(...v)), 2, mean).map((v) => Math.max(v, brightest * 0.35, 40));

  const ratio = new Uint32Array(256);
  const sums = [0, 0, 0];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const p = paper[Math.floor(y / tile) * cols + Math.floor(x / tile)]!;
      const rel = luma(data, i) / p;
      ratio[Math.min(255, Math.round(rel * 200))]!++;
      if (rel > 0.92) for (let k = 0; k < 3; k++) sums[k]! += data[i + k]!;
    }
  }
  const grey = (sums[0]! + sums[1]! + sums[2]!) / 3;
  const balance = sums.map((s) => (s > 0 ? Math.min(1.12, Math.max(0.88, grey / s)) : 1)) as [number, number, number];
  return { cols, rows, tile, paper, ink: percentile(ratio, 0.01) / 200, balance };
}

/** Wendet den Filter auf die Zeilen an (an Ort und Stelle). */
export function filterRows(img: Pixels, shading: Shading, filter: Exclude<ScanFilter, "original">, from: number, to: number): void {
  const { width, data } = img;
  const { cols, rows, tile, paper, balance } = shading;
  // Schwarz-Weiss mit weichem Uebergang: Von der dunkelsten Schrift bis knapp unter Papier wird gespreizt, nie hart geschwellt.
  const low = filter === "bw" ? Math.min(0.6, Math.max(0.12, shading.ink)) : 0.05;
  const high = filter === "bw" ? 0.9 : 0.96;
  for (let y = from; y < to; y++) {
    const ty = Math.min(rows - 1, Math.max(0, (y + 0.5) / tile - 0.5));
    const r0 = Math.floor(ty);
    const r1 = Math.min(rows - 1, r0 + 1);
    const fy = ty - r0;
    let k = y * width * 4;
    for (let x = 0; x < width; x++, k += 4) {
      const tx = Math.min(cols - 1, Math.max(0, (x + 0.5) / tile - 0.5));
      const c0 = tx | 0;
      const c1 = c0 + 1 < cols ? c0 + 1 : c0;
      const fx = tx - c0;
      const p = (paper[r0 * cols + c0]! * (1 - fx) + paper[r0 * cols + c1]! * fx) * (1 - fy) + (paper[r1 * cols + c0]! * (1 - fx) + paper[r1 * cols + c1]! * fx) * fy;
      if (filter === "bw") {
        const v = ((luma(data, k) / p - low) / (high - low)) * 255;
        data[k] = data[k + 1] = data[k + 2] = v;
      } else {
        const scale = 255 / (p * (high - low));
        const shift = (low / (high - low)) * 255;
        for (let c = 0; c < 3; c++) data[k + c] = data[k + c]! * balance[c]! * scale - shift;
      }
    }
  }
}
