/**
 * Scheduler-Job "extraction": holt das lokale Auslesen fuer Belege der letzten 7 Tage nach, die noch keine lokale Auslesezeile
 * haben, und fuehrt die automatische KI-Auslesung aus (nur mit Automatik, im Tageslimit je Firma). Seriell; je Lauf hoechstens
 * `AUTO_EXTRACT_BATCH` Belege. Die Zusammenfassung enthaelt nur Zahlen.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import type { ExtractionTransport } from "@/lib/extraction/types";
import { ExtractionError, IncomingBusyError } from "../errors";
import { AUTO_EXTRACT_BATCH } from "../limits";
import { autoExtractAi } from "./queue";
import { extractIncomingOnce } from "./run";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Frische Belege gehoeren der Warteschlange der Annahme; der Nachlauf fasst sie erst nach dieser Zeit an. */
const MIN_AGE_MS = 2 * 60_000;
/** Hoechstens so viele Kandidaten je Firma werden fuer die KI-Pruefung angesehen. */
const AI_SCAN = 100;
const ACTOR = "scheduler";

export interface ExtractionJobSummary {
  local: number;
  ai: number;
  failed: number;
  /** Firmen, bei denen die Automatik wegen Tageslimit oder Abschaltung angehalten wurde. */
  stopped: number;
}

export async function runExtractionJob(now: Date, opts: { transport?: ExtractionTransport; batch?: number } = {}): Promise<ExtractionJobSummary> {
  const summary: ExtractionJobSummary = { local: 0, ai: 0, failed: 0, stopped: 0 };
  let budget = opts.batch ?? AUTO_EXTRACT_BATCH;
  const from = new Date(now.getTime() - WINDOW_MS);
  const to = new Date(now.getTime() - MIN_AGE_MS);
  const window = { receivedAt: { gte: from, lte: to }, status: { in: ["NEW", "CHECKED"] } };

  // 1. Lokal nachholen (aelteste zuerst).
  const missing = await dbInternal.incomingInvoice.findMany({
    where: { ...window, extractions: { none: { source: { in: ["EINVOICE", "PDF_TEXT"] } } } },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    take: budget,
    select: { id: true, orgId: true },
  });
  for (const m of missing) {
    if (budget <= 0) break;
    budget--;
    try {
      const r = await extractIncomingOnce(m.orgId, m.id, { mode: "LOCAL", trigger: "AUTO", actor: ACTOR });
      if (r !== null) summary.local++;
    } catch (e) {
      if (e instanceof ExtractionError || e instanceof IncomingBusyError) continue;
      summary.failed++;
      console.error("Eingangsrechnung: Nachlauf Auslesen fehlgeschlagen", m.id, describeError(e));
    }
  }

  // 2. KI automatisch, je Firma mit eingeschalteter Automatik, im Tageslimit.
  const orgs = await dbInternal.extractionSettings.findMany({ where: { enabled: true, autoExtract: true }, select: { orgId: true }, orderBy: { orgId: "asc" } });
  for (const { orgId } of orgs) {
    if (budget <= 0) break;
    const candidates = await dbInternal.incomingInvoice.findMany({
      where: { ...window, orgId, kind: "OTHER", extractions: { none: { source: "AI" } } },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: AI_SCAN,
      select: { id: true },
    });
    for (const c of candidates) {
      if (budget <= 0) break;
      try {
        const r = await autoExtractAi(orgId, c.id, ACTOR, "AUTO", { transport: opts.transport });
        if (r === "STOP") {
          summary.stopped++;
          break;
        }
        if (r === "RAN") {
          summary.ai++;
          budget--;
        }
      } catch (e) {
        if (e instanceof IncomingBusyError) continue;
        summary.failed++;
        console.error("Eingangsrechnung: automatische KI-Auslesung fehlgeschlagen", c.id, describeError(e));
      }
    }
  }
  return summary;
}
