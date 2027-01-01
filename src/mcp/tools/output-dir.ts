/**
 * Zielverzeichnis fuer Dateiausgaben der MCP-Werkzeuge (Exporte): absolut, ohne Traversal, existiert als
 * Verzeichnis (Symlinks werden aufgeloest). Default: <Projekt>/exports.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "../project-root";

export class OutputDirError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutputDirError";
  }
}

export function resolveOutputDir(outputDir: string | undefined): string {
  if (!outputDir) {
    const dir = path.join(projectRoot(), "exports");
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  }
  if (!path.isAbsolute(outputDir)) throw new OutputDirError("outputDir muss ein absoluter Pfad sein.");
  if (outputDir.split(/[\\/]/).includes("..")) throw new OutputDirError("outputDir darf keine ..-Segmente enthalten.");
  let real: string;
  try {
    real = realpathSync(outputDir);
  } catch {
    throw new OutputDirError("outputDir existiert nicht.");
  }
  if (!statSync(real).isDirectory()) throw new OutputDirError("outputDir ist kein Verzeichnis.");
  return real;
}

/**
 * Datei ablegen. Im eigenen Ordner exports/ ersetzt ein neuer Export den alten; in einem angegebenen Ordner wird eine
 * vorhandene Datei mit anderem Inhalt nie ueberschrieben.
 */
export function writeOutputFile(dir: string, name: string, bytes: Uint8Array | string, outputDir: string | undefined): string {
  const file = path.join(dir, name);
  const content = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
  try {
    writeFileSync(file, content, { flag: outputDir ? "wx" : "w" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    if (!lstatSync(file).isFile() || !readFileSync(file).equals(content)) throw new OutputDirError(`${file} existiert bereits und bleibt unverändert.`);
  }
  return file;
}
