/**
 * Scheduler-Job "extraction": holt das lokale Auslesen fuer Belege der letzten 7 Tage nach, die noch keine lokale Auslesezeile
 * haben, und fuehrt die automatische KI-Auslesung aus (nur mit Automatik, im Tageslimit je Firma). Seriell; je Lauf hoechstens
 * `AUTO_EXTRACT_BATCH` Belege. Die Zusammenfassung enthaelt nur Zahlen.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import type { ExtractionTransport } from "@/lib/extraction/types";
import { ExtractionError, IncomingBusyError } from "../errors";
import { AUTO_EXTRACT_BATCH, AUTO_EXTRACT_RUN_MS } from "../limits";
import { autoExtractAi } from "./queue";
import { extractIncomingOnce, LOCAL_SOURCES } from "./run";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Frische Belege gehoeren der Warteschlange der Annahme; der Nachlauf fasst sie erst nach dieser Zeit an. */
const MIN_AGE_MS = 2 * 60_000;
/** Seitengroesse und Obergrenze der angesehenen Kandidaten je Lauf (bzw. je Firma fuer die KI). */
const PAGE = 100;
const MAX_SCAN = 2_000;
const ACTOR = "scheduler";

export interface ExtractionJobSummary {
  local: number;
  ai: number;
  failed: number;
  /** Firmen, bei denen die Automatik wegen Tageslimit oder Abschaltung angehalten wurde. */
  stopped: number;
}

export async function runExtractionJob(now: Date, opts: { transport?: ExtractionTransport; batch?: number; maxRunMs?: number } = {}): Promise<ExtractionJobSummary> {
  const summary: ExtractionJobSummary = { local: 0, ai: 0, failed: 0, stopped: 0 };
  let budget = opts.batch ?? AUTO_EXTRACT_BATCH;
  const from = new Date(now.getTime() - WINDOW_MS);
  const to = new Date(now.getTime() - MIN_AGE_MS);
  // Gesamtzeitgrenze der KI-Auslesung: der Job laeuft vor anderen Scheduler-Jobs und darf sie nie aufhalten.
  const deadline = Date.now() + (opts.maxRunMs ?? AUTO_EXTRACT_RUN_MS);
  let timedOut = false;
  const window = { receivedAt: { gte: from, lte: to }, status: { in: ["NEW", "CHECKED"] } };

  // 1. Lokal nachholen (aelteste zuerst, seitenweise). Ausgelastete Belege (BUSY) verbrauchen kein Budget.
  let cursor: string | undefined;
  for (let scanned = 0; budget > 0 && scanned < MAX_SCAN; scanned += PAGE) {
    const page = await dbInternal.incomingInvoice.findMany({
      where: { ...window, extractions: { none: { source: { in: LOCAL_SOURCES } } } },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, orgId: true },
    });
    for (const m of page) {
      if (budget <= 0) break;
      try {
        const r = await extractIncomingOnce(m.orgId, m.id, { mode: "LOCAL", trigger: "AUTO", actor: ACTOR });
        budget--;
        if (r !== null) summary.local++;
      } catch (e) {
        if (e instanceof IncomingBusyError) continue;
        budget--;
        if (e instanceof ExtractionError) continue;
        summary.failed++;
        console.error("Eingangsrechnung: Nachlauf Auslesen fehlgeschlagen", m.id, describeError(e));
      }
    }
    if (page.length < PAGE) break;
    cursor = page[page.length - 1].id;
  }

  // 2. KI automatisch, je Firma mit eingeschalteter Automatik, im Tageslimit. Lokal vollstaendige Belege (SKIPPED, keine
  // Zeile) bleiben Kandidaten; deshalb wird seitenweise weitergeblaettert, damit sie neuere Belege nie verdraengen.
  const orgs = await dbInternal.extractionSettings.findMany({ where: { enabled: true, autoExtract: true }, select: { orgId: true }, orderBy: { orgId: "asc" } });
  for (const { orgId } of orgs) {
    if (timedOut) break;
    if (Date.now() >= deadline) {
      summary.stopped++;
      break;
    }
    let aiCursor: string | undefined;
    let stop = false;
    for (let scanned = 0; !stop && budget > 0 && scanned < MAX_SCAN; scanned += PAGE) {
      const candidates = await dbInternal.incomingInvoice.findMany({
        where: { ...window, orgId, kind: "OTHER", extractions: { none: { source: "AI" } } },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
        take: PAGE,
        ...(aiCursor ? { cursor: { id: aiCursor }, skip: 1 } : {}),
        select: { id: true },
      });
      for (const c of candidates) {
        if (budget <= 0) break;
        if (Date.now() >= deadline) {
          summary.stopped++;
          timedOut = true;
          stop = true;
          break;
        }
        try {
          const r = await autoExtractAi(orgId, c.id, ACTOR, "AUTO", { transport: opts.transport });
          if (r === "STOP") {
            // Wurde der Lauf selbst mit Dienstfehler beendet, steht seine Zeile bereits: sie zaehlt als Versuch.
            summary.stopped++;
            stop = true;
            break;
          }
          if (r === "RAN") {
            summary.ai++;
            budget--;
          }
        } catch (e) {
          if (e instanceof IncomingBusyError) continue;
          budget--;
          summary.failed++;
          console.error("Eingangsrechnung: automatische KI-Auslesung fehlgeschlagen", c.id, describeError(e));
        }
      }
      if (candidates.length < PAGE) break;
      aiCursor = candidates[candidates.length - 1].id;
    }
  }
  return summary;
}
