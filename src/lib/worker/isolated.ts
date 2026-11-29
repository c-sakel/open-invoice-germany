/**
 * Fuehrt fremde Bytes in einem eigenen Worker-Thread mit Heap- und Zeitgrenze aus. Je Auftrag ein
 * Worker; bei Zeitablauf wird er per `terminate()` beendet. Meldungen aus dem Worker tragen nie
 * Eingabeinhalt (nur feste Codes).
 */
import path from "node:path";
import { Worker } from "node:worker_threads";

/** Abfrageintervall des Speicherwaechters. */
const RSS_POLL_MS = 25;

export interface IsolatedJob<I> {
  /** Auftragsname; das Produktivskript kennt "pdf-attachments". */
  job: string;
  input: I;
  /** Zahlengrenzen fuer das Worker-Skript (das Skript hat keine Projekt-Importe). */
  params?: Record<string, number>;
  timeoutMs: number;
  maxHeapMb: number;
  /**
   * Speicherwaechter unabhaengig vom Parser: Wachstum des Prozess-RSS (MiB) seit dem Start des Auftrags; bei
   * Ueberschreitung wird der Worker beendet (Ergebnis MEMORY). RSS ist prozessweit, der Wert muss grosszuegig sein.
   * Faengt ArrayBuffer-Speicher, den `resourceLimits` nicht begrenzt.
   */
  maxRssGrowthMb?: number;
  /** Welches Produktivskript laeuft; Standard "incoming". */
  script?: WorkerScript;
  /** Nur fuer Tests: anderes Worker-Skript. */
  scriptPath?: string;
}

export type WorkerScript = "incoming" | "mail" | "fints" | "pdf-text";

export type IsolatedResult<O> =
  | { ok: true; value: O }
  | { ok: false; reason: "TIMEOUT" | "OUT_OF_MEMORY" | "MEMORY" | "CRASHED" | "ERROR"; code?: string };

/** Pfad des Worker-Skripts, relativ zum Arbeitsverzeichnis (auch im Standalone-Output aufloesbar). */
export function workerScriptPath(script: WorkerScript = "incoming"): string {
  const file =
    script === "mail"
      ? "mail-worker.mjs"
      : script === "fints"
        ? "fints-worker.mjs"
        : script === "pdf-text"
          ? "pdf-text-worker.mjs"
          : "incoming-worker.mjs";
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), "src", "workers", file);
}

interface WorkerMessage {
  ok: boolean;
  value?: unknown;
  code?: unknown;
}

function isWorkerMessage(m: unknown): m is WorkerMessage {
  return typeof m === "object" && m !== null && typeof (m as { ok?: unknown }).ok === "boolean";
}

export function runIsolated<I, O>(spec: IsolatedJob<I>): Promise<IsolatedResult<O>> {
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker;
    let watcher: ReturnType<typeof setInterval> | undefined;
    const finish = (r: IsolatedResult<O>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (watcher !== undefined) clearInterval(watcher);
      void worker.terminate().catch(() => undefined);
      resolve(r);
    };
    try {
      worker = new Worker(spec.scriptPath ?? workerScriptPath(spec.script), {
        workerData: { job: spec.job, input: spec.input, params: spec.params ?? {} },
        // Hinweis: env: {} sperrt weder Netz noch Dateizugriff des Threads. Der Schutz besteht nur darin,
        // dass das Skript eigener Code ist, fremde Bytes nie ausfuehrt und Heap/Zeit begrenzt sind.
        env: {},
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: spec.maxHeapMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
    } catch {
      resolve({ ok: false, reason: "CRASHED" });
      return;
    }
    // Ausgaben des Workers verwerfen.
    worker.stdout.resume();
    worker.stderr.resume();
    if (spec.maxRssGrowthMb !== undefined) {
      const limit = spec.maxRssGrowthMb * 1024 * 1024;
      const base = process.memoryUsage.rss();
      watcher = setInterval(() => {
        if (process.memoryUsage.rss() - base > limit) finish({ ok: false, reason: "MEMORY" });
      }, RSS_POLL_MS);
    }
    const timer = setTimeout(() => finish({ ok: false, reason: "TIMEOUT" }), spec.timeoutMs);
    worker.on("message", (m: unknown) => {
      if (!isWorkerMessage(m)) return finish({ ok: false, reason: "CRASHED" });
      if (m.ok) return finish({ ok: true, value: m.value as O });
      finish({ ok: false, reason: "ERROR", code: typeof m.code === "string" ? m.code : undefined });
    });
    worker.on("error", (err: Error & { code?: string }) => {
      finish({ ok: false, reason: err.code === "ERR_WORKER_OUT_OF_MEMORY" ? "OUT_OF_MEMORY" : "ERROR", code: "WORKER_ERROR" });
    });
    worker.on("exit", () => finish({ ok: false, reason: "CRASHED" }));
  });
}
