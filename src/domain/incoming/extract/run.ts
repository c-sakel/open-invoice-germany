/**
 * Auslese-Dienst: liest die Kopfdaten eines Belegs aus (lokal aus der E-Rechnung, dem PDF-Text oder per Texterkennung aus
 * dem Foto, optional ueber den konfigurierten Auslesedienst) und legt jedes Ergebnis als EINE neue, unveraenderliche Zeile ab (`IncomingExtraction`).
 * Die Rechnung selbst wird nie geaendert: ein Ergebnis ist nur ein Vorschlag fuer die Erfassungsmaske.
 * Der Beleginhalt ist Daten; Fehler tragen nur feste Codes, nie Eingabe- oder Antwortinhalt.
 */
import { dbInternal } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { runExclusive } from "@/lib/serial-queue";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { createChatCompletionsProvider } from "@/lib/extraction/chat-completions";
import { DEFAULT_EXTRACTION_HINTS, type ExtractionProviderInput, type ExtractionTransport } from "@/lib/extraction/types";
import { loadExtractionConfig } from "@/domain/extraction/settings";
import { getExtractionStatus } from "@/domain/extraction/status";
import type { ExtractionHintCode, ExtractionSuggestion } from "@/schemas/extraction";
import { ExtractionError, IncomingBusyError, IncomingFormatError } from "../errors";
import { jpegSanitize } from "@/lib/images/jpeg-info";
import { pngStripMetadata } from "@/lib/images/png-strip";
import { getIncomingFile } from "../files";
import { INCOMING_EXTRACT_PER_MINUTE, MIN_TEXT_CHARS } from "../limits";
import { parseIncomingXml } from "../parse";
import { suggestionFromEInvoice } from "./from-einvoice";
import { extractHeader, type HeuristicContext } from "./heuristic";
import { checkSuggestion } from "./plausibility";
import { recognizeText, type OcrImage } from "./ocr";
import { extractPdfJpegs } from "./pdf-images";
import { extractPdfText } from "./pdf-text";

export type ExtractMode = "LOCAL" | "AI";
export type ExtractTrigger = "RECEIVE" | "MANUAL" | "AUTO" | "API" | "MCP";
export type ExtractionSource = "EINVOICE" | "PDF_TEXT" | "OCR" | "AI";
export type ExtractionRunStatus = "OK" | "EMPTY" | "IMPLAUSIBLE" | "FAILED";

export interface ExtractOptions {
  mode: ExtractMode;
  trigger: ExtractTrigger;
  actor: string;
  /** Nur fuer Tests: Attrappe fuer den Netzpunkt der KI-Auslesung. */
  transport?: ExtractionTransport;
}

export interface ExtractionRunResult {
  id: string;
  source: ExtractionSource;
  status: ExtractionRunStatus;
  reason: string | null;
  suggestion: ExtractionSuggestion | null;
  hints: ExtractionHintCode[];
  plausible: boolean;
}

interface Outcome {
  source: ExtractionSource;
  status: ExtractionRunStatus;
  reason: string | null;
  suggestion: ExtractionSuggestion | null;
  hints: ExtractionHintCode[];
  plausible: boolean;
  model?: string;
  endpointHost?: string | null;
  pages?: number;
  bytesSent?: number;
  durationMs?: number;
}

interface InvoiceRow {
  id: string;
  kind: string;
  status: string;
  originalMime: string;
  receivedAt: Date;
}

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
const EDITABLE = new Set(["NEW", "CHECKED"]);
/** Quellen des lokalen Auslesens (ohne fremden Dienst); je Beleg ein automatischer Lauf. */
export const LOCAL_SOURCES = ["EINVOICE", "PDF_TEXT", "OCR"];

function isNothing(s: ExtractionSuggestion): boolean {
  return (
    s.supplierName === null &&
    s.supplierVatId === null &&
    s.number === null &&
    s.issueDate === null &&
    s.dueDate === null &&
    s.grossCents === null &&
    s.netCents === null &&
    s.taxCents === null &&
    s.taxes.length === 0 &&
    s.iban === null
  );
}

