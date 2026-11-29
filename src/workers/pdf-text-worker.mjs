/**
 * Worker: Textebene eines fremden PDFs (Belegauslesung). Reines ESM-JavaScript ohne Projekt-Importe.
 * Die Bibliothek wird nur hier geladen. Es wird nichts ausgefuehrt und nichts nachgeladen:
 * keine Skripte (isEvalSupported false), keine XFA-Formulare, keine Schriftdateien/CMaps ueber Netz oder
 * Dateisystem, kein Canvas. Ausgabe: Zeilen je Seite; Fehler nur als fester Code.
 * Grenzen kommen aus workerData.params (src/domain/incoming/limits.ts).
 */
import { parentPort, workerData } from "node:worker_threads";

class JobError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const PARAMS = workerData?.params ?? {};
const MAX_PAGES = PARAMS.maxPages;
const MAX_CHARS = PARAMS.maxChars;
/** Zeilen: Textstuecke mit gleicher Grundlinie (Toleranz in PDF-Einheiten). */
const LINE_TOLERANCE = 2.5;
const MAX_LINE_CHARS = 400;
const MAX_ITEMS_PER_PAGE = 50_000;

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
  for (const v of [MAX_PAGES, MAX_CHARS]) {
    if (!Number.isSafeInteger(v) || v <= 0) throw new JobError("BAD_PARAMS");
  }
  parentPort.postMessage({ ok: true, value: await run(workerData.input) });
} catch (err) {
  parentPort.postMessage({ ok: false, code: err instanceof JobError ? err.code : "FAILED" });
}
