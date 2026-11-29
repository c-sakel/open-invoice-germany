/**
 * Selbstwaechter eines Kindprozesses (src/lib/worker/child.ts). Laeuft als worker_thread IM Kind auf einem eigenen
 * OS-Thread: weder ein blockierter Parser im Kind noch eine blockierte Event-Loop im Elternprozess halten ihn auf.
 * Alle 10 ms wird der RSS des eigenen Prozesses gelesen; bei Ueberschreitung der Grenze oder nach Ablauf der eigenen
 * Frist beendet er den ganzen Prozess hart (SIGKILL). Vorher schreibt er eine kurze Marke direkt auf fd 1, damit der
 * Elternprozess den Grund kennt. Reines ESM-JavaScript ohne Projekt-Importe.
 */
import { writeSync } from "node:fs";
import { Worker, isMainThread, workerData } from "node:worker_threads";

/** Marke auf stdout vor dem Selbstabbruch; gefolgt von MEMORY oder TIMEOUT. */
export const GUARD_MARK = "\n#OIG-GUARD:";
const POLL_MS = 10;
const MIB = 1024 * 1024;

function die(reason) {
  try {
    writeSync(1, `${GUARD_MARK}${reason}\n`);
  } catch {
    // Pipe voll oder geschlossen: der Abbruch selbst ist wichtiger als die Marke.
  }
  process.kill(process.pid, "SIGKILL");
}

/**
 * Startet den Waechter und wartet, bis sein Thread laeuft. Wirft, wenn er nicht startet (der Aufrufer bricht dann ab:
 * ohne Waechter wird nichts Fremdes gelesen). Rueckgabe: `stop()` beendet den Waechter geordnet; der Aufrufer ruft es
 * vor process.exit auf (ein noch laufendes Waechter-Isolate kann das Beenden sonst blockieren: V8-Hintergrundjobs
 * warten auf eine GC dieses Isolates).
 */
export function startGuard(maxRssMb, deadlineMs) {
  if (!Number.isSafeInteger(maxRssMb) || maxRssMb <= 0 || !Number.isSafeInteger(deadlineMs) || deadlineMs <= 0) {
    return Promise.reject(new Error("GUARD_PARAMS"));
  }
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { oigGuard: true, maxRssBytes: maxRssMb * MIB, deadlineMs } });
    const onGone = () => die("GUARD"); // Waechter unerwartet weg -> fail-closed
    // Erst nach dem Start nicht mehr am Leben halten (vorher wuerde der Prozess sonst ohne Waechter enden).
    w.once("online", () => {
      w.unref();
      resolve({
        stop: async () => {
          w.off("error", onGone);
          w.off("exit", onGone);
          w.on("error", () => undefined);
          await w.terminate();
        },
      });
    });
    w.once("error", onGone);
    w.once("exit", onGone);
    setTimeout(() => reject(new Error("GUARD_START")), 5000).unref();
  });
}

if (!isMainThread && workerData?.oigGuard === true) {
  const { maxRssBytes, deadlineMs } = workerData;
  const start = Date.now();
  setInterval(() => {
    if (process.memoryUsage.rss() > maxRssBytes) die("MEMORY");
    else if (Date.now() - start > deadlineMs) die("TIMEOUT");
  }, POLL_MS);
}
