/**
 * Waechter fuer stehende Hintergrundaufgaben, veraltete Sicherung und knappen Speicherplatz.
 * `evaluateWatchdog` ist rein; `runWatchdog` sammelt die Daten und meldet Pflicht-Alarme.
 * Haengt der ganze Prozess, meldet der Waechter nichts (das uebernimmt die Liveness-Pruefung).
 */
import { JOB_ORDER } from "@/domain/scheduler/runner";
import { archiveRoot } from "@/lib/archive/storage";
import { attachmentsDir, directoryUsage, diskSpace, lastOkByJob, readBackupStatus } from "@/domain/system/health";
import { isDiskLow, type DiskState, type DiskVolume } from "@/domain/system/disk";
import { isSchedulerEnabled } from "@/domain/scheduler/enabled";
import { onWatchdogFinding } from "@/domain/notifications/hooks";

export const WATCHDOG_JOB_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const WATCHDOG_BACKUP_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export type WatchdogFinding =
  | { kind: "SCHEDULER_STALE"; job: string; lastOkAt: Date | null }
  | { kind: "BACKUP_STALE"; lastOkAt: Date | null }
  | { kind: "DISK_LOW"; disk: DiskState };

export interface WatchdogInput {
  now: Date;
  /** Prozessstart: nie gelaufene Jobs/Sicherungen zaehlen erst ab dort. */
  startedAt: Date;
  lastOkByJob: Record<string, Date | null>;
  backup: { configured: boolean; lastOkAt: Date | null };
  /** Datentraeger der Anwendung; ein nicht ermittelbarer fehlt in der Liste. */
  disks: DiskState[];
}

export function evaluateWatchdog(input: WatchdogInput): WatchdogFinding[] {
  const findings: WatchdogFinding[] = [];
  const nowMs = input.now.getTime();
  for (const [job, lastOkAt] of Object.entries(input.lastOkByJob)) {
    const reference = lastOkAt ?? input.startedAt;
    if (nowMs - reference.getTime() > WATCHDOG_JOB_MAX_AGE_MS) findings.push({ kind: "SCHEDULER_STALE", job, lastOkAt });
  }
  if (input.backup.configured) {
    const reference = input.backup.lastOkAt ?? input.startedAt;
    if (nowMs - reference.getTime() > WATCHDOG_BACKUP_MAX_AGE_MS) findings.push({ kind: "BACKUP_STALE", lastOkAt: input.backup.lastOkAt });
  }
  for (const disk of input.disks) if (isDiskLow(disk)) findings.push({ kind: "DISK_LOW", disk });
  return findings;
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

const PROCESS_STARTED_AT = new Date();

export interface RunWatchdogOptions {
  startedAt?: Date;
  /**
   * Ist der In-App-Scheduler aktiv (Standard: SCHEDULER_ENABLED)? Ohne ihn werden nur Jobs ohne
   * bisherigen OK-Lauf ausgenommen (sie laufen von aussen und wuerden sonst dauerhaft als "nie gelaufen" gemeldet).
   */
  schedulerEnabled?: boolean;
  /** Nur Jobs dieser Liste pruefen (Standard: alle). */
  jobs?: readonly string[];
  /** Datentraeger statt der gemessenen (Tests). */
  disks?: DiskState[];
}

export async function runWatchdog(now: Date, opts: RunWatchdogOptions = {}): Promise<WatchdogFinding[]> {
  const all = await lastOkByJob();
  const wanted = new Set<string>(opts.jobs ?? JOB_ORDER);
  const schedulerEnabled = opts.schedulerEnabled ?? isSchedulerEnabled();
  // Cron-Betrieb: Jobs ohne bisherigen OK-Lauf laufen von aussen und gelten nicht als "nie gelaufen";
  // Jobs mit frueherem OK-Lauf werden weiter gegen die Schwelle geprueft.
  const okByJob = Object.fromEntries(
    Object.entries(all).filter(([job, lastOkAt]) => wanted.has(job) && (schedulerEnabled || lastOkAt !== null)),
  );
  const backupStatus = await readBackupStatus();
  const findings = evaluateWatchdog({
    now,
    startedAt: opts.startedAt ?? PROCESS_STARTED_AT,
    lastOkByJob: okByJob,
    backup: { configured: Boolean(process.env.BACKUP_STATUS_FILE), lastOkAt: backupStatus ? new Date(backupStatus.lastOkAt) : null },
    disks: opts.disks ?? (await loadDisks("low")),
  });
  for (const f of findings) await onWatchdogFinding(f, now);
  return findings;
}
