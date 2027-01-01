import { readBackupStatus } from "@/domain/system/health";
import { WATCHDOG_BACKUP_MAX_AGE_MS } from "@/domain/system/watchdog";
import { germanDay } from "../dates";
import type { ControlDef, ControlResult } from "../types";

/** Stand der Datensicherung; auch die Checkliste zum Jahreswechsel nutzt ihn. */
export async function backupState(now: Date): Promise<{ watched: boolean; fresh: boolean; last: Date | null }> {
  if (!process.env.BACKUP_STATUS_FILE) return { watched: false, fresh: false, last: null };
  const status = await readBackupStatus();
  const last = status ? new Date(status.lastOkAt) : null;
  return { watched: true, fresh: last !== null && now.getTime() - last.getTime() <= WATCHDOG_BACKUP_MAX_AGE_MS, last };
}

export async function backupResult(now: Date): Promise<ControlResult> {
  const s = await backupState(now);
  if (!s.watched) return { state: "UNKNOWN", count: 0, text: "Das Programm bekommt keine Nachricht von der Sicherung. Prüfe selbst, ob sie läuft." };
  if (s.fresh && s.last) return { state: "OK", count: 0, text: `Zuletzt gesichert am ${germanDay(s.last)}.` };
  return { state: "ACTION", count: 1, text: s.last ? `Die letzte Sicherung ist vom ${germanDay(s.last)}.` : "Es gibt noch keine erfolgreiche Sicherung." };
}

export const backup: ControlDef = {
  key: "BACKUP",
  group: "DATEN",
  title: "Deine Daten werden täglich gesichert",
  why: "Geht der Rechner kaputt, müssen deine Bücher trotzdem noch da sein. Ohne Sicherung gelten sie im Ernstfall als nicht aufbewahrt.",
  rz: "GoBD Rz. 103 bis 106",
  href: "#sicherung",
  action: "Ansehen",
  ownAlarm: true,
  run: ({ now }) => backupResult(now),
};
