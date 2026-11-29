/**
 * Fuehrt ein eigenes Skript mit fremden Bytes in einem KINDPROZESS aus (statt in einem Worker-Thread). Die
 * Speichergrenze kommt vom Betriebssystem-Prozess, nicht vom Parser: ein Waechter liest den RSS genau dieses
 * Kind-PIDs und beendet das Kind bei Ueberschreitung per SIGKILL; der Speicher ist danach sicher frei.
 *
 * - Node-Flags werden explizit gesetzt; execArgv/NODE_OPTIONS des Elternprozesses werden nicht vererbt
 *   (spawn statt fork, eigene leere Umgebung: keine Geheimnisse wie DATABASE_URL oder AUTH_SECRET im Kind).
 * - Eingabe: Bytes ueber stdin. Ergebnis: eine JSON-Zeile ueber stdout, Groesse begrenzt. stderr wird verworfen.
 * - Der Lauf gilt erst nach dem Ende des Kindes als beendet ("close" folgt auf "exit"), damit eine Warteschlange
 *   nie zwei Kinder gleichzeitig laufen laesst.
 */
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Abfrageintervall des Speicherwaechters: Linux liest /proc (billig), andere Plattformen rufen `ps` auf. */
const RSS_POLL_MS_LINUX = 10;
const RSS_POLL_MS_OTHER = 50;
const KIB = 1024;
/** Einzige Umgebung des Kindes (und des ps-Aufrufs): keine Geheimnisse, kein NODE_OPTIONS, kein PATH. */
const CHILD_ENV: NodeJS.ProcessEnv = { NODE_ENV: "production" };
const MIB = 1024 * 1024;

export type ChildScript = "pdf-text";

export interface ChildJob {
  input: Uint8Array;
  /** Zahlengrenzen fuer das Skript (das Skript hat keine Projekt-Importe); werden als JSON-Argument uebergeben. */
  params: Record<string, number>;
  timeoutMs: number;
  /** V8-Heap des Kindes (--max-old-space-size). */
  maxHeapMb: number;
  /** Absolute RSS-Obergrenze des Kindes (MiB); Ueberschreitung -> SIGKILL -> MEMORY. */
  maxRssMb: number;
  /** Obergrenze der Ergebnisausgabe (Bytes); Ueberschreitung -> SIGKILL -> ERROR/OUTPUT_TOO_LARGE. */
  maxOutputBytes: number;
  script: ChildScript;
  /** Nur fuer Tests: anderes Skript. */
  scriptPath?: string;
}

export type ChildResult<O> =
  | { ok: true; value: O }
  | { ok: false; reason: "TIMEOUT" | "MEMORY" | "OUT_OF_MEMORY" | "CRASHED" | "ERROR"; code?: string };

/** Pfad des Kind-Skripts, relativ zum Arbeitsverzeichnis (auch im Standalone-Output aufloesbar). */
const CHILD_FILES: Record<ChildScript, string> = { "pdf-text": "pdf-text-worker.mjs" };

export function childScriptPath(script: ChildScript): string {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), "src", "workers", CHILD_FILES[script]);
}

/** RSS (Bytes) eines Prozesses; null, wenn nicht lesbar (z. B. schon beendet). */
async function readRss(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const status = await readFile(`/proc/${pid}/status`, "latin1");
      const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
      return m ? Number(m[1]) * KIB : null;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], { timeout: 1000, env: CHILD_ENV, encoding: "utf8" }, (err, stdout) => {
      if (err) return resolve(null);
      const kb = Number(stdout.trim());
      resolve(Number.isFinite(kb) && kb > 0 ? kb * KIB : null);
    });
  });
}

function isChildMessage(m: unknown): m is { ok: boolean; value?: unknown; code?: unknown } {
  return typeof m === "object" && m !== null && typeof (m as { ok?: unknown }).ok === "boolean";
}

export function runChild<O>(spec: ChildJob): Promise<ChildResult<O>> {
  return new Promise((resolve) => {
    const args = [
      `--max-old-space-size=${spec.maxHeapMb}`,
      "--max-semi-space-size=16",
      "--disallow-code-generation-from-strings",
      spec.scriptPath ?? childScriptPath(spec.script),
      JSON.stringify(spec.params),
    ];
    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      // Leere Umgebung: weder NODE_OPTIONS noch Geheimnisse des Elternprozesses; cwd wie der Elternprozess.
      child = spawn(process.execPath, args, { env: CHILD_ENV, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve({ ok: false, reason: "CRASHED" });
      return;
    }
    const pid = child.pid;
    let killReason: "TIMEOUT" | "MEMORY" | "OUTPUT" | null = null;
    let spawnFailed = false;
    let done = false;
    const chunks: Buffer[] = [];
    let outBytes = 0;

    const kill = (why: "TIMEOUT" | "MEMORY" | "OUTPUT") => {
      if (killReason !== null) return;
      killReason = why;
      child.kill("SIGKILL");
    };

    const timer = setTimeout(() => kill("TIMEOUT"), spec.timeoutMs);
    let watcher: ReturnType<typeof setInterval> | undefined;
    if (pid !== undefined) {
      const limit = spec.maxRssMb * MIB;
      let reading = false;
      watcher = setInterval(
        () => {
          if (reading || killReason !== null) return;
          reading = true;
          void readRss(pid).then((rss) => {
            reading = false;
            if (rss !== null && rss > limit) kill("MEMORY");
          });
        },
        process.platform === "linux" ? RSS_POLL_MS_LINUX : RSS_POLL_MS_OTHER,
      );
    }

    const finish = (r: ChildResult<O>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watcher !== undefined) clearInterval(watcher);
      resolve(r);
    };

    child.on("error", () => {
      // Start gescheitert (kein PID): es folgt kein "close".
      if (pid === undefined) {
        spawnFailed = true;
        finish({ ok: false, reason: "CRASHED" });
      }
    });
    child.stdin.on("error", () => undefined); // Kind hat stdin geschlossen oder ist beendet (EPIPE)
    child.stdout.on("data", (b: Buffer) => {
      outBytes += b.length;
      if (outBytes > spec.maxOutputBytes) {
        kill("OUTPUT");
        return;
      }
      chunks.push(b);
    });
    child.on("close", (code, signal) => {
      if (spawnFailed) return;
      if (killReason === "TIMEOUT") return finish({ ok: false, reason: "TIMEOUT" });
      if (killReason === "MEMORY") return finish({ ok: false, reason: "MEMORY" });
      if (killReason === "OUTPUT") return finish({ ok: false, reason: "ERROR", code: "OUTPUT_TOO_LARGE" });
      // V8-Heap-Grenze: der Prozess bricht mit SIGABRT bzw. Code 134 ab.
      if (signal === "SIGABRT" || code === 134) return finish({ ok: false, reason: "OUT_OF_MEMORY" });
      let msg: unknown;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return finish({ ok: false, reason: "CRASHED" });
      }
      if (!isChildMessage(msg)) return finish({ ok: false, reason: "CRASHED" });
      if (msg.ok) return finish({ ok: true, value: msg.value as O });
      finish({ ok: false, reason: "ERROR", code: typeof msg.code === "string" ? msg.code : undefined });
    });

    child.stdin.end(Buffer.from(spec.input.buffer, spec.input.byteOffset, spec.input.byteLength));
  });
}
