import { latestRestoreTest, type RestoreTestStatus } from "@/domain/audit/restore-test";
import { dayDiff, germanDay } from "../dates";
import type { ControlDef, ControlResult } from "../types";

/** So lange gilt eine erfolgreiche Probe. */
export const RESTORE_MAX_AGE_DAYS = 180;

export function restoreResult(last: RestoreTestStatus | null, now: Date): ControlResult {
  if (last === null) return { state: "HINT", count: 1, text: "Noch ist keine Probe der Rücksicherung festgehalten." };
  if (!last.ok) return { state: "ACTION", count: 1, text: `Die Probe vom ${germanDay(last.at)} ist gescheitert.` };
  if (dayDiff(last.at, now) > RESTORE_MAX_AGE_DAYS) return { state: "HINT", count: 1, text: `Die letzte Probe ist vom ${germanDay(last.at)}. Mach etwa alle sechs Monate eine neue.` };
  return { state: "OK", count: 0, text: `Zuletzt am ${germanDay(last.at)} geprobt, mit Erfolg.` };
}

export const restoreTest: ControlDef = {
  key: "RESTORE_TEST",
  group: "DATEN",
  title: "Die Sicherung lässt sich wirklich zurückspielen",
  why: "Eine Sicherung hilft nur, wenn man sie auch zurückspielen kann. Das zeigt allein eine Probe.",
  rz: "GoBD Rz. 103 bis 106",
  href: "#ruecksicherung",
  action: "Probe eintragen",
  run: async ({ orgId, now }) => restoreResult(await latestRestoreTest(orgId), now),
};
