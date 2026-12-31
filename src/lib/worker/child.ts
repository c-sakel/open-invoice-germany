/**
 * Fuehrt ein eigenes Skript mit fremden Bytes in einem KINDPROZESS aus (statt in einem Worker-Thread). Die
 * Speichergrenze kommt vom Betriebssystem-Prozess, nicht vom Parser: ein Waechter liest den RSS genau dieses
 * Kind-PIDs und beendet das Kind bei Ueberschreitung per SIGKILL; der Speicher ist danach sicher frei.
 *
 * - Node-Flags werden explizit gesetzt; execArgv/NODE_OPTIONS des Elternprozesses werden nicht vererbt
 *   (spawn statt fork, eigene leere Umgebung: keine Geheimnisse wie DATABASE_URL oder AUTH_SECRET in der Umgebung).
 *   Das Kind laeuft unter derselben uid; das Berechtigungsmodell (--permission, nur lesend auf wenige Verzeichnisse)
 *   sperrt zusaetzlich Dateizugriffe ausserhalb, Kindprozesse und Schreiben.
 * - Eingabe: Bytes ueber stdin. Ergebnis: eine JSON-Zeile ueber stdout, Groesse begrenzt. stderr wird verworfen.
 * - Der Lauf gilt erst nach dem Ende des Kindes als beendet ("close" folgt auf "exit"), damit eine Warteschlange
 *   nie zwei Kinder gleichzeitig laufen laesst.
 * - Zwei Waechter: der Selbstwaechter im Kind (src/workers/child-guard.mjs, eigener Thread, gleiche Grenze, Frist =
 *   Zeitgrenze + GUARD_GRACE_MS) haengt nicht an der Event-Loop des Elternprozesses; der Waechter hier ist die zweite
 *   Schicht. Er arbeitet fail-closed (wiederholt unlesbarer RSS -> Abbruch) und endet mit dem "exit" des Kindes
 *   (eine wiederverwendete PID wird nie gemessen).
 */
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Abfrageintervall des Speicherwaechters: Linux liest /proc (billig), andere Plattformen rufen `ps` auf. */
const RSS_POLL_MS_LINUX = 10;
const RSS_POLL_MS_OTHER = 50;
/** Unlesbarer RSS so oft hintereinander -> Abbruch (fail-closed). */
const MAX_RSS_READ_FAILURES = 3;
/** Eigene Frist des Selbstwaechters im Kind: Zeitgrenze plus dieser Rand. */
const GUARD_GRACE_MS = 1000;
/** Marke des Selbstwaechters auf stdout (gleich GUARD_MARK in src/workers/child-guard.mjs). */
const GUARD_MARK = "\n#OIG-GUARD:";
const KIB = 1024;
/** Einzige Umgebung des Kindes (und des ps-Aufrufs): keine Geheimnisse, kein NODE_OPTIONS, kein PATH. */
const CHILD_ENV: NodeJS.ProcessEnv = { NODE_ENV: "production" };
const MIB = 1024 * 1024;

export type ChildScript = "pdf-text" | "ocr-image";

export interface ChildJob {
  input: Uint8Array;
  /**
   * Zahlengrenzen fuer das Skript (das Skript hat keine Projekt-Importe); werden als JSON-Argument uebergeben, ergaenzt
   * um guardMaxRssMb und guardDeadlineMs fuer den Selbstwaechter.
   */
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
  /** Nur fuer Tests: andere RSS-Messung des Elternwaechters. */
  rssReader?: (pid: number) => Promise<number | null>;
}

/** Fehler-`code`: GUARD = Selbstwaechter im Kind, RSS_UNREADABLE = Elternwaechter konnte nicht messen, OUTPUT_TOO_LARGE. */
export type ChildResult<O> =
  | { ok: true; value: O }
  | { ok: false; reason: "TIMEOUT" | "MEMORY" | "OUT_OF_MEMORY" | "CRASHED" | "ERROR"; code?: string };

/** Pfad des Kind-Skripts, relativ zum Arbeitsverzeichnis (auch im Standalone-Output aufloesbar). */
const CHILD_FILES: Record<ChildScript, string> = { "pdf-text": "pdf-text-worker.mjs", "ocr-image": "ocr-image-worker.mjs" };
/**
 * Bibliothek je Skript (relativ zum Arbeitsverzeichnis): das Kind laedt sie ueber den hier aufgeloesten Pfad (argv[3])
 * statt ueber node_modules-Aufloesung; ihr Paketverzeichnis ist zusaetzlich lesbar.
 */
