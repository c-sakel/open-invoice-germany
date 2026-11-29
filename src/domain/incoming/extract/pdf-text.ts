/**
 * Textebene eines fremden PDFs. Das PDF wird nie im Hauptprozess gelesen: ein eigener Kindprozess
 * (src/workers/pdf-text-worker.mjs, gestartet ueber src/lib/worker/child.ts) liefert Zeilen je Seite oder nur einen
 * festen Fehlercode. Die Speichergrenze setzt der Waechter auf den RSS des Kindes (SIGKILL), nicht der Parser.
 * Laeufe strikt seriell: der naechste startet erst nach dem Ende des vorigen Kindes.
 */
import { runChild } from "@/lib/worker/child";
import {
  MAX_INCOMING_BYTES,
  MAX_TEXT_CHARS,
  MAX_TEXT_PAGES,
  MIN_TEXT_CHARS,
  PDF_TEXT_HEAP_MB,
  PDF_TEXT_MAX_DECODED_BYTES,
  PDF_TEXT_MAX_OUTPUT_BYTES,
  PDF_TEXT_MAX_RSS_MB,
  PDF_TEXT_TIMEOUT_MS,
} from "../limits";
import { runQueued } from "./worker-queue";

export type PdfTextUnreadable = "ENCRYPTED" | "BROKEN" | "TIMEOUT" | "OUT_OF_MEMORY" | "BUSY" | "TOO_LARGE" | "TOO_LARGE_DECODED" | "UNSUPPORTED_FILTER" | "MEMORY";

export type PdfTextResult =
  | { status: "OK"; pages: string[][]; chars: number; truncated: boolean }
  | { status: "NO_TEXT" }
  | { status: "UNREADABLE"; reason: PdfTextUnreadable };

const QUEUE_KEY = Symbol.for("oig.pdfText.state");
const WORKER_CODES = new Set(["ENCRYPTED", "BROKEN", "TOO_LARGE_DECODED", "UNSUPPORTED_FILTER"]);

/** Nur fuer Tests: anderes Kind-Skript, Zeit- bzw. RSS-Grenze. */
export interface PdfTextTestOptions {
  scriptPath?: string;
  timeoutMs?: number;
  maxRssMb?: number;
}

interface WorkerText {
  pages: string[][];
  chars: number;
  truncated: boolean;
}

function readText(v: unknown): WorkerText | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.pages) || o.pages.length > MAX_TEXT_PAGES) return null;
  if (typeof o.truncated !== "boolean") return null;
  const pages: string[][] = [];
  let chars = 0;
  for (const p of o.pages) {
    if (!Array.isArray(p) || !p.every((l): l is string => typeof l === "string")) return null;
    for (const l of p) chars += l.length;
    pages.push(p);
  }
  if (chars > MAX_TEXT_CHARS) return null;
  return { pages, chars, truncated: o.truncated };
}

export async function extractPdfText(bytes: Uint8Array, test: PdfTextTestOptions = {}): Promise<PdfTextResult> {
  if (bytes.byteLength > MAX_INCOMING_BYTES) return { status: "UNREADABLE", reason: "TOO_LARGE" };
  // Eigene Kopie: der Aufrufer darf seinen Puffer waehrend des Wartens in der Schlange weiterverwenden.
  const own = Uint8Array.from(bytes);
  const result = await runQueued(QUEUE_KEY, async (): Promise<PdfTextResult> => {
    const res = await runChild<unknown>({
      script: "pdf-text",
      scriptPath: test.scriptPath,
      input: own,
      params: { maxPages: MAX_TEXT_PAGES, maxChars: MAX_TEXT_CHARS, maxDecodedBytes: PDF_TEXT_MAX_DECODED_BYTES, maxInputBytes: MAX_INCOMING_BYTES },
      timeoutMs: test.timeoutMs ?? PDF_TEXT_TIMEOUT_MS,
      maxHeapMb: PDF_TEXT_HEAP_MB,
      maxRssMb: test.maxRssMb ?? PDF_TEXT_MAX_RSS_MB,
      maxOutputBytes: PDF_TEXT_MAX_OUTPUT_BYTES,
    });
    if (!res.ok) {
      if (res.reason === "TIMEOUT") return { status: "UNREADABLE", reason: "TIMEOUT" };
      if (res.reason === "MEMORY") return { status: "UNREADABLE", reason: "MEMORY" };
      if (res.reason === "OUT_OF_MEMORY") return { status: "UNREADABLE", reason: "OUT_OF_MEMORY" };
      const code = res.code ?? "";
      return { status: "UNREADABLE", reason: WORKER_CODES.has(code) ? (code as PdfTextUnreadable) : "BROKEN" };
    }
    const text = readText(res.value);
    if (text === null) return { status: "UNREADABLE", reason: "BROKEN" };
    if (text.chars < MIN_TEXT_CHARS) return { status: "NO_TEXT" };
    return { status: "OK", ...text };
  });
  return result ?? { status: "UNREADABLE", reason: "BUSY" };
}
