/**
 * Worker: Textebene eines fremden PDFs (Belegauslesung). Reines ESM-JavaScript ohne Projekt-Importe.
 * Die Bibliothek wird nur hier geladen. Es wird nichts ausgefuehrt und nichts nachgeladen:
 * keine Skripte (isEvalSupported false), keine XFA-Formulare, keine Schriftdateien/CMaps ueber Netz oder
 * Dateisystem, kein Canvas. Ausgabe: Zeilen je Seite; Fehler nur als fester Code.
 * Grenzen kommen aus workerData.params (src/domain/incoming/limits.ts).
 */
import { parentPort, workerData } from "node:worker_threads";
import { constants, inflateSync } from "node:zlib";

class JobError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const PARAMS = workerData?.params ?? {};
const MAX_PAGES = PARAMS.maxPages;
const MAX_CHARS = PARAMS.maxChars;
const MAX_DECODED = PARAMS.maxDecodedBytes;
/** Zeilen: Textstuecke mit gleicher Grundlinie (Toleranz in PDF-Einheiten). */
const LINE_TOLERANCE = 2.5;
const MAX_LINE_CHARS = 400;
const MAX_ITEMS_PER_PAGE = 50_000;

const ASCII_FILTERS = new Set(["ASCIIHexDecode", "ASCII85Decode", "AHx", "A85"]);
const FLATE_FILTERS = new Set(["FlateDecode", "Fl"]);
const IMAGE_FILTERS = new Set(["DCTDecode", "DCT", "JPXDecode", "CCITTFaxDecode", "CCF", "JBIG2Decode"]);
const DICT_LOOKBACK = 8192;
const MAX_STREAMS = 100_000;
const ENCRYPT_RE = /\/Encrypt\b/;
const TAIL_BYTES = 64 * 1024;

/**
 * Vorpruefung vor pdfjs: alle Streams durchgehen, Flate nur mit begrenztem Inflate zaehlen. Verschluesselte PDFs
 * werden abgelehnt (die Streams liessen sich hier nicht pruefen). LZW/RunLength und andere Ketten sind nicht zugelassen.
 */
function precheck(input) {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.subarray(0, 1024).indexOf("%PDF-") < 0) throw new JobError("BROKEN");
  const head = buf.subarray(0, Math.min(buf.length, TAIL_BYTES)).toString("latin1");
  const tail = buf.subarray(Math.max(0, buf.length - TAIL_BYTES)).toString("latin1");
  if (ENCRYPT_RE.test(head) || ENCRYPT_RE.test(tail)) throw new JobError("ENCRYPTED");
  let decoded = 0;
  let from = 0;
  let seen = 0;
  for (;;) {
    const i = buf.indexOf("stream", from);
    if (i < 0) break;
    from = i + 6;
    if (i >= 3 && buf.subarray(i - 3, i).toString("latin1") === "end") continue;
    if (++seen > MAX_STREAMS) throw new JobError("BROKEN");
    let p = i + 6;
    if (buf[p] === 0x0d) p++;
    if (buf[p] === 0x0a) p++;
    const lo = Math.max(0, i - DICT_LOOKBACK);
    const objAt = buf.subarray(lo, i).lastIndexOf("obj");
    const dict = buf.subarray(objAt < 0 ? lo : lo + objAt, i).toString("latin1");
    const filters = [];
    const fm = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dict);
    if (fm) for (const m of fm[1].matchAll(/\/([A-Za-z0-9]+)/g)) filters.push(m[1]);
    const end = buf.indexOf("endstream", p);
    const raw = buf.subarray(p, end < 0 ? Math.min(buf.length, p + MAX_DECODED) : end);
    if (filters.some((f) => !FLATE_FILTERS.has(f) && !ASCII_FILTERS.has(f) && !IMAGE_FILTERS.has(f) && f !== "Crypt")) {
      throw new JobError("UNSUPPORTED_FILTER");
    }
    if (filters.some((f) => IMAGE_FILTERS.has(f))) continue; // fuer Text nicht dekodiert, nicht gezaehlt
    if (!filters.some((f) => FLATE_FILTERS.has(f))) continue;
    if (filters.length > 1 && filters.some((f) => ASCII_FILTERS.has(f))) {
      // Kette Flate+ASCII: nicht ohne Decodierung pruefbar -> Obergrenze des Flate-Verhaeltnisses (1032:1) einrechnen.
      decoded += raw.length * 1032;
      if (decoded > MAX_DECODED) throw new JobError("TOO_LARGE_DECODED");
      continue;
    }
    if (filters.length > 1) throw new JobError("UNSUPPORTED_FILTER");
    try {
      const out = inflateSync(raw, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: Math.max(1, MAX_DECODED - decoded) });
      decoded += out.length;
    } catch (err) {
      if (err && err.code === "ERR_BUFFER_TOO_LARGE") throw new JobError("TOO_LARGE_DECODED");
      // kaputter Strom: pdfjs entscheidet (Fehler -> BROKEN)
    }
    if (decoded > MAX_DECODED) throw new JobError("TOO_LARGE_DECODED");
  }
}

function groupLines(items) {
  const rows = [];
  for (const it of items.slice(0, MAX_ITEMS_PER_PAGE)) {
    if (typeof it.str !== "string" || it.str === "" || !Array.isArray(it.transform)) continue;
    const x = Number(it.transform[4]);
    const y = Number(it.transform[5]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    let row = rows.find((r) => Math.abs(r.y - y) <= LINE_TOLERANCE);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x, w: Number(it.width) || 0, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.parts.sort((a, b) => a.x - b.x);
    let out = "";
    let endX = null;
    for (const p of r.parts) {
      if (endX !== null && out !== "" && p.x - endX > 1 && !out.endsWith(" ") && !p.s.startsWith(" ")) out += " ";
      out += p.s;
      endX = p.x + p.w;
    }
    return out.replace(/\s+/g, " ").trim().slice(0, MAX_LINE_CHARS);
  }).filter((l) => l !== "");
}

async function run(input) {
  precheck(input);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data,
      isEvalSupported: false,
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      useWorkerFetch: false,
      verbosity: 0,
    }).promise;
  } catch (err) {
    throw new JobError(err && err.name === "PasswordException" ? "ENCRYPTED" : "BROKEN");
  }
  const pages = [];
  let chars = 0;
  let truncated = doc.numPages > MAX_PAGES;
  let full = false;
  const count = Math.min(doc.numPages, MAX_PAGES);
  try {
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const lines = [];
      for (const line of groupLines(content.items)) {
        if (chars + line.length > MAX_CHARS) {
          truncated = true;
          full = true;
          break;
        }
        lines.push(line);
        chars += line.length;
      }
      pages.push(lines);
      if (full) break;
    }
  } catch {
    throw new JobError("BROKEN");
  }
  return { pages, chars, truncated };
}

try {
  if (workerData?.job !== "pdf-text") throw new JobError("UNKNOWN_JOB");
  for (const v of [MAX_PAGES, MAX_CHARS, MAX_DECODED]) {
    if (!Number.isSafeInteger(v) || v <= 0) throw new JobError("BAD_PARAMS");
  }
  parentPort.postMessage({ ok: true, value: await run(workerData.input) });
} catch (err) {
  parentPort.postMessage({ ok: false, code: err instanceof JobError ? err.code : "FAILED" });
}
