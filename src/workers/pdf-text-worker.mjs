/**
 * Kindprozess: Textebene eines fremden PDFs (Belegauslesung). Reines ESM-JavaScript ohne Projekt-Importe.
 * Gestartet von src/lib/worker/child.ts mit eigener leerer Umgebung, Heap-Grenze und Speicherwaechtern (RSS dieses
 * Prozesses, SIGKILL bei Ueberschreitung: ein Selbstwaechter im Kind, src/workers/child-guard.mjs, und einer im
 * Elternprozess) — DAS ist die Grenze gegen Dekompressionsbomben. Die Vorpruefung unten ist
 * nur eine erste, billige Schicht, die Offensichtliches ablehnt.
 * Die Bibliothek wird nur hier geladen. Es wird nichts ausgefuehrt und nichts nachgeladen:
 * keine Skripte (isEvalSupported false), keine XFA-Formulare, keine Schriftdateien/CMaps ueber Netz oder
 * Dateisystem, kein Canvas. Eingabe: PDF-Bytes ueber stdin, Grenzen als JSON in argv[2] (src/domain/incoming/limits.ts),
 * Pfad der Bibliothek in argv[3].
 * Ausgabe: genau eine JSON-Zeile ueber stdout (Zeilen je Seite oder fester Fehlercode).
 */
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { startGuard } from "./child-guard.mjs";

// Keine Ausgabe ausser dem Ergebnis (Bibliotheksmeldungen wuerden stdout verunreinigen).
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
const MAX_PAGES = PARAMS.maxPages;
const MAX_CHARS = PARAMS.maxChars;
const MAX_DECODED = PARAMS.maxDecodedBytes;
const MAX_INPUT = PARAMS.maxInputBytes;
/** Zeilen: Textstuecke mit gleicher Grundlinie (Toleranz in PDF-Einheiten). */
const LINE_TOLERANCE = 2.5;
const MAX_LINE_CHARS = 400;
const MAX_ITEMS_PER_PAGE = 50_000;

const ASCII_FILTERS = new Set(["ASCIIHexDecode", "ASCII85Decode", "AHx", "A85"]);
const FLATE_FILTERS = new Set(["FlateDecode", "Fl"]);
const IMAGE_FILTERS = new Set(["DCTDecode", "DCT", "JPXDecode", "CCITTFaxDecode", "CCF", "JBIG2Decode"]);
const DICT_LOOKBACK = 8192;
const MAX_STREAMS = 100_000;
const MAX_DICT_DEPTH = 32;
/** Predictor-Zeilen: groesser als das gilt als Bombe (die Zeile wird vor dem Lesen voll angelegt). */
const MAX_PREDICTOR_COLUMNS = 10_000;
const ENCRYPT_RE = /\/Encrypt\b/;
/** Name mit #xx-Escape: so liesse sich /FlateDecode oder /Encrypt verschleiern -> abgelehnt. */
const NAME_ESCAPE_RE = /\/[^\s/[\]<>()%]*#[0-9A-Fa-f]{2}/;
const TAIL_BYTES = 64 * 1024;
/** Kurzschluessel, die der Parser gleichwertig liest (der Kurzschluessel hat dort sogar Vorrang). */
const KEY_ALIASES = { F: "Filter", DP: "DecodeParms" };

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

const isWs = (c) => c === "\0" || c === "\t" || c === "\n" || c === "\f" || c === "\r" || c === " ";
const isRegular = (c) => c !== undefined && !isWs(c) && !"()<>[]{}/%".includes(c);

function skipWs(s, st) {
  for (;;) {
    const c = s[st.i];
    if (c !== undefined && isWs(c)) st.i++;
    else if (c === "%") {
      while (st.i < s.length && s[st.i] !== "\n" && s[st.i] !== "\r") st.i++;
    } else return;
  }
}

/** [Zahl, Zahl, R] -> Verweis. */
function withRefs(items) {
  const out = [];
  for (const v of items) {
    const a = out[out.length - 2];
    const b = out[out.length - 1];
    if (v.t === "R" && a && b && a.t === "num" && b.t === "num") {
      out.length -= 2;
      out.push({ t: "ref" });
    } else out.push(v);
  }
  if (out.some((v) => v.t === "R")) throw new JobError("BROKEN");
  return out;
}

