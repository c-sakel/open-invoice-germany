/**
 * Uebersetzt die Kennung einer Server-Aktion (Kopfzeile `next-action`) in Datei und Name. Next.js schreibt die Zuordnung beim
 * Bauen nach `server-reference-manifest.json`. Fehlt die Datei oder die Kennung, ist das Ergebnis null: dann darf nur der
 * Inhaber (siehe actionAccess).
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export const ACTION_HEADER = "next-action";

export interface ActionName {
  file: string;
  name: string;
}

const MANIFEST = "server-reference-manifest.json";

/** Entwicklung und fertiger Build legen die Datei an verschiedenen Stellen ab. */
function manifestPath(): string {
  const dir = process.env.NODE_ENV === "production" ? ".next/server" : ".next/dev/server";
  return path.join(/* turbopackIgnore: true */ process.cwd(), dir, MANIFEST);
}

/** Inhalt des Manifests als Zuordnung Kennung -> Datei und Name; fremde oder unvollstaendige Eintraege entfallen. */
export function parseActionManifest(text: string): Map<string, ActionName> {
  const map = new Map<string, ActionName>();
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== "object" || raw === null) return map;
  for (const runtime of ["node", "edge"]) {
    const entries = (raw as Record<string, unknown>)[runtime];
    if (typeof entries !== "object" || entries === null) continue;
    for (const [id, value] of Object.entries(entries)) {
      const { filename, exportedName } = (value ?? {}) as { filename?: unknown; exportedName?: unknown };
      if (typeof filename !== "string" || typeof exportedName !== "string") continue;
      map.set(id, { file: filename.replace(/\\/g, "/").replace(/^\.\//, ""), name: exportedName });
    }
  }
  return map;
}

let cached: { file: string; mtimeMs: number; names: Map<string, ActionName> } | null = null;

export function resolveActionName(id: string, file: string = manifestPath()): ActionName | null {
  // Im fertigen Build aendert sich die Datei nicht; in der Entwicklung waechst sie mit jeder uebersetzten Seite.
  const frozen = process.env.NODE_ENV === "production" && cached?.file === file;
  if (!frozen) {
    try {
      const { mtimeMs } = statSync(file);
      if (!cached || cached.file !== file || cached.mtimeMs !== mtimeMs) cached = { file, mtimeMs, names: parseActionManifest(readFileSync(file, "utf8")) };
    } catch {
      console.error(`Rechte: ${MANIFEST} ist nicht lesbar. Server-Aktionen sind nur fuer Inhaber moeglich.`);
      return null;
    }
  }
  return cached?.names.get(id) ?? null;
}
