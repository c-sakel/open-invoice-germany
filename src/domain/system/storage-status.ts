/**
 * Speicherplatz, Ordner und letzte Sicherung. Bewusst ohne Scheduler: Kontrollen und Verfahrensdokumentation lesen diese Angaben
 * und laufen selbst als Hintergrundaufgabe; ein Import des Schedulers von hier waere ein Kreis.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { archiveRoot } from "@/lib/archive/storage";
import { isDiskLow, type DiskState, type DiskVolume } from "@/domain/system/disk";

export const WATCHDOG_BACKUP_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export interface DiskSpace {
  freeBytes: number;
  totalBytes: number;
  /** Frei / gesamt; null, wenn die Gesamtgroesse nicht ermittelbar ist. */
  ratio: number | null;
  /** Kennung des Dateisystems: gleiche Werte liegen auf demselben Datentraeger. */
  device: string;
}

/** Freier Platz des Dateisystems unter `dir` (null, wenn nicht ermittelbar). */
export async function diskSpace(dir: string): Promise<DiskSpace | null> {
  try {
    const [s, st] = await Promise.all([fs.statfs(dir), fs.stat(dir)]);
    const total = Number(s.blocks);
    const bsize = Number(s.bsize);
    return { freeBytes: Number(s.bavail) * bsize, totalBytes: total * bsize, ratio: total > 0 ? Number(s.bavail) / total : null, device: String(st.dev) };
  } catch {
    return null;
  }
}

export interface DirectoryUsage {
  bytes: number;
  /** false = Zaehlung bei `maxEntries` abgebrochen, `bytes` ist eine Untergrenze. */
  complete: boolean;
}

/** Summe der Dateigroessen unter `dir` (ohne Verknuepfungen zu folgen); null, wenn das Verzeichnis nicht lesbar ist. */
export async function directoryUsage(dir: string, maxEntries = 100_000): Promise<DirectoryUsage | null> {
  let bytes = 0;
  let seen = 0;
  try {
    const stack = [dir];
    for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
      for await (const entry of await fs.opendir(current)) {
        if (++seen > maxEntries) return { bytes, complete: false };
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) stack.push(abs);
        // Eine zwischenzeitlich geloeschte Datei (Zwischenablage) zaehlt nicht.
        else if (entry.isFile()) bytes += (await fs.stat(abs).catch(() => null))?.size ?? 0;
      }
    }
  } catch {
    return null;
  }
  return { bytes, complete: true };
}

/** Verzeichnis der Anhaenge (wie `src/lib/attachments/storage.ts`). */
export function attachmentsDir(): string {
  const dir = process.env.ATTACHMENTS_DIR || "./data/attachments";
  return path.isAbsolute(dir) ? dir : path.resolve(/*turbopackIgnore: true*/ process.cwd(), dir);
}

/** Liest die letzte Zeile `OK <ISO>` aus der Statusdatei der Sicherung (`BACKUP_STATUS_FILE`). */
export async function readBackupStatus(file: string | undefined = process.env.BACKUP_STATUS_FILE): Promise<{ lastOkAt: string } | null> {
  if (!file) return null;
  try {
    const lines = (await fs.readFile(file, "utf8")).split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^OK (\d{4}-\d{2}-\d{2}T\S+)\s*$/.exec(lines[i] ?? "");
      if (m?.[1] && !Number.isNaN(Date.parse(m[1]))) return { lastOkAt: m[1] };
    }
  } catch {
    /* Datei fehlt/unlesbar -> keine Angabe */
  }
  return null;
}

/**
 * Datentraeger unter Belegarchiv und Anhaengen. Liegen beide auf demselben (Regelfall), ist es ein Eintrag.
 * Den Eigenanteil zaehlt die Funktion mit `usage: "low"` nur bei knappem Platz (Verzeichnisdurchlauf).
 */
export async function loadDisks(usage: "low" | "always"): Promise<DiskState[]> {
  const dirs: Record<DiskVolume, string> = { archive: archiveRoot(), attachments: attachmentsDir() };
  const byDevice = new Map<string, DiskState>();
  for (const volume of Object.keys(dirs) as DiskVolume[]) {
    const space = await diskSpace(dirs[volume]);
    if (!space || space.totalBytes <= 0) continue;
    const known = byDevice.get(space.device);
    if (known) known.volumes.push(volume);
    else byDevice.set(space.device, { volumes: [volume], freeBytes: space.freeBytes, totalBytes: space.totalBytes, ownBytes: null, ownComplete: true });
  }
  const disks = [...byDevice.values()];
  for (const disk of disks) {
    if (usage === "low" && !isDiskLow(disk)) continue;
    const parts = await Promise.all(disk.volumes.map((v) => directoryUsage(dirs[v])));
    if (parts.some((p) => p === null)) continue;
    disk.ownBytes = parts.reduce((sum, p) => sum + (p?.bytes ?? 0), 0);
    disk.ownComplete = parts.every((p) => p?.complete === true);
  }
  return disks;
}
