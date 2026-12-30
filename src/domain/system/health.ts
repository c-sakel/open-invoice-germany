/**
 * Systemstatus fuer Administratoren (Phase 16a, Task 8): Datenbank, Scheduler-Laeufe,
 * Belegarchiv (freier Platz, nicht archivierte Belege), letzte Kettenpruefung, letzte Sicherung.
 */
import { promises as fs } from "node:fs";
import { dbInternal } from "@/lib/db";
import { checkDb } from "@/lib/health";
import path from "node:path";
import { archiveRoot } from "@/lib/archive/storage";
import { JOB_ORDER } from "@/domain/scheduler/runner";

export interface SystemHealth {
  db: boolean;
  scheduler: Record<string, string | null>;
  archive: { freeBytes: number | null; pending: number };
  attachments: { freeBytes: number | null };
  chain: { lastCheckedAt: string; valid: boolean } | null;
  backup: { lastOkAt: string } | null;
}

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

/** Letzter erfolgreicher Lauf je Scheduler-Job (Ende bzw. Start), null = nie. */
export async function lastOkByJob(): Promise<Record<string, Date | null>> {
  const out: Record<string, Date | null> = {};
  for (const job of JOB_ORDER) {
    const last = await dbInternal.schedulerRun.findFirst({
      where: { job, status: "OK" },
      orderBy: { startedAt: "desc" },
      select: { finishedAt: true, startedAt: true },
    });
    out[job] = last ? (last.finishedAt ?? last.startedAt) : null;
  }
  return out;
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

export async function getSystemHealth(orgId: string): Promise<SystemHealth> {
  const db = await checkDb();
  const scheduler: Record<string, string | null> = {};
  for (const [job, at] of Object.entries(await lastOkByJob())) scheduler[job] = at ? at.toISOString() : null;
  const [invoicesPending, dunningsPending, chain] = await Promise.all([
    dbInternal.invoice.count({ where: { orgId, status: { not: "DRAFT" }, number: { not: null }, archivedDocuments: { none: {} } } }),
    dbInternal.dunning.count({ where: { pdfPath: null, invoice: { orgId } } }),
    dbInternal.chainVerification.findFirst({ where: { orgId }, orderBy: { checkedAt: "desc" }, select: { checkedAt: true, valid: true } }),
  ]);
  return {
    db,
    scheduler,
    archive: { freeBytes: (await diskSpace(archiveRoot()))?.freeBytes ?? null, pending: invoicesPending + dunningsPending },
    attachments: { freeBytes: (await diskSpace(attachmentsDir()))?.freeBytes ?? null },
    chain: chain ? { lastCheckedAt: chain.checkedAt.toISOString(), valid: chain.valid } : null,
    backup: await readBackupStatus(),
  };
}
