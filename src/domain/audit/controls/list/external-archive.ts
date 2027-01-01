import { dayDiff, germanDay, plural } from "../dates";
import type { ControlDef, ControlResult, ExternalArchiveStatus } from "../types";

/** So lange darf der Speicher unerreichbar sein oder eine Datei auf ihre Kopie warten. */
const MAX_DAYS = 3;

export function externalArchiveResult(s: ExternalArchiveStatus, now: Date): ControlResult {
  if (s.damaged > 0) return { state: "ACTION", count: s.damaged, text: `${plural(s.damaged, "Kopie im zweiten Archiv fehlt oder ist", "Kopien im zweiten Archiv fehlen oder sind")} verändert.` };
  if (s.failed > 0) return { state: "ACTION", count: s.failed, text: `${plural(s.failed, "Datei ließ", "Dateien ließen")} sich nicht ins zweite Archiv kopieren.` };
  if (s.paused) return { state: "HINT", count: 1, text: "Das zweite Archiv ist angehalten. Neue Belege werden nicht kopiert." };
  if (dayDiff(s.lastSuccessAt ?? s.since, now) > MAX_DAYS) return { state: "ACTION", count: 1, text: s.lastSuccessAt === null ? "Das zweite Archiv war noch nie erreichbar." : `Das zweite Archiv ist seit ${germanDay(s.lastSuccessAt)} nicht erreichbar.` };
  const files = (n: number): string => new Intl.NumberFormat("de-DE").format(n);
  if (s.oldestPendingAt !== null && dayDiff(s.oldestPendingAt, now) > MAX_DAYS) return { state: "HINT", count: s.pending, text: `${files(s.pending)} Dateien warten noch auf ihre Kopie im zweiten Archiv. Das geht von selbst weiter.` };
  if (s.lockMode === "NONE") return { state: "HINT", count: 1, text: "Die Kopien im zweiten Archiv sind nicht vor dem Löschen geschützt." };
  return { state: "OK", count: 0, text: `${files(s.stored)} Dateien liegen geschützt im zweiten Archiv${s.pending > 0 ? `, ${files(s.pending)} folgen` : ""}.` };
}

export const externalArchive: ControlDef = {
  key: "EXTERNAL_ARCHIVE",
  group: "DATEN",
  title: "Das zweite Archiv ist vollständig",
  why: "Jeder Beleg liegt ein zweites Mal in einem Speicher, in dem ihn bis zum Ende der Aufbewahrungsfrist niemand löschen kann. Das Programm sieht dort regelmäßig nach.",
  rz: "GoBD Rz. 103 bis 106, 110",
  href: "/einstellungen/pruefung/archiv",
  action: "Zum zweiten Archiv",
  run: async ({ orgId, now, providers }) => {
    const s = await providers.externalArchive(orgId);
    return s === null ? null : externalArchiveResult(s, now);
  },
};
