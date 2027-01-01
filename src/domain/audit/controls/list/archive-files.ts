import { dayDiff, germanDay, plural } from "../dates";
import type { ArchiveCheckStatus, ControlDef, ControlResult } from "../types";

const MAX_AGE_DAYS = 45;

export function archiveFilesResult(s: ArchiveCheckStatus, now: Date): ControlResult {
  const files = new Intl.NumberFormat("de-DE").format(s.files);
  if (s.checkedAt === null) return { state: "HINT", count: 1, text: "Die Dateien im Archiv wurden noch nie nachgeprüft. Das Programm macht das nach und nach von selbst." };
  if (s.problems > 0) return { state: "ACTION", count: s.problems, text: `${plural(s.problems, "Datei fehlt oder ist", "Dateien fehlen oder sind")} verändert.` };
  if (dayDiff(s.checkedAt, now) > MAX_AGE_DAYS) return { state: "HINT", count: 1, text: `Zuletzt am ${germanDay(s.checkedAt)} nachgeprüft, das ist länger her als üblich.` };
  return { state: "OK", count: 0, text: s.complete ? `${files} Dateien am ${germanDay(s.checkedAt)} nachgeprüft, alle unverändert.` : `Bis ${germanDay(s.checkedAt)} sind ${files} Dateien nachgeprüft, der Rest folgt von selbst.` };
}

export const archiveFiles: ControlDef = {
  key: "ARCHIVE_FILES",
  group: "DATEN",
  title: "Die Dateien im Archiv sind unverändert",
  why: "Das Programm vergleicht jede abgelegte Datei mit ihrem Fingerabdruck. So fällt auf, wenn eine Datei fehlt oder verändert wurde.",
  rz: "GoBD Rz. 107 bis 112, 119",
  href: "#sicherung",
  action: "Ansehen",
  ownAlarm: true,
  run: async ({ orgId, now, providers }) => {
    const s = await providers.archiveCheck(orgId);
    return s === null ? null : archiveFilesResult(s, now);
  },
};