function failed(source: ExtractionSource, reason: string, extra: Partial<Outcome> = {}): Outcome {
  return { source, status: "FAILED", reason, suggestion: null, hints: [], plausible: false, ...extra };
}

/** Eigene Daten der Firma: solche Werte sind nie Lieferantendaten (IBAN, USt-IdNr., Name). */
export async function loadOwnContext(orgId: string, receivedAt: Date): Promise<HeuristicContext> {
  const [org, methods] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { legalName: true, accountHolder: true, ownerName: true, vatId: true, iban: true } }),
    dbInternal.paymentMethod.findMany({ where: { orgId, bankIban: { not: null } }, select: { bankIban: true } }),
  ]);
  const ownIbans = [org?.iban ?? null, ...methods.map((m) => m.bankIban)].filter((v): v is string => v !== null && v !== "");
  const ownNames = [org?.legalName, org?.accountHolder, org?.ownerName].filter((v): v is string => typeof v === "string" && v !== "");
  return { receivedAt, ownIbans, ownVatIds: org?.vatId ? [org.vatId] : [], ownNames };
}

function fromChecked(source: ExtractionSource, r: { suggestion: ExtractionSuggestion; hints: ExtractionHintCode[]; plausible: boolean }, extra: Partial<Outcome> = {}): Outcome {
  if (isNothing(r.suggestion)) return { source, status: "EMPTY", reason: "NOTHING_FOUND", suggestion: null, hints: r.hints, plausible: false, ...extra };
  return { source, status: r.plausible ? "OK" : "IMPLAUSIBLE", reason: null, suggestion: r.suggestion, hints: r.hints, plausible: r.plausible, ...extra };
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function localEInvoice(orgId: string, inv: InvoiceRow, ctx: HeuristicContext): Promise<Outcome> {
  const file = await getIncomingFile(orgId, inv.id, "xml");
  const text = decodeUtf8(file.bytes);
  if (text === null) return failed("EINVOICE", "NOT_UTF8");
  try {
    const parsed = parseIncomingXml(text);
    return fromChecked("EINVOICE", checkSuggestion(suggestionFromEInvoice(parsed), ctx));
  } catch (e) {
    if (e instanceof IncomingFormatError) return failed("EINVOICE", e.code);
    throw e;
  }
}

const noText = (source: "PDF_TEXT" | "OCR", extra: Partial<Outcome> = {}): Outcome => ({ source, status: "EMPTY", reason: "NO_TEXT", suggestion: null, hints: ["NO_TEXT"], plausible: false, ...extra });

/** Foto oder Scan: Texterkennung auf diesem Server. Ohne das Programm bleibt es bei „kein lesbarer Text“ (mit Hinweis). */
async function localImages(images: OcrImage[], ctx: HeuristicContext, started: number): Promise<Outcome> {
  const res = await recognizeText(images);
  const durationMs = Date.now() - started;
  if (res.status === "UNAVAILABLE") return noText("PDF_TEXT", { hints: ["NO_TEXT", "OCR_UNAVAILABLE"], durationMs });
  if (res.status === "UNREADABLE") {
    if (res.reason === "BUSY") throw new IncomingBusyError();
    return failed("OCR", res.reason, { durationMs });
  }
  const lines = res.pages.flat();
  if (lines.join("").replace(/\s+/g, "").length < MIN_TEXT_CHARS) return noText("OCR", { pages: res.pages.length, durationMs });
  const checked = extractHeader(lines, ctx, { ocr: true });
  const hints = new Set<ExtractionHintCode>(["OCR_CHECK", ...checked.hints]);
  if (res.truncated) hints.add("TEXT_TRUNCATED");
  return fromChecked("OCR", { ...checked, hints: [...hints] }, { pages: res.pages.length, durationMs });
}

async function localText(orgId: string, inv: InvoiceRow, ctx: HeuristicContext): Promise<Outcome> {
  const image = inv.originalMime === "image/jpeg" || inv.originalMime === "image/png" ? inv.originalMime : null;
  if (image === null && inv.originalMime !== "application/pdf") return noText("PDF_TEXT");
  const file = await getIncomingFile(orgId, inv.id, "original");
  const started = Date.now();
  if (image !== null) return localImages([{ mime: image, data: file.bytes }], ctx, started);
  const res = await extractPdfText(file.bytes);
  if (res.status === "UNREADABLE") {
    // Ausgelastet ist kein Ergebnis: ohne Zeile bleiben, spaeter erneut versuchen.
    if (res.reason === "BUSY") throw new IncomingBusyError();
    return failed("PDF_TEXT", res.reason, { durationMs: Date.now() - started });
  }
  if (res.status === "NO_TEXT") {
    // Gescanntes PDF: die Seitenbilder lesen. Andere Bildarten als JPEG liefert der Scanner nicht, dann bleibt es beim leeren Ergebnis.
    const pages = await extractPdfJpegs(file.bytes);
    if (pages.status === "UNREADABLE" && pages.reason === "BUSY") throw new IncomingBusyError();
    if (pages.status !== "OK" || pages.images.length === 0) return noText("PDF_TEXT", { durationMs: Date.now() - started });
    return localImages(pages.images.map((data) => ({ mime: "image/jpeg" as const, data })), ctx, started);
  }
  const checked = extractHeader(res.pages.flat(), ctx);
  const hints = res.truncated && !checked.hints.includes("TEXT_TRUNCATED") ? [...checked.hints, "TEXT_TRUNCATED" as const] : checked.hints;
  return fromChecked("PDF_TEXT", { ...checked, hints }, { pages: res.pages.length, durationMs: Date.now() - started });
}

async function runLocal(orgId: string, inv: InvoiceRow, ctx: HeuristicContext): Promise<Outcome> {
  return inv.kind === "EINVOICE" || inv.kind === "HYBRID" ? localEInvoice(orgId, inv, ctx) : localText(orgId, inv, ctx);
}

interface AiInput {
  input: ExtractionProviderInput;
  pages: number;
  truncated: boolean;
}

/** Eingabe fuer den Auslesedienst: Bild direkt, PDF mit Text als Textblock, sonst die JPEG-Seiten des PDFs; `null` = nichts Verwertbares. */
async function buildAiInput(orgId: string, inv: InvoiceRow, maxPages: number): Promise<AiInput | null> {
  const file = await getIncomingFile(orgId, inv.id, "original");
  if (inv.originalMime === "image/jpeg" || inv.originalMime === "image/png") {
    // Metadaten (EXIF/XMP/Standort, PNG-Textchunks) verlassen das Haus nie; das archivierte Original bleibt unveraendert.
    const clean = inv.originalMime === "image/jpeg" ? (jpegSanitize(Buffer.from(file.bytes))?.bytes ?? null) : pngStripMetadata(Buffer.from(file.bytes));
    if (clean === null) return null;
    return { input: { kind: "images", images: [{ mime: inv.originalMime, data: clean }] }, pages: 1, truncated: false };
  }
  if (inv.originalMime !== "application/pdf") return null;
  const text = await extractPdfText(file.bytes);
  if (text.status === "UNREADABLE" && text.reason === "BUSY") throw new IncomingBusyError();
  if (text.status === "OK") {
    const sent = text.pages.slice(0, maxPages);
    const joined = sent.flat().join("\n");
    if (joined.replace(/\s+/g, "").length >= MIN_TEXT_CHARS) {
      return { input: { kind: "text", text: joined }, pages: sent.length, truncated: text.truncated || text.pages.length > maxPages };
    }
  }
  const images = await extractPdfJpegs(file.bytes);
  if (images.status === "UNREADABLE" && images.reason === "BUSY") throw new IncomingBusyError();
  if (images.status !== "OK" || images.images.length === 0) return null;
  // Auch die Seitenbilder aus Fremd-PDFs ohne EXIF/XMP/Kommentare; nicht bereinigbare Seiten entfallen.
  const sent = images.images
    .slice(0, maxPages)
    .map((b) => jpegSanitize(Buffer.from(b))?.bytes ?? null)
    .filter((b): b is Buffer => b !== null);
  if (sent.length === 0) return null;
  return {
    input: { kind: "images", images: sent.map((data) => ({ mime: "image/jpeg" as const, data })) },
    pages: sent.length,
    truncated: false,
  };
}

/**
 * Der KI-Lauf selbst; laeuft je Firma seriell, damit die Limitpruefung und das Schreiben der Zeile nicht auseinanderlaufen.
 * Bewusste Grenze: Serie und Tageslimit gelten je Prozess. Die Anwendung ist ein Ein-Instanz-Betrieb (In-App-Scheduler,
 * Rate-Limits im Speicher); bei mehreren Instanzen oder einem Absturz waehrend des Aufrufs kann das Limit knapp ueberschritten werden.
 */
async function runAi(orgId: string, inv: InvoiceRow, ctx: HeuristicContext, opts: ExtractOptions): Promise<Outcome> {
  // Host und Freigabe bei JEDEM Lauf neu: eine geaenderte Freigabeliste wirkt sofort.
  const status = await getExtractionStatus(orgId);
  if (status.hostNotAllowed) throw new ExtractionError("HOST_NOT_ALLOWED");
  if (!status.enabled) throw new ExtractionError("NOT_ENABLED");
  if (status.usedToday >= status.dailyLimit) throw new ExtractionError("LIMIT_REACHED");
  const started = Date.now();
  const base: Partial<Outcome> = { endpointHost: status.endpointHost, model: status.model ?? undefined };
  let config;
  try {
    config = await loadExtractionConfig(orgId);
  } catch (e) {
    return failed("AI", e instanceof ExtractionError ? e.code : "AUTH", { ...base, durationMs: Date.now() - started });
  }
  if (config === null || !config.enabled) throw new ExtractionError("NOT_ENABLED");
  const built = await buildAiInput(orgId, inv, config.maxPages);
  if (built === null) return failed("AI", "NO_CONTENT", { ...base, durationMs: Date.now() - started });
  const provider = createChatCompletionsProvider({
    endpointUrl: config.endpointUrl,
    model: config.model,
    apiKey: config.apiKey,
    maxPages: config.maxPages,
    transport: opts.transport,
  });
  try {
    const res = await provider.extract(built.input, DEFAULT_EXTRACTION_HINTS);
    // Plausibilitaet auch fuer KI-Ergebnisse: eigene IBAN/USt-IdNr. entfernen, Summen und Saetze pruefen.
    const checked = checkSuggestion(res.suggestion, ctx);
    const hints = built.truncated && !checked.hints.includes("TEXT_TRUNCATED") ? [...checked.hints, "TEXT_TRUNCATED" as const] : checked.hints;
    return fromChecked("AI", { ...checked, hints }, { ...base, model: res.model, pages: built.pages, bytesSent: res.bytesSent, durationMs: Date.now() - started });
  } catch (e) {
    if (e instanceof ExtractionError) return failed("AI", e.code, { ...base, pages: built.pages, durationMs: Date.now() - started });
    console.error("Eingangsrechnung: KI-Auslesung fehlgeschlagen", describeError(e));
    return failed("AI", "SERVER", { ...base, pages: built.pages, durationMs: Date.now() - started });
  }
}

async function store(orgId: string, id: string, o: Outcome, opts: ExtractOptions, durationFallback: number): Promise<ExtractionRunResult> {
  const row = await dbInternal.incomingExtraction.create({
    data: {
      orgId,
      incomingInvoiceId: id,
      source: o.source,
      status: o.status,
      reason: o.reason,
      suggestionJson: o.suggestion === null ? null : JSON.stringify(o.suggestion),
      hintsJson: JSON.stringify(o.hints),
      model: o.model ?? null,
      endpointHost: o.endpointHost ?? null,
      pages: o.pages ?? 0,
      bytesSent: o.bytesSent ?? 0,
      durationMs: Math.min(o.durationMs ?? durationFallback, 2_000_000_000),
      trigger: opts.trigger,
      createdBy: opts.actor,
    },
    select: { id: true },
  });
  return { id: row.id, source: o.source, status: o.status, reason: o.reason, suggestion: o.suggestion, hints: o.hints, plausible: o.plausible };
}

async function loadInvoice(orgId: string, id: string): Promise<InvoiceRow> {
  const inv = id.length <= 64 ? await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: { id: true, kind: true, status: true, originalMime: true, receivedAt: true } }) : null;
  if (!inv) throw new NotFoundError(NOT_FOUND);
  return inv;
}

