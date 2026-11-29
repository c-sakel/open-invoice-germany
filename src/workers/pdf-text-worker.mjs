/**
 * Worker: Textebene eines fremden PDFs (Belegauslesung). Reines ESM-JavaScript ohne Projekt-Importe.
 * Die Bibliothek wird nur hier geladen. Es wird nichts ausgefuehrt und nichts nachgeladen:
 * keine Skripte (isEvalSupported false), keine XFA-Formulare, keine Schriftdateien/CMaps ueber Netz oder
 * Dateisystem, kein Canvas. Ausgabe: Zeilen je Seite; Fehler nur als fester Code.
 * Grenzen kommen aus workerData.params (src/domain/incoming/limits.ts).
 */
import { parentPort, workerData } from "node:worker_threads";
import { inflateSync } from "node:zlib";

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
/** Name mit #xx-Escape: so liesse sich /FlateDecode oder /Encrypt verschleiern -> abgelehnt. */
const NAME_ESCAPE_RE = /\/[^\s/[\]<>()%]*#[0-9A-Fa-f]{2}/;
const TAIL_BYTES = 64 * 1024;
const FILTER_NAME_RE = /^\/[A-Za-z0-9]+$/;
const FILTER_ARRAY_RE = /^\[(?:\s*\/[A-Za-z0-9]+)*\s*\]$/;

/** Teilstring [from, to) als Latin-1-Text. */
const text = (buf, from, to) => buf.subarray(from, to).toString("latin1");

/** Dict direkt vor "stream" per << >>-Verschachtelung; null = kein Dict davor; BROKEN wenn laenger als das Fenster. */
function dictBefore(buf, streamAt) {
  const lo = Math.max(0, streamAt - DICT_LOOKBACK);
  const win = text(buf, lo, streamAt).replace(/\s+$/, "");
  if (!win.endsWith(">>")) return null;
  let depth = 0;
  let j = win.length;
  while (j >= 2) {
    const two = win.slice(j - 2, j);
    if (two === ">>") {
      depth++;
      j -= 2;
    } else if (two === "<<") {
      depth--;
      j -= 2;
      if (depth === 0) return win.slice(j);
    } else {
      j--;
    }
  }
  throw new JobError("BROKEN");
}

/** Oberste Ebene des Dicts: verschachtelte Dicts werden durch "<<>>" ersetzt. */
function topLevel(dict) {
  let out = "";
  let depth = 0;
  for (let k = 0; k < dict.length; k++) {
    const two = dict.slice(k, k + 2);
    if (two === "<<") {
      if (depth === 0) out += "<<";
      depth++;
      k++;
    } else if (two === ">>") {
      depth--;
      if (depth === 0) out += ">>";
      k++;
    } else if (depth <= 1) {
      out += dict[k];
    }
  }
  return out;
}

/** Filterliste des Stream-Dicts; alles ausser Name oder Array von Namen -> UNSUPPORTED_FILTER. */
function filtersOf(top) {
  const m = /\/Filter\b\s*(\[[^\]]*\]?|\/[^\s/[\]<>()%]*|[^\s/[\]<>]+(?:\s+\d+\s+R)?|<<>>)/.exec(top);
  if (!m) return [];
  const v = m[1].trim();
  if (!(FILTER_NAME_RE.test(v) || FILTER_ARRAY_RE.test(v))) throw new JobError("UNSUPPORTED_FILTER");
  return [...v.matchAll(/\/([A-Za-z0-9]+)/g)].map((x) => x[1]);
}

/** Ende des Stroms: direktes /Length muss auf "endstream" zeigen; sonst bis zum letzten "endstream" vor dem naechsten "endobj". */
function streamRange(buf, p, top) {
  const lm = /\/Length\b\s+(\d+)(\s+\d+\s+R)?/.exec(top);
  if (lm && lm[2] === undefined) {
    const end = p + Number(lm[1]);
    if (end > buf.length) throw new JobError("BROKEN");
    let q = end;
    while (q < end + 4 && (buf[q] === 0x0d || buf[q] === 0x0a || buf[q] === 0x20)) q++;
    if (text(buf, q, q + 9) !== "endstream") throw new JobError("BROKEN");
    return { rawEnd: end, next: q + 9 };
  }
  const objEnd = buf.indexOf("endobj", p);
  const limit = objEnd < 0 ? buf.length : objEnd;
  const last = buf.subarray(p, limit).lastIndexOf("endstream");
  if (last < 0) throw new JobError("BROKEN");
  return { rawEnd: p + last, next: p + last + 9 };
}

