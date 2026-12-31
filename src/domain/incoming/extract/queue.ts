/**
 * Warteschlange fuer das Auslesen nach der Annahme (im Prozess, ein Beleg nach dem anderen). Die Annahme wartet nie darauf.
 * Immer zuerst lokal (E-Rechnung bzw. PDF-Text); danach KI nur mit eingeschalteter Automatik, nur fuer sonstige Belege
 * und nur, wenn der lokale Vorschlag unvollstaendig ist. Was hier verloren geht, holt der Scheduler-Job nach.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import type { ExtractionTransport } from "@/lib/extraction/types";
import { getExtractionStatus } from "@/domain/extraction/status";
import { ExtractionError } from "../errors";
import { isIncompleteSuggestion } from "./merge";
import { loadIncomingExtractions, mergeRows } from "./read";
import { extractIncomingOnce, type ExtractTrigger } from "./run";

/** Fehler des Dienstes selbst: weitere Belege derselben Firma wuerden dasselbe erleben, der Lauf endet fuer diese Firma. */
const SERVICE_FAILURES = new Set(["TIMEOUT", "AUTH", "HOST_NOT_ALLOWED", "NETWORK_BLOCKED", "RATE_LIMITED", "SERVER"]);

/** Ab dieser Laenge wird nicht weiter eingereiht (Speicher); der Nachlauf holt die uebrigen. */
const MAX_QUEUED = 200;
/** So lange nach der Annahme zeigt die Oberflaeche „wird gelesen“ statt der leeren Maske. */
const READING_WINDOW_MS = 45_000;
const STATE_KEY = Symbol.for("oig.incomingExtraction.queue");
interface QueueState {
  tail: Promise<void>;
  pending: number;
}
type WithState = { [STATE_KEY]?: QueueState };

function state(): QueueState {
  const g = globalThis as WithState;
  g[STATE_KEY] ??= { tail: Promise.resolve(), pending: 0 };
  return g[STATE_KEY];
}

/**
 * Automatische KI-Auslesung eines Belegs, falls sie hier gewollt ist: Automatik an, KI wirksam, sonstiger Beleg ohne KI-Zeile,
 * lokaler Vorschlag unvollstaendig. Gibt zurueck, ob ein KI-Lauf stattgefunden hat. `LIMIT_REACHED` und Co. werden nicht geworfen.
 */
export async function autoExtractAi(orgId: string, id: string, actor: string, trigger: ExtractTrigger, deps: { transport?: ExtractionTransport } = {}): Promise<"RAN" | "SKIPPED" | "STOP"> {
  const status = await getExtractionStatus(orgId);
  if (!status.enabled || !status.autoExtract) return "STOP";
  if (status.usedToday >= status.dailyLimit) return "STOP";
  const inv = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: { kind: true } });
  if (!inv || inv.kind !== "OTHER") return "SKIPPED";
  const rows = await loadIncomingExtractions(orgId, id);
  if (rows.some((r) => r.source === "AI")) return "SKIPPED";
  if (!isIncompleteSuggestion(mergeRows(rows))) return "SKIPPED";
  try {
    const r = await extractIncomingOnce(orgId, id, { mode: "AI", trigger, actor, transport: deps.transport });
    if (r === null) return "SKIPPED";
    // Der Lauf zaehlt (Zeile ist geschrieben); Dienstfehler beenden aber die Serie dieser Firma.
    return r.status === "FAILED" && r.reason !== null && SERVICE_FAILURES.has(r.reason) ? "STOP" : "RAN";
  } catch (e) {
    // Voraussetzung entfallen (Limit, ausgeschaltet, Status): diesen Beleg nicht, weitere nur bei Limit/Abschaltung abbrechen.
    if (e instanceof ExtractionError && (e.code === "LIMIT_REACHED" || e.code === "NOT_ENABLED" || e.code === "HOST_NOT_ALLOWED")) return "STOP";
    if (e instanceof ExtractionError) return "SKIPPED";
    throw e;
  }
}

async function processOne(incomingInvoiceId: string): Promise<void> {
  const row = await dbInternal.incomingInvoice.findUnique({ where: { id: incomingInvoiceId }, select: { orgId: true, createdBy: true } });
  if (!row) return;
  try {
    await extractIncomingOnce(row.orgId, incomingInvoiceId, { mode: "LOCAL", trigger: "RECEIVE", actor: row.createdBy });
  } catch (e) {
    if (e instanceof ExtractionError) return; // Beleg schon freigegeben o. ae.: nichts auszulesen
    throw e;
  }
  await autoExtractAi(row.orgId, incomingInvoiceId, row.createdBy, "RECEIVE");
}

/** Wird dieser frisch angenommene Beleg vermutlich gerade gelesen? Nur fuer die Anzeige: kurz nach der Annahme, noch ohne Ergebnis. */
export function isBeingRead(receivedAt: Date | null, results: number, now = new Date()): boolean {
  return process.env.INCOMING_EXTRACTION_AFTER_RECEIVE !== "0" && results === 0 && receivedAt !== null && now.getTime() - receivedAt.getTime() < READING_WINDOW_MS;
}

/** Haengt einen Auftrag an die gemeinsame Kette (ein Beleg nach dem anderen); endet mit ihm und wirft seinen Fehler. */
export function enqueueExtraction(task: () => Promise<void>): Promise<void> {
  const st = state();
  st.pending++;
  const run = st.tail.then(task).finally(() => {
    st.pending--;
  });
  st.tail = run.catch(() => undefined);
  return run;
}

/** Reiht das Auslesen eines angenommenen Belegs ein. Fehler werden nur mit Art und Code protokolliert (nie mit Inhalt). */
export function queueIncomingExtraction(incomingInvoiceId: string): void {
  // Tests (und Betreiber, die nur den Nachlauf wollen) schalten das Auslesen nach der Annahme ab.
  if (process.env.INCOMING_EXTRACTION_AFTER_RECEIVE === "0") return;
  if (state().pending >= MAX_QUEUED) return;
  void enqueueExtraction(() => processOne(incomingInvoiceId)).catch((e: unknown) => {
    console.error("Eingangsrechnung: Auslesen fehlgeschlagen", incomingInvoiceId, describeError(e));
  });
}

/** Wartet, bis alle bisher eingereihten Auslesungen fertig sind (Tests, geordnetes Beenden). */
export async function waitForIncomingExtractionQueue(): Promise<void> {
  let tail: Promise<void>;
  do {
    tail = state().tail;
    await tail;
  } while (tail !== state().tail);
}
