/**
 * Texterkennung fuer Belegfotos und Scans auf dem eigenen Server (Programm tesseract, im Docker-Image enthalten). Kein
 * fremder Dienst, kein Netz. Ablauf je Seite:
 *  1. JPEG in einem eigenen Kindprozess aufbereiten (src/workers/ocr-image-worker.mjs: aufrecht, Graustufen, Schatten weg);
 *     PNG geht nach Groessenpruefung und ohne Metadaten direkt weiter.
 *  2. tesseract ohne Shell starten: Bild ueber stdin, Ergebnis ueber stdout, leere Umgebung, keine Dateien. Zeit, Speicher
 *     und Ausgabe begrenzt `supervise`; wo vorhanden setzt prlimit dieselben Grenzen zusaetzlich im Betriebssystem.
 * Laeufe strikt seriell. Fehlt das Programm oder steht RECEIPT_OCR=off, ist das Ergebnis UNAVAILABLE.
 */
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { jpegInfo } from "@/lib/images/jpeg-info";
import { pngSize } from "@/lib/images/png-size";
import { pngStripMetadata } from "@/lib/images/png-strip";
import { runChild, supervise } from "@/lib/worker/child";
import {
  MAX_INCOMING_BYTES,
  OCR_CPU_SECONDS,
  OCR_IMAGE_HEAP_MB,
  OCR_IMAGE_TIMEOUT_MS,
  OCR_MAX_ADDRESS_MB,
  OCR_MAX_OUTPUT_BYTES,
  OCR_MAX_PIXELS,
  OCR_MAX_RSS_MB,
  OCR_RUN_MS,
  OCR_TARGET_PIXELS,
  OCR_TIMEOUT_MS,
} from "../limits";
import { linesFromTsv, type OcrLines } from "./ocr-text";
import { runQueued } from "./worker-queue";

export interface OcrImage {
  mime: "image/jpeg" | "image/png";
  data: Uint8Array;
}

export type OcrFailure = "BROKEN" | "TOO_LARGE" | "TIMEOUT" | "MEMORY" | "BUSY" | "OCR_FAILED";
export type OcrResult = { status: "OK"; pages: string[][]; truncated: boolean } | { status: "UNAVAILABLE" } | { status: "UNREADABLE"; reason: OcrFailure };

const QUEUE_KEY = Symbol.for("oig.ocr.state");
const LANGS_KEY = Symbol.for("oig.ocr.languages");
const BIN_DIRS = ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const ENV: NodeJS.ProcessEnv = { NODE_ENV: "production", PATH: "/usr/bin:/bin", LANG: "C.UTF-8", OMP_THREAD_LIMIT: "1" };
/** Weniger sicher gelesene Woerter: vermutlich liegt die Seite auf der Seite, zweiter Versuch mit Lageerkennung. */
const MIN_SURE_WORDS = 6;

type Env = Readonly<Record<string, string | undefined>>;

function findProgram(name: string): string | null {
  for (const dir of BIN_DIRS) {
    const file = path.posix.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // naechstes Verzeichnis
    }
  }
  return null;
}

async function program(bin: string, args: string[], input: Uint8Array): Promise<{ ok: true; out: string } | { ok: false; reason: OcrFailure }> {
  const limiter = process.platform === "linux" ? findProgram("prlimit") : null;
  const limits = [`--cpu=${OCR_CPU_SECONDS}`, `--as=${OCR_MAX_ADDRESS_MB * 1024 * 1024}`, "--fsize=0", "--core=0"];
  const run = await supervise(limiter ?? bin, limiter === null ? args : [...limits, bin, ...args], {
    input,
    env: ENV,
    timeoutMs: OCR_TIMEOUT_MS,
    maxRssMb: OCR_MAX_RSS_MB,
    maxOutputBytes: OCR_MAX_OUTPUT_BYTES,
  });
  if (run === null) return { ok: false, reason: "OCR_FAILED" };
  if (run.killReason === "TIMEOUT" || run.signal === "SIGXCPU") return { ok: false, reason: "TIMEOUT" };
  if (run.killReason === "MEMORY" || run.killReason === "RSS_UNREADABLE") return { ok: false, reason: "MEMORY" };
  if (run.killReason !== null || run.code !== 0) return { ok: false, reason: "OCR_FAILED" };
  return { ok: true, out: run.out.toString("utf8") };
}

/** Sprachen des Programms (Deutsch zuerst, Englisch dazu); null ohne passende Sprachdaten. Je Programmpfad einmal abgefragt. */
async function languages(bin: string): Promise<string | null> {
  const g = globalThis as { [LANGS_KEY]?: Map<string, string | null> };
  const cache = (g[LANGS_KEY] ??= new Map());
  const known = cache.get(bin);
  if (known !== undefined) return known;
  const r = await program(bin, ["--list-langs"], new Uint8Array());
  if (!r.ok) return null; // nicht merken: naechster Beleg fragt erneut
  const installed = new Set(r.out.split("\n").map((l) => l.trim()));
  const langs = ["deu", "eng"].filter((l) => installed.has(l)).join("+") || null;
  cache.set(bin, langs);
  return langs;
}

