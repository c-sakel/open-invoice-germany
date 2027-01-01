import { dbInternal } from "@/lib/db";
import { dayDiff, germanDay } from "../dates";
import type { ControlDef } from "../types";

/** Die Pruefung laeuft woechentlich von selbst; nach zwei Wochen stimmt etwas nicht. */
export const CHAIN_MAX_AGE_DAYS = 14;

export const chain: ControlDef = {
  key: "CHAIN",
  group: "DATEN",
  title: "Das Änderungsprotokoll ist unversehrt",
  why: "Jede Änderung wird protokolliert und mit der vorigen verkettet. Verändert jemand nachträglich einen Eintrag, fällt das bei der Prüfung auf.",
  rz: "GoBD Rz. 58 bis 60, 107 bis 112",
  href: "#protokoll-pruefen",
  action: "Prüfen",
  ownAlarm: true,
  run: async ({ orgId, now }) => {
    const last = await dbInternal.chainVerification.findFirst({ where: { orgId }, orderBy: { checkedAt: "desc" }, select: { checkedAt: true, valid: true, entries: true } });
    if (!last) return { state: "HINT", count: 1, text: "Noch nie geprüft. Das Programm prüft einmal in der Woche von selbst." };
    const entries = new Intl.NumberFormat("de-DE").format(last.entries);
    if (!last.valid) return { state: "ACTION", count: 1, text: `Die Prüfung vom ${germanDay(last.checkedAt)} hat eine Abweichung gefunden.` };
    if (dayDiff(last.checkedAt, now) > CHAIN_MAX_AGE_DAYS) return { state: "ACTION", count: 1, text: `Zuletzt am ${germanDay(last.checkedAt)} geprüft, das ist zu lange her.` };
    return { state: "OK", count: 0, text: `Zuletzt am ${germanDay(last.checkedAt)} geprüft, ${entries} Einträge unverändert.` };
  },
};
