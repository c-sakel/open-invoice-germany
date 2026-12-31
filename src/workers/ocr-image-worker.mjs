/**
 * Kindprozess: Belegfoto (JPEG) fuer die Texterkennung aufbereiten. Reines ESM-JavaScript ohne Projekt-Importe, gestartet
 * von src/lib/worker/child.ts (leere Umgebung, nur lesender Zugriff, Heap- und Speicherwaechter, Zeitgrenze).
 * Dekodieren, laut EXIF aufrecht drehen, Graustufen, auf eine Zielgroesse verkleinern und Schatten ausgleichen (gleiches
 * Verfahren wie der Scanner im Browser, src/lib/scan/enhance.ts). Das Texterkennungsprogramm bekommt so nur ein selbst
 * erzeugtes Graubild und liest nie das fremde JPEG.
 * Eingabe: JPEG ueber stdin, Grenzen als JSON in argv[2], Pfad der Bibliothek in argv[3].
 * Ausgabe: eine JSON-Zeile { width, height, gray (Base64, ein Byte je Bildpunkt) } oder ein fester Fehlercode.
 */
import { pathToFileURL } from "node:url";
import { startGuard } from "./child-guard.mjs";

const silent = () => undefined;
console.log = silent;
console.info = silent;
console.warn = silent;
console.error = silent;
console.debug = silent;

class JobError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function readParams() {
  try {
    const p = JSON.parse(process.argv[2] ?? "");
    return typeof p === "object" && p !== null ? p : {};
  } catch {
    return {};
  }
}

const PARAMS = readParams();
const { maxInputBytes: MAX_INPUT, maxPixels: MAX_PIXELS, targetPixels: TARGET_PIXELS } = PARAMS;
/** Ueber dieser Pixelzahl liefert schon der Dekoder ein kleineres Bild (Speicher). */
const DECODE_PIXELS = 16_000_000;

/** EXIF-Ausrichtung (1 bis 8) aus dem APP1-Segment; 1, wenn keine da ist oder sie nicht lesbar ist. */
function exifOrientation(buf) {
  let p = 2;
  while (p + 4 <= buf.length && buf[p] === 0xff) {
    const marker = buf[p + 1];
    if (marker === 0xda || marker === 0xd9) return 1;
    const len = buf.readUInt16BE(p + 2);
    if (marker === 0xe1 && buf.toString("latin1", p + 4, p + 10) === "Exif\0\0") {
      const tiff = buf.subarray(p + 10, p + 2 + len);
      if (tiff.length < 8) return 1;
      const le = tiff[0] === 0x49;
      const u16 = (o) => (o + 2 > tiff.length ? 0 : le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
      const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
      for (let i = 0, n = u16(ifd); i < n; i++) {
        const at = ifd + 2 + i * 12;
        if (u16(at) === 0x0112) {
          const v = u16(at + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}

/** Graubild durch Mitteln je Zielfeld; `data` mit 1, 3 (RGB) oder 4 (RGBA) Werten je Bildpunkt. */
function toGray(data, width, height, channels, outW, outH) {
  const out = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const y0 = Math.floor((y * height) / outH);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / outH));
    for (let x = 0; x < outW; x++) {
      const x0 = Math.floor((x * width) / outW);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / outW));
      let sum = 0;
      for (let j = y0; j < y1; j++) {
        for (let i = (j * width + x0) * channels; i < (j * width + x1) * channels; i += channels) {
          sum += channels === 1 ? data[i] : (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) / 256;
        }
      }
      out[y * outW + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Aufrecht drehen/spiegeln laut EXIF. */
function orient(gray, w, h, o) {
  if (o === 1) return { gray, width: w, height: h };
  const swap = o >= 5;
  const width = swap ? h : w;
  const height = swap ? w : h;
  const out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] =
        o === 2 ? [w - 1 - x, y] : o === 3 ? [w - 1 - x, h - 1 - y] : o === 4 ? [x, h - 1 - y] : o === 5 ? [y, x] : o === 6 ? [y, h - 1 - x] : o === 7 ? [w - 1 - y, h - 1 - x] : [w - 1 - y, x];
      out[y * width + x] = gray[sy * w + sx];
    }
  }
  return { gray: out, width, height };
}

function percentile(hist, share) {
  let rest = hist.reduce((a, b) => a + b, 0) * share;
  for (let i = 0; i < hist.length; i++) {
    rest -= hist[i];
    if (rest <= 0) return i;
  }
  return hist.length - 1;
}

/** Papierhelligkeit je Feld messen und Schatten ausgleichen; Schrift bis knapp unter Papier spreizen, nie hart schwellen. */
function flatten(gray, width, height) {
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
        for (let x = c * tile; x < Math.min(width, (c + 1) * tile); x += step) hist[gray[y * width + x]]++;
      }
      raw[r * cols + c] = percentile(hist, 0.85);
      brightest = Math.max(brightest, raw[r * cols + c]);
    }
  }
  const around = (src, pick) => {
    const out = new Float32Array(src.length);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const values = [];
        for (let j = Math.max(0, r - 1); j <= Math.min(rows - 1, r + 1); j++) {
          for (let i = Math.max(0, c - 1); i <= Math.min(cols - 1, c + 1); i++) values.push(src[j * cols + i]);
        }
        out[r * cols + c] = pick(values);
      }
    }
    return out;
  };
  const paper = around(
    around(raw, (v) => Math.max(...v)),
    (v) => v.reduce((a, b) => a + b, 0) / v.length,
  ).map((v) => Math.max(v, brightest * 0.25, 40));
  const ratio = new Uint32Array(256);
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) ratio[Math.min(255, Math.round((gray[y * width + x] / paper[Math.floor(y / tile) * cols + Math.floor(x / tile)]) * 200))]++;
  }
  const low = Math.min(0.6, Math.max(0.12, percentile(ratio, 0.01) / 200));
  const high = 0.9;
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < height; y++) {
    const ty = Math.min(rows - 1, Math.max(0, (y + 0.5) / tile - 0.5));
    const r0 = Math.floor(ty);
    const r1 = Math.min(rows - 1, r0 + 1);
    const fy = ty - r0;
    for (let x = 0; x < width; x++) {
      const tx = Math.min(cols - 1, Math.max(0, (x + 0.5) / tile - 0.5));
      const c0 = Math.floor(tx);
      const c1 = Math.min(cols - 1, c0 + 1);
      const fx = tx - c0;
      const p = (paper[r0 * cols + c0] * (1 - fx) + paper[r0 * cols + c1] * fx) * (1 - fy) + (paper[r1 * cols + c0] * (1 - fx) + paper[r1 * cols + c1] * fx) * fy;
      out[y * width + x] = ((gray[y * width + x] / p - low) / (high - low)) * 255;
    }
  }
  return out;
}

