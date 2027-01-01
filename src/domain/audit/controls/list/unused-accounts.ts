import { listUsers, type UserListItem } from "@/domain/auth/users";
import { daysBefore, plural } from "../dates";
import type { ControlDef, ControlResult } from "../types";

export const UNUSED_DAYS = 180;

export function unusedAccountResult(users: readonly UserListItem[], now: Date): ControlResult | null {
  const active = users.filter((u) => !u.blocked && !u.expired);
  if (active.length < 2) return null;
  const limit = daysBefore(now, UNUSED_DAYS).getTime();
  const unused = active.filter((u) => u.lastLoginAt === null || Date.parse(u.lastLoginAt) < limit).length;
  if (unused === 0) return { state: "OK", count: 0, text: `Alle ${active.length} Konten werden benutzt.` };
  return { state: "HINT", count: unused, text: `${plural(unused, "Konto wurde", "Konten wurden")} seit einem halben Jahr nicht benutzt. Sperr es, wenn es niemand mehr braucht.` };
}

export const unusedAccounts: ControlDef = {
  key: "UNUSED_ACCOUNTS",
  group: "ZUGANG",
  title: "Es gibt keine vergessenen Konten",
  why: "Wer nicht mehr für dich arbeitet, soll auch nicht mehr hineinkommen. Gesperrte Konten bleiben im Protokoll lesbar.",
  rz: "GoBD Rz. 100, 103",
  href: "/einstellungen/benutzer",
  action: "Prüfen",
  run: async ({ orgId, now }) => unusedAccountResult(await listUsers(orgId, now), now),
};
