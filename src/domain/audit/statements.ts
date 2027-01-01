/** Archivierte Kontoauszuege im Pruefpaket: Dateien eines Imports und ihr Name im Ordner kontoauszuege/. */

/** Bytes der archivierten Auszuege eines Imports: [{sha256, path, size}] aus archiveJson (fremde/defekte Formen -> leer). */
export function parseArchiveJson(json: string | null): { sha256: string; path: string; size: number }[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const out: { sha256: string; path: string; size: number }[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.sha256 === "string" && /^[0-9a-f]{64}$/.test(rec.sha256) && typeof rec.path === "string" && typeof rec.size === "number") {
        out.push({ sha256: rec.sha256, path: rec.path, size: rec.size });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export const statementName = (sha256: string): string => `kontoauszuege/${sha256}.xml`;
