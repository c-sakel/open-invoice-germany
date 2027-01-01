import { listUsers, type UserListItem } from "@/domain/auth/users";
import { plural } from "../dates";
import type { ControlDef, ControlResult } from "../types";

export function ownerTwoFactorResult(users: readonly UserListItem[]): ControlResult | null {
  const owners = users.filter((u) => u.role === "INHABER" && !u.blocked && !u.expired);
  if (owners.length === 0) return null;
  const open = owners.filter((u) => !u.totpEnabled).length;
  if (open === 0) return { state: "OK", count: 0, text: `${plural(owners.length, "Inhaberkonto", "Inhaberkonten")} mit zweitem Schritt geschützt.` };
  return { state: "HINT", count: open, text: `${plural(open, "Inhaberkonto ist", "Inhaberkonten sind")} nur mit dem Passwort geschützt.` };
}

export const owner2fa: ControlDef = {
  key: "OWNER_2FA",
  group: "ZUGANG",
  title: "Das Konto des Inhabers ist doppelt geschützt",
  why: "Mit dem Konto des Inhabers lässt sich alles tun. Ein Code vom Handy schützt es auch dann, wenn jemand das Passwort kennt.",
  rz: "GoBD Rz. 100, 103",
  href: "/einstellungen/konto",
  action: "Einrichten",
  run: async ({ orgId, now }) => ownerTwoFactorResult(await listUsers(orgId, now)),
};