/** Ist die Texterkennung auf diesem Server vorhanden und eingeschaltet? */
export async function ocrAvailable(env: Env = process.env): Promise<boolean> {
  if (env.RECEIPT_OCR === "off") return false;
  const bin = findProgram("tesseract");
  return bin !== null && (await languages(bin)) !== null;
}

function readGray(v: unknown): Buffer | null {
  if (typeof v !== "object" || v === null) return null;
  const { width, height, gray } = v as { width?: unknown; height?: unknown; gray?: unknown };
  if (typeof width !== "number" || typeof height !== "number" || typeof gray !== "string") return null;
  const pixels = Buffer.from(gray, "base64");
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || pixels.length !== width * height) return null;
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`, "latin1"), pixels]);
}

/** Bild fuer das Programm: selbst erzeugtes Graubild (PGM) bzw. geprueftes PNG. */
async function prepare(image: OcrImage): Promise<{ ok: true; data: Buffer } | { ok: false; reason: OcrFailure }> {
  const bytes = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  if (bytes.length > MAX_INCOMING_BYTES) return { ok: false, reason: "TOO_LARGE" };
  if (image.mime === "image/png") {
    const size = pngSize(bytes);
    if (size !== null && size.width * size.height > OCR_MAX_PIXELS) return { ok: false, reason: "TOO_LARGE" };
    const clean = pngStripMetadata(bytes);
    if (size === null || clean === null || size.width < 1 || size.height < 1) return { ok: false, reason: "BROKEN" };
    return { ok: true, data: clean };
  }
  // Groesse aus dem Bildkopf, bevor der Dekoder Speicher fuer alle Bildpunkte anlegt.
  const info = jpegInfo(bytes);
  if (info === null) return { ok: false, reason: "BROKEN" };
  if (info.width * info.height > OCR_MAX_PIXELS) return { ok: false, reason: "TOO_LARGE" };
  const r = await runChild<unknown>({
    script: "ocr-image",
    input: bytes,
    params: { maxInputBytes: MAX_INCOMING_BYTES, maxPixels: OCR_MAX_PIXELS, targetPixels: OCR_TARGET_PIXELS },
    timeoutMs: OCR_IMAGE_TIMEOUT_MS,
    maxHeapMb: OCR_IMAGE_HEAP_MB,
    maxRssMb: OCR_MAX_RSS_MB,
    maxOutputBytes: OCR_TARGET_PIXELS * 2,
  });
  if (!r.ok) {
    if (r.reason === "TIMEOUT") return { ok: false, reason: "TIMEOUT" };
    if (r.reason === "MEMORY" || r.reason === "OUT_OF_MEMORY") return { ok: false, reason: "MEMORY" };
    return { ok: false, reason: r.code === "TOO_LARGE" ? "TOO_LARGE" : "BROKEN" };
  }
  const pgm = readGray(r.value);
  return pgm === null ? { ok: false, reason: "BROKEN" } : { ok: true, data: pgm };
}

async function readPage(bin: string, langs: string, image: OcrImage): Promise<{ ok: true; lines: string[] } | { ok: false; reason: OcrFailure }> {
  const ready = await prepare(image);
  if (!ready.ok) return ready;
  // Ein Block, Zeile fuer Zeile (6): Kassenbons und Summenzeilen behalten Bezeichnung und Betrag in einer Zeile.
  const read = async (mode: string): Promise<{ ok: true; text: OcrLines } | { ok: false; reason: OcrFailure }> => {
    const r = await program(bin, ["stdin", "stdout", "-l", langs, "--psm", mode, "tsv"], ready.data);
    return r.ok ? { ok: true, text: linesFromTsv(r.out) } : r;
  };
  const first = await read("6");
  if (first.ok && first.text.sureWords >= MIN_SURE_WORDS) return { ok: true, lines: first.text.lines };
  // Kaum etwas Lesbares: einmal mit Erkennung der Lage (1), das dreht auch quer liegende Seiten.
  const turned = await read("1");
  if (turned.ok && (!first.ok || turned.text.sureWords > first.text.sureWords)) return { ok: true, lines: turned.text.lines };
  return first.ok ? { ok: true, lines: first.text.lines } : first;
}

/** Text je Seite. Ist eine von mehreren Seiten nicht lesbar oder die Zeit um, gelten die uebrigen (`truncated`). */
export async function recognizeText(images: readonly OcrImage[], env: Env = process.env): Promise<OcrResult> {
  if (env.RECEIPT_OCR === "off") return { status: "UNAVAILABLE" };
  const bin = findProgram("tesseract");
  if (bin === null) return { status: "UNAVAILABLE" };
  const result = await runQueued(QUEUE_KEY, async (): Promise<OcrResult> => {
    const langs = await languages(bin);
    if (langs === null) return { status: "UNAVAILABLE" };
    const deadline = Date.now() + OCR_RUN_MS;
    const pages: string[][] = [];
    let failure: OcrFailure | null = null;
    for (const image of images) {
      if (pages.length > 0 && Date.now() > deadline) {
        failure = "TIMEOUT";
        break;
      }
      const page = await readPage(bin, langs, image);
      if (page.ok) pages.push(page.lines);
      else failure = page.reason;
    }
    if (pages.length === 0) return { status: "UNREADABLE", reason: failure ?? "BROKEN" };
    return { status: "OK", pages, truncated: failure !== null };
  });
  return result ?? { status: "UNREADABLE", reason: "BUSY" };
}
