/**
 * Alte Belege ohne Betrag noch einmal auslesen (Knopf in der Belegliste). Laeuft im Hintergrund ueber dieselbe Kette wie das
 * Auslesen nach der Annahme, einzeln eingereiht, damit frische Belege dazwischen drankommen. Es entstehen nur neue Vorschlaege;
 * der Beleg selbst wird nie geaendert. Belege mit Angaben von Hand oder mit Buchung sind ausgeschlossen, auch noch direkt vor dem Lesen.
 * Der Zustand liegt im Prozess: bricht er ab, bleiben die uebrigen Belege einfach offen.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import type { Prisma } from "@/generated/prisma/client";
import { ExtractionError, IncomingBusyError } from "../errors";
import { REREAD_BATCH } from "../limits";
import { autoExtractAi, enqueueExtraction } from "./queue";
import { extractIncoming, LOCAL_SOURCES } from "./run";

/** Wer gerade erst gelesen wurde, liefert dasselbe Ergebnis noch einmal; so kommt auch jeder weitere Lauf bei den uebrigen Belegen an. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** Was vor dem Start dieses Servers gelesen wurde, kann von einer aelteren Version stammen: nach einem Update sofort wieder dran. */
const STARTED_AT_MS = Date.now() - process.uptime() * 1000;
/** Frische Belege gehoeren der Warteschlange der Annahme. */
const MIN_AGE_MS = 2 * 60_000;

const STATE_KEY = Symbol.for("oig.incomingExtraction.reread");
interface RereadRun {
  total: number;
  done: number;
  finished: Promise<void>;
}
type WithState = { [STATE_KEY]?: Map<string, RereadRun> };

function runs(): Map<string, RereadRun> {
  const g = globalThis as WithState;
  g[STATE_KEY] ??= new Map();
  return g[STATE_KEY];
}

/** Ungebuchte, noch bearbeitbare Belege ohne Betrag: weder aus der Datei noch von Hand noch als Vorschlag. */
function withoutAmount(orgId: string, now: Date): Prisma.IncomingInvoiceWhereInput {
  return {
    orgId,
    kind: "OTHER",
    status: { in: ["NEW", "CHECKED"] },
    docType: { not: "OTHER" },
    bookedEntryId: null,
    manualJson: null,
    grossCents: null,
    payableCents: null,
    receivedAt: { lte: new Date(now.getTime() - MIN_AGE_MS) },
    extractions: { none: { AND: [{ suggestionJson: { not: null } }, { NOT: { suggestionJson: { contains: '"grossCents":null' } } }] } },
  };
}

const recentlyRead = (now: Date): Prisma.IncomingExtractionWhereInput => ({ source: { in: LOCAL_SOURCES }, createdAt: { gt: new Date(Math.max(now.getTime() - RETRY_AFTER_MS, STARTED_AT_MS)) } });

export interface RereadState {
  /** Belege ohne Betrag, die ein Lauf jetzt lesen wuerde. */
  open: number;
  /** Belege ohne Betrag, bei denen das Auslesen gerade erst nichts gefunden hat. */
  unreadable: number;
  running: { total: number; done: number } | null;
}

export async function rereadState(orgId: string, now: Date = new Date()): Promise<RereadState> {
  const where = withoutAmount(orgId, now);
  const [open, unreadable] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: { AND: [where, { extractions: { none: recentlyRead(now) } }] } }),
    dbInternal.incomingInvoice.count({ where: { AND: [where, { extractions: { some: recentlyRead(now) } }] } }),
  ]);
  const run = runs().get(orgId);
  return { open, unreadable, running: run ? { total: run.total, done: run.done } : null };
}

async function readAll(orgId: string, ids: readonly string[], actor: string, now: Date, run: RereadRun): Promise<void> {
  let ai = true;
  for (const id of ids) {
    try {
      await enqueueExtraction(async () => {
        // Seit dem Klick kann der Beleg erfasst, gebucht oder gelesen worden sein.
        const still = await dbInternal.incomingInvoice.count({ where: { AND: [withoutAmount(orgId, now), { id }] } });
        if (still === 0) return;
        await extractIncoming(orgId, id, { mode: "LOCAL", trigger: "AUTO", actor });
        if (ai && (await autoExtractAi(orgId, id, actor, "AUTO")) === "STOP") ai = false;
      });
    } catch (e) {
      // Ausgelastet oder inzwischen gesperrt: bleibt offen bzw. entfaellt, der Lauf geht weiter.
      if (!(e instanceof IncomingBusyError) && !(e instanceof ExtractionError)) console.error("Belege neu auslesen fehlgeschlagen", id, describeError(e));
    }
    run.done++;
  }
}

/** Startet einen Lauf (hoechstens `REREAD_BATCH` Belege, neueste zuerst) und kehrt sofort zurueck; je Firma laeuft immer nur einer. */
export async function startReread(orgId: string, actor: string, opts: { now?: Date; batch?: number } = {}): Promise<{ started: number }> {
  const all = runs();
  if (all.has(orgId)) return { started: 0 };
  const now = opts.now ?? new Date();
  // Vor dem ersten await eintragen, damit ein Doppelklick keinen zweiten Lauf startet.
  const run: RereadRun = { total: 0, done: 0, finished: Promise.resolve() };
  all.set(orgId, run);
  try {
    const rows = await dbInternal.incomingInvoice.findMany({
      where: { AND: [withoutAmount(orgId, now), { extractions: { none: recentlyRead(now) } }] },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: opts.batch ?? REREAD_BATCH,
      select: { id: true },
    });
    run.total = rows.length;
    run.finished = readAll(orgId, rows.map((r) => r.id), actor, now, run).finally(() => all.delete(orgId));
    return { started: rows.length };
  } catch (e) {
    all.delete(orgId);
    throw e;
  }
}

/** Wartet auf den laufenden Lauf der Firma (Tests). */
export async function waitForReread(orgId: string): Promise<void> {
  await runs().get(orgId)?.finished;
}