async function run(input) {
  const lib = process.argv[3];
  if (typeof lib !== "string" || !/[\\/]pdf\.image_decoders\.mjs$/.test(lib)) throw new JobError("BAD_PARAMS");
  const { JpegImage } = await import(pathToFileURL(lib).href);
  const image = new JpegImage();
  let data;
  let width;
  let height;
  let channels;
  try {
    image.parse(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    if (!(image.width > 0 && image.height > 0) || image.width * image.height > MAX_PIXELS) throw new JobError("TOO_LARGE");
    const shrink = Math.min(1, Math.sqrt(DECODE_PIXELS / (image.width * image.height)));
    width = Math.max(1, Math.floor(image.width * shrink));
    height = Math.max(1, Math.floor(image.height * shrink));
    data = image.getData({ width, height, forceRGB: image.numComponents === 4, isSourcePDF: false });
    channels = data.length / (width * height);
  } catch (err) {
    throw err instanceof JobError ? err : new JobError("BROKEN");
  }
  if (channels !== 1 && channels !== 3) throw new JobError("BROKEN");
  const scale = Math.min(1, Math.sqrt(TARGET_PIXELS / (width * height)));
  const outW = Math.max(1, Math.floor(width * scale));
  const outH = Math.max(1, Math.floor(height * scale));
  const small = toGray(data, width, height, channels, outW, outH);
  const up = orient(small, outW, outH, exifOrientation(input));
  return { width: up.width, height: up.height, gray: Buffer.from(flatten(up.gray, up.width, up.height)).toString("base64") };
}

async function readInput() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > MAX_INPUT) throw new JobError("TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

let guard = null;

async function reply(msg) {
  if (guard !== null) await guard.stop().catch(() => undefined);
  process.stdout.write(JSON.stringify(msg), () => process.exit(0));
}

try {
  for (const v of [MAX_INPUT, MAX_PIXELS, TARGET_PIXELS]) {
    if (!Number.isSafeInteger(v) || v <= 0) throw new JobError("BAD_PARAMS");
  }
  guard = await startGuard(PARAMS.guardMaxRssMb, PARAMS.guardDeadlineMs).catch(() => {
    throw new JobError("GUARD");
  });
  await reply({ ok: true, value: await run(await readInput()) });
} catch (err) {
  await reply({ ok: false, code: err instanceof JobError ? err.code : "FAILED" });
}