async function hasRow(orgId: string, id: string, sources: string[]): Promise<boolean> {
  return (await dbInternal.incomingExtraction.count({ where: { orgId, incomingInvoiceId: id, source: { in: sources } } })) > 0;
}

async function execute(orgId: string, id: string, opts: ExtractOptions, once: boolean): Promise<ExtractionRunResult | null> {
  if (opts.trigger === "MANUAL" || opts.trigger === "API" || opts.trigger === "MCP") {
    rateLimit(`incoming-extract:${orgId}`, { limit: INCOMING_EXTRACT_PER_MINUTE, windowMs: 60_000 });
  }
  const inv = await loadInvoice(orgId, id);
  if (!EDITABLE.has(inv.status)) throw new ExtractionError("STATUS_LOCKED");
  const started = Date.now();
  if (opts.mode === "LOCAL") {
    const body = async (): Promise<ExtractionRunResult | null> => {
      if (once && (await hasRow(orgId, id, LOCAL_SOURCES))) return null;
      const ctx = await loadOwnContext(orgId, inv.receivedAt);
      const outcome = await runLocal(orgId, inv, ctx);
      return store(orgId, id, outcome, opts, Date.now() - started);
    };
    return once ? runExclusive(`incoming-extract-local:${id}`, body) : body();
  }
  // KI: nur fuer Dateien ohne eigene Rechnungsdaten; bei einer E-Rechnung gelten die Daten der Datei.
  if (inv.kind !== "OTHER") throw new ExtractionError("E_INVOICE_AUTHORITATIVE");
  return runExclusive(`incoming-extract-ai:${orgId}`, async () => {
    if (once && (await hasRow(orgId, id, ["AI"]))) return null;
    // Zustand nach dem Warten in der Serie neu lesen: der Beleg kann inzwischen freigegeben sein.
    const current = await loadInvoice(orgId, id);
    if (!EDITABLE.has(current.status)) throw new ExtractionError("STATUS_LOCKED");
    const ctx = await loadOwnContext(orgId, current.receivedAt);
    const outcome = await runAi(orgId, current, ctx, opts);
    return store(orgId, id, outcome, opts, Date.now() - started);
  });
}

/**
 * Liest einen Beleg aus und legt das Ergebnis als neue Zeile ab. Wirft `ExtractionError` bei nicht erfuellten
 * Voraussetzungen (Status, nicht eingeschaltet, Tageslimit, E-Rechnung), sonst immer ein Ergebnis (auch FAILED).
 */
export async function extractIncoming(orgId: string, id: string, opts: ExtractOptions): Promise<ExtractionRunResult> {
  const r = await execute(orgId, id, opts, false);
  if (r === null) throw new Error("Auslesen ohne Ergebnis");
  return r;
}

/** Wie `extractIncoming`, legt aber nichts an, wenn fuer diese Art schon eine Zeile existiert (Warteschlange und Nachlauf). */
export function extractIncomingOnce(orgId: string, id: string, opts: ExtractOptions): Promise<ExtractionRunResult | null> {
  return execute(orgId, id, opts, true);
}
