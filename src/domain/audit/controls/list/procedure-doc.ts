import { dbInternal } from "@/lib/db";
import { germanDay, plural } from "../dates";
import type { ControlDef, ControlResult, ProcedureDocStatus } from "../types";

export function procedureDocResult(s: ProcedureDocStatus): ControlResult {
  if (s.state === "none") return { state: "ACTION", count: 1, text: "Es gibt noch keine Verfahrensdokumentation. Das Programm füllt das meiste schon für dich aus." };
  if (s.state === "draft") return { state: "HINT", count: Math.max(1, s.openAnswers), text: s.openAnswers > 0 ? `Angefangen, ${plural(s.openAnswers, "Frage ist", "Fragen sind")} noch offen.` : "Fertig ausgefüllt, aber noch nicht freigegeben." };
  const version = `Fassung ${s.version ?? 1}${s.approvedAt ? ` vom ${germanDay(s.approvedAt)}` : ""}`;
  if (s.state === "outdated") return { state: "HINT", count: Math.max(1, s.changes.length), text: `${version} passt nicht mehr ganz: ${plural(Math.max(1, s.changes.length), "Sache hat", "Dinge haben")} sich geändert.`, details: s.changes.map((text) => ({ text })) };
  return { state: "OK", count: 0, text: `${version} ist aktuell.` };
}

export const procedureDoc: ControlDef = {
  key: "PROCEDURE_DOC",
  group: "DOKU",
  title: "Die Verfahrensdokumentation ist da und aktuell",
  why: "Darin steht, wie bei dir Belege ankommen, gebucht und aufbewahrt werden. Der Prüfer fragt fast immer zuerst danach.",
  rz: "GoBD Rz. 151 bis 155",
  href: "/einstellungen/pruefung/verfahrensdokumentation",
  action: "Ausfüllen",
  run: async ({ orgId, providers }) => {
    const s = await providers.procedureDoc(orgId);
    if (s === null) return null;
    const result = procedureDocResult(s);
    if (s.state !== "none") return result;
    // Wer noch keine Rechnung geschrieben und nichts gebucht hat, richtet erst ein: Hinweis statt Alarm.
    const [invoice, entry] = await Promise.all([
      dbInternal.invoice.findFirst({ where: { orgId, number: { not: null } }, select: { id: true } }),
      dbInternal.journalEntry.findFirst({ where: { orgId }, select: { id: true } }),
    ]);
    return invoice || entry ? result : { ...result, state: "HINT" };
  },
};