/**
 * Kleiner Tokenizer nur fuer das Stream-Dict (Schluessel finden, doppelte Schluessel erkennen). Kein Nachbau des
 * Parsers: alles Unerwartete ist BROKEN (fail-closed).
 */
function parseValue(s, st, depth) {
  if (depth > MAX_DICT_DEPTH) throw new JobError("BROKEN");
  skipWs(s, st);
  const c = s[st.i];
  if (c === "<" && s[st.i + 1] === "<") return parseDict(s, st, depth + 1);
  if (c === "<") {
    const e = s.indexOf(">", st.i);
    if (e < 0) throw new JobError("BROKEN");
    st.i = e + 1;
    return { t: "str" };
  }
  if (c === "(") {
    let level = 0;
    for (; st.i < s.length; st.i++) {
      const ch = s[st.i];
      if (ch === "\\") st.i++;
      else if (ch === "(") level++;
      else if (ch === ")" && --level === 0) {
        st.i++;
        return { t: "str" };
      }
    }
    throw new JobError("BROKEN");
  }
  if (c === "[") {
    st.i++;
    const items = [];
    for (;;) {
      skipWs(s, st);
      if (s[st.i] === "]") {
        st.i++;
        return { t: "arr", items: withRefs(items) };
      }
      items.push(parseValue(s, st, depth + 1));
    }
  }
  if (c === "/") {
    let e = st.i + 1;
    while (isRegular(s[e])) e++;
    const v = s.slice(st.i + 1, e);
    st.i = e;
    return { t: "name", v };
  }
  if (isRegular(c)) {
    let e = st.i;
    while (isRegular(s[e])) e++;
    const w = s.slice(st.i, e);
    st.i = e;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { t: "num", v: Number(w) };
    if (w === "R") return { t: "R" };
    if (w === "true" || w === "false" || w === "null") return { t: w === "null" ? "null" : "bool" };
  }
  throw new JobError("BROKEN");
}

/** Dict als Liste von [Schluessel, Wert]; doppelte Schluessel -> BROKEN (der Parser nimmt den letzten). */
function parseDict(s, st, depth) {
  st.i += 2;
  const items = [];
  for (;;) {
    skipWs(s, st);
    if (s.startsWith(">>", st.i)) {
      st.i += 2;
      break;
    }
    if (st.i >= s.length) throw new JobError("BROKEN");
    items.push(parseValue(s, st, depth));
  }
  const flat = withRefs(items);
  if (flat.length % 2 !== 0) throw new JobError("BROKEN");
  const entries = new Map();
  for (let k = 0; k < flat.length; k += 2) {
    const key = flat[k];
    if (key.t !== "name" || entries.has(key.v)) throw new JobError("BROKEN");
    entries.set(key.v, flat[k + 1]);
  }
  return { t: "dict", entries };
}

/** Stream-Dict lesen; /F wie /Filter und /DP wie /DecodeParms (beide vorhanden = doppelter Schluessel). */
function streamDict(dictText) {
  const st = { i: 0 };
  const d = parseDict(dictText, st, 0);
  skipWs(dictText, st);
  if (st.i !== dictText.length) throw new JobError("BROKEN");
  const out = new Map();
  for (const [k, v] of d.entries) {
    const key = KEY_ALIASES[k] ?? k;
    if (out.has(key)) throw new JobError("BROKEN");
    out.set(key, v);
  }
  return out;
}

/** Filterliste; alles ausser Name oder Array von Namen -> UNSUPPORTED_FILTER. */
function filtersOf(dict) {
  const f = dict.get("Filter");
  if (f === undefined || f.t === "null") return [];
  if (f.t === "name") return [f.v];
  if (f.t === "arr" && f.items.every((x) => x.t === "name")) return f.items.map((x) => x.v);
  throw new JobError("UNSUPPORTED_FILTER");
}

