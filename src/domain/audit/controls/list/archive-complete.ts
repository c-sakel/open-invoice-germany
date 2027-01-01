import { dbInternal } from "@/lib/db";
import { daysBefore, plural } from "../dates";
import type { ControlDef } from "../types";

/** Ab so vielen Tagen ist eine fehlende Archivkopie kein Rueckstand des naechtlichen Laufs mehr. */
const ACTION_DAYS = 7;

export const archiveComplete: ControlDef = {
  key: "ARCHIVE_COMPLETE",
  group: "DATEN",
  title: "Jede Rechnung liegt als unveränderte Kopie im Archiv",
  why: "Du musst Rechnungen genau so aufbewahren, wie sie an den Kunden gingen. Das Programm legt die Kopie nachts von selbst ab.",
  rz: "GoBD Rz. 113 bis 135",
  href: "#sicherung",
  action: "Ansehen",
  run: async ({ orgId, now }) => {
    const issued = { orgId, status: { not: "DRAFT" }, number: { not: null } };
    const pending = { ...issued, archivedDocuments: { none: {} } };
    // Ohne Zeitpunkt der Ausstellung (Altbestand) zaehlt das Anlagedatum.
    const olderThan = (days: number) => ({ OR: [{ finalizedAt: { lt: daysBefore(now, days) } }, { finalizedAt: null, createdAt: { lt: daysBefore(now, days) } }] });
    const dunning = (days: number) => dbInternal.dunning.count({ where: { pdfPath: null, invoice: { orgId }, sentAt: { lt: daysBefore(now, days) } } });
    const [total, late, old, dunningLate, dunningOld] = await Promise.all([
      dbInternal.invoice.count({ where: issued }),
      dbInternal.invoice.count({ where: { AND: [pending, olderThan(1)] } }),
      dbInternal.invoice.count({ where: { AND: [pending, olderThan(ACTION_DAYS)] } }),
      dunning(1),
      dunning(ACTION_DAYS),
    ]);
    if (total === 0) return { state: "OK", count: 0, text: "Noch keine Rechnung ausgestellt." };
    const count = late + dunningLate;
    if (count === 0) return { state: "OK", count: 0, text: `${plural(total, "Rechnung", "Rechnungen")} ausgestellt, keine fehlt im Archiv.` };
    return { state: old + dunningOld > 0 ? "ACTION" : "HINT", count, text: `${plural(count, "Kopie fehlt", "Kopien fehlen")} noch im Archiv. Der nächtliche Lauf holt das nach.` };
  },
};