/** Prueft einen Bereich ausserhalb der Strom-Inhalte: Verschluesselung und verschleierte Namen. */
function checkRegion(buf, from, to) {
  if (to <= from) return;
  const t = text(buf, from, to);
  if (ENCRYPT_RE.test(t)) throw new JobError("ENCRYPTED");
  if (NAME_ESCAPE_RE.test(t)) throw new JobError("UNSUPPORTED_FILTER");
}

/**
 * Erste Schicht (die eigentliche Absicherung ist der Speicherwaechter in src/lib/worker/isolated.ts): vor pdfjs
 * alle Streams durchgehen, Flate nur mit begrenztem Inflate zaehlen. Verschluesselte PDFs, verschleierte Namen,
 * unklare Filter und Stromgrenzen werden abgelehnt (fail-closed).
 */
function precheck(input) {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.subarray(0, 1024).indexOf("%PDF-") < 0) throw new JobError("BROKEN");
  if (ENCRYPT_RE.test(text(buf, 0, TAIL_BYTES)) || ENCRYPT_RE.test(text(buf, Math.max(0, buf.length - TAIL_BYTES), buf.length))) {
    throw new JobError("ENCRYPTED");
  }
  let decoded = 0;
  let from = 0;
  let regionStart = 0;
  let seen = 0;
  for (;;) {
    const i = buf.indexOf("stream", from);
    if (i < 0) break;
    from = i + 6;
    if (i >= 3 && text(buf, i - 3, i) === "end") continue;
    const dict = dictBefore(buf, i);
    if (dict === null) continue; // "stream" im Fliesstext, kein Strom-Schluesselwort
    if (++seen > MAX_STREAMS) throw new JobError("BROKEN");
    let p = i + 6;
    if (buf[p] === 0x0d) p++;
    if (buf[p] === 0x0a) p++;
    checkRegion(buf, regionStart, p);
    const top = topLevel(dict);
    const filters = filtersOf(top);
    const { rawEnd, next } = streamRange(buf, p, top);
    regionStart = next;
    from = next;
    if (filters.some((f) => !FLATE_FILTERS.has(f) && !ASCII_FILTERS.has(f) && !IMAGE_FILTERS.has(f))) {
      throw new JobError("UNSUPPORTED_FILTER");
    }
    if (filters.some((f) => IMAGE_FILTERS.has(f))) continue; // fuer Text nicht dekodiert, nicht gezaehlt
    if (!filters.some((f) => FLATE_FILTERS.has(f))) continue;
    const raw = buf.subarray(p, rawEnd);
    if (filters.length > 1 && filters.some((f) => ASCII_FILTERS.has(f))) {
      // Kette Flate+ASCII: nicht ohne Decodierung pruefbar -> Obergrenze des Flate-Verhaeltnisses (1032:1) einrechnen.
      decoded += raw.length * 1032;
    } else if (filters.length > 1) {
      throw new JobError("UNSUPPORTED_FILTER");
    } else {
      try {
        decoded += inflateSync(raw, { maxOutputLength: Math.max(1, MAX_DECODED - decoded) }).length;
      } catch (err) {
        if (err && err.code === "ERR_BUFFER_TOO_LARGE") throw new JobError("TOO_LARGE_DECODED");
        // Jeder andere Fehler (kaputt, abgeschnitten, Pruefsumme): pdfjs koennte trotzdem entpacken -> konservativ zaehlen.
        decoded += raw.length * 1032;
      }
    }
    if (decoded > MAX_DECODED) throw new JobError("TOO_LARGE_DECODED");
  }
  checkRegion(buf, regionStart, buf.length);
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