/** DecodeParms: /Predictor > 1 mit /Columns > 10000 (oder nicht direkt lesbar) -> UNSUPPORTED_FILTER. */
function checkDecodeParms(dict) {
  const dp = dict.get("DecodeParms");
  if (dp === undefined || dp.t === "null") return;
  const list = dp.t === "arr" ? dp.items : [dp];
  for (const p of list) {
    if (p.t === "null") continue;
    if (p.t !== "dict") throw new JobError("UNSUPPORTED_FILTER");
    const pred = p.entries.get("Predictor");
    if (pred === undefined) continue;
    if (pred.t !== "num") throw new JobError("UNSUPPORTED_FILTER");
    if (pred.v <= 1) continue;
    const cols = p.entries.get("Columns");
    if (cols !== undefined && (cols.t !== "num" || cols.v > MAX_PREDICTOR_COLUMNS)) throw new JobError("UNSUPPORTED_FILTER");
  }
}

/** Ende des Stroms: direktes /Length muss auf "endstream" zeigen; sonst bis zum letzten "endstream" vor dem naechsten "endobj". */
function streamRange(buf, p, dict) {
  const len = dict.get("Length");
  if (len !== undefined && len.t === "num") {
    if (!Number.isSafeInteger(len.v) || len.v < 0) throw new JobError("BROKEN");
    const end = p + len.v;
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
 * Erste, billige Schicht (die verbindliche Grenze ist der Speicherwaechter des Kindprozesses in
 * src/lib/worker/child.ts): vor pdfjs alle Streams durchgehen, Flate nur mit begrenztem Inflate zaehlen.
 * Verschluesselte PDFs, verschleierte Namen, doppelte Schluessel, unklare Filter, grosse Predictor-Zeilen und
 * Stromgrenzen werden abgelehnt.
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
    const sd = streamDict(dict);
    const filters = filtersOf(sd);
    const { rawEnd, next } = streamRange(buf, p, sd);
    regionStart = next;
    from = next;
    if (filters.some((f) => !FLATE_FILTERS.has(f) && !ASCII_FILTERS.has(f) && !IMAGE_FILTERS.has(f))) {
      throw new JobError("UNSUPPORTED_FILTER");
    }
    checkDecodeParms(sd);
    const flate = filters.filter((f) => FLATE_FILTERS.has(f)).length;
    if (flate === 0) continue; // ungefiltert, nur ASCII oder nur Bildfilter: fuer Text nicht entpackt
    if (flate > 1) throw new JobError("UNSUPPORTED_FILTER");
    const raw = buf.subarray(p, rawEnd);
    if (filters.some((f) => ASCII_FILTERS.has(f))) {
      // Kette Flate+ASCII: nicht ohne Decodierung pruefbar -> Obergrenze des Flate-Verhaeltnisses (1032:1) einrechnen.
      decoded += raw.length * 1032;
    } else if (!FLATE_FILTERS.has(filters[0])) {
      throw new JobError("UNSUPPORTED_FILTER"); // Bildfilter vor Flate: nicht pruefbar
    } else {
      // Flate allein oder Flate gefolgt von Bildfiltern: der Flate-Anteil zaehlt.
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
  // Bibliothek ueber den vom Elternprozess aufgeloesten Pfad (argv[3], ohne Symlinks); sonst ueber node_modules.
  const lib = process.argv[3];
  const pdfjs = await (typeof lib === "string" && /[\\/]pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/.test(lib)
    ? import(pathToFileURL(lib).href)
    : import("pdfjs-dist/legacy/build/pdf.mjs"));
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
  // Waechter zuerst geordnet beenden: ein laufendes Waechter-Isolate kann process.exit blockieren.
  if (guard !== null) await guard.stop().catch(() => undefined);
  process.stdout.write(JSON.stringify(msg), () => process.exit(0));
}

try {
  for (const v of [MAX_PAGES, MAX_CHARS, MAX_DECODED, MAX_INPUT]) {
    if (!Number.isSafeInteger(v) || v <= 0) throw new JobError("BAD_PARAMS");
  }
  // Erst mit laufendem Selbstwaechter werden fremde Bytes gelesen.
  guard = await startGuard(PARAMS.guardMaxRssMb, PARAMS.guardDeadlineMs).catch(() => {
    throw new JobError("GUARD");
  });
  const input = await readInput();
  await reply({ ok: true, value: await run(new Uint8Array(input.buffer, input.byteOffset, input.byteLength)) });
} catch (err) {
  await reply({ ok: false, code: err instanceof JobError ? err.code : "FAILED" });
}
