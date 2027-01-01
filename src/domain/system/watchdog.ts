/**
 * Waechter fuer stehende Hintergrundaufgaben, veraltete Sicherung und knappen Speicherplatz.
 * `evaluateWatchdog` ist rein; `runWatchdog` sammelt die Daten und meldet Pflicht-Alarme.
 * Haengt der ganze Prozess, meldet der Waechter nichts (das uebernimmt die Liveness-Pruefung).
 */
import { JOB_ORDER } from "@/domain/scheduler/runner";
import { lastOkByJob } from "@/domain/system/health";
import { WATCHDOG_BACKUP_MAX_AGE_MS, loadDisks, readBackupStatus } from "@/domain/system/storage-status";
import { isDiskLow, type DiskState } from "@/domain/system/disk";
import { isSchedulerEnabled } from "@/domain/scheduler/enabled";
import { onWatchdogFinding } from "@/domain/notifications/hooks";

export const WATCHDOG_JOB_MAX_AGE_MS = 2 * 60 * 60 * 1000;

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