const CHILD_LIBRARY: Record<ChildScript, { entry: string; dir: string }> = {
  "pdf-text": { entry: "node_modules/pdfjs-dist/legacy/build/pdf.mjs", dir: "node_modules/pdfjs-dist" },
  "ocr-image": { entry: "node_modules/pdfjs-dist/legacy/image_decoders/pdf.image_decoders.mjs", dir: "node_modules/pdfjs-dist" },
};

/** Pfad ohne Symlinks; fehlt er, bleibt er unveraendert (das Kind scheitert dann beim Laden, fail-closed). */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

interface ChildPaths {
  script: string;
  library: string;
  readDirs: string[];
}

/**
 * Alle Pfade fuer das Kind ohne Symlinks: das Berechtigungsmodell prueft beim Aufloesen eines Symlinks auch das
 * Link-Verzeichnis selbst (z. B. ein verlinktes node_modules oder /var auf macOS). Deshalb bekommt das Kind Skript und
 * Bibliothek bereits aufgeloest, und nur aufgeloeste Verzeichnisse sind lesbar.
 */
function childPaths(script: ChildScript, scriptFile: string): ChildPaths {
  const cwd = process.cwd();
  const lib = CHILD_LIBRARY[script];
  const realScript = real(scriptFile);
  const readDirs = new Set([
    real(path.resolve(/*turbopackIgnore: true*/ cwd, "src", "workers")),
    path.dirname(realScript),
    real(path.resolve(/*turbopackIgnore: true*/ cwd, lib.dir)),
  ]);
  return { script: realScript, library: real(path.resolve(/*turbopackIgnore: true*/ cwd, lib.entry)), readDirs: [...readDirs] };
}

/**
 * Berechtigungsmodell von Node: Dateizugriff nur lesend auf die genannten Verzeichnisse, keine Kindprozesse, kein
 * Schreiben, keine Addons. Worker nur fuer den Selbstwaechter (--allow-worker). Liest pdfjs durch eine Luecke Code
 * aus, kommt er so weder an /proc/<eltern>/environ noch an Dateien der App.
 */
function permissionArgs(paths: ChildPaths): string[] {
  return ["--permission", "--allow-worker", ...paths.readDirs.map((d) => `--allow-fs-read=${d}${path.sep}`)];
}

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

type KillReason = "TIMEOUT" | "MEMORY" | "RSS_UNREADABLE" | "OUTPUT";

export interface SupervisedJob {
  input: Uint8Array;
  timeoutMs: number;
  maxRssMb: number;
  maxOutputBytes: number;
  env: NodeJS.ProcessEnv;
  rssReader?: (pid: number) => Promise<number | null>;
}

export interface SupervisedRun {
  /** Ausgabe bis zur Obergrenze. */
  out: Buffer;
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Eigener Abbruch (SIGKILL); wirksam nur, wenn `signal` SIGKILL ist. */
  killReason: KillReason | null;
}

/**
 * Startet ein Programm ohne Shell mit Bytes auf stdin und ueberwacht Zeit, RSS und Ausgabemenge (SIGKILL). Ergebnis erst
 * nach dem Ende des Prozesses; `null`, wenn er nicht startet. Auch fuer fremde Programme (src/domain/incoming/extract/ocr.ts).
 */
export function supervise(file: string, args: readonly string[], spec: SupervisedJob): Promise<SupervisedRun | null> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      child = spawn(file, args, { env: spec.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve(null);
      return;
    }
    const pid = child.pid;
    let killReason: KillReason | null = null;
    const chunks: Buffer[] = [];
    let outBytes = 0;

    const kill = (why: KillReason) => {
      if (killReason !== null) return;
      killReason = why;
      child.kill("SIGKILL");
    };

    const timer = setTimeout(() => kill("TIMEOUT"), spec.timeoutMs);
    let watcher: ReturnType<typeof setInterval> | undefined;
    let exited = false;
    const stopWatcher = () => {
      exited = true;
      if (watcher !== undefined) clearInterval(watcher);
      watcher = undefined;
    };
    if (pid !== undefined) {
      const limit = spec.maxRssMb * MIB;
      let reading = false;
      let failures = 0;
      watcher = setInterval(
        () => {
          if (reading || killReason !== null || exited) return;
          reading = true;
          void (spec.rssReader ?? readRss)(pid).then((rss) => {
            reading = false;
            if (exited) return; // Kind schon beendet: die PID koennte bereits einem anderen Prozess gehoeren
            if (rss === null) {
              if (++failures >= MAX_RSS_READ_FAILURES) kill("RSS_UNREADABLE");
              return;
            }
            failures = 0;
            if (rss > limit) kill("MEMORY");
          });
        },
        process.platform === "linux" ? RSS_POLL_MS_LINUX : RSS_POLL_MS_OTHER,
      );
    }

    child.on("error", () => {
      // Start gescheitert (kein PID): "close" traegt dann kein Ergebnis.
      if (pid === undefined) {
        clearTimeout(timer);
        resolve(null);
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
    child.on("exit", stopWatcher);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      stopWatcher();
      if (pid !== undefined) resolve({ out: Buffer.concat(chunks), code, signal, killReason });
    });

    child.stdin.end(Buffer.from(spec.input.buffer, spec.input.byteOffset, spec.input.byteLength));
  });
}

export async function runChild<O>(spec: ChildJob): Promise<ChildResult<O>> {
  const paths = childPaths(spec.script, spec.scriptPath ?? childScriptPath(spec.script));
  const args = [
    ...permissionArgs(paths),
    `--max-old-space-size=${spec.maxHeapMb}`,
    "--max-semi-space-size=16",
    "--disallow-code-generation-from-strings",
    paths.script,
    JSON.stringify({ ...spec.params, guardMaxRssMb: spec.maxRssMb, guardDeadlineMs: spec.timeoutMs + GUARD_GRACE_MS }),
    paths.library,
  ];
  // Leere Umgebung: weder NODE_OPTIONS noch Geheimnisse des Elternprozesses; cwd wie der Elternprozess.
  const run = await supervise(process.execPath, args, { ...spec, env: CHILD_ENV });
  if (run === null) return { ok: false, reason: "CRASHED" };
  const { code, signal, killReason } = run;
  const out = run.out.toString("utf8");
  // Vollstaendiges Ergebnis zuerst: es gilt, auch wenn das Kind danach (beim Beenden) getoetet wurde.
  if (killReason !== "OUTPUT") {
    let msg: unknown;
    try {
      msg = JSON.parse(out);
    } catch {
      msg = undefined;
    }
    if (isChildMessage(msg)) {
      if (msg.ok) return { ok: true, value: msg.value as O };
      return { ok: false, reason: "ERROR", code: typeof msg.code === "string" ? msg.code : undefined };
    }
  }
  // Selbstwaechter: hat er das Kind beendet, war ein spaeteres kill() hier wirkungslos.
  const mark = out.lastIndexOf(GUARD_MARK);
  if (signal === "SIGKILL" && mark >= 0) {
    const why = out.slice(mark + GUARD_MARK.length).trim();
    return { ok: false, reason: why === "TIMEOUT" ? "TIMEOUT" : "MEMORY", code: "GUARD" };
  }
  if (killReason === "OUTPUT") return { ok: false, reason: "ERROR", code: "OUTPUT_TOO_LARGE" };
  // Eigene Abbrueche nur werten, wenn sie gewirkt haben (SIGKILL).
  if (signal === "SIGKILL" && killReason === "TIMEOUT") return { ok: false, reason: "TIMEOUT" };
  if (signal === "SIGKILL" && killReason === "MEMORY") return { ok: false, reason: "MEMORY" };
  if (signal === "SIGKILL" && killReason === "RSS_UNREADABLE") return { ok: false, reason: "MEMORY", code: "RSS_UNREADABLE" };
  // V8-Heap-Grenze: der Prozess bricht mit SIGABRT bzw. Code 134 ab.
  if (signal === "SIGABRT" || code === 134) return { ok: false, reason: "OUT_OF_MEMORY" };
  return { ok: false, reason: "CRASHED" };
}
