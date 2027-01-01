import { listUsers } from "@/domain/auth/users";
import { plural } from "../dates";
import type { ControlDef } from "../types";

/** Nur ein Hinweis: ob mehrere Personen dasselbe Konto nutzen, laesst sich nicht erkennen. */
export const sharedAccounts: ControlDef = {
  key: "SHARED_ACCOUNTS",
  group: "ZUGANG",
  title: "Jede Person hat ihr eigenes Konto",
  why: "Im Protokoll steht, welches Konto etwas geändert hat. Teilen sich mehrere ein Konto, weiß später niemand, wer es war.",
  rz: "GoBD Rz. 100",
  href: "/einstellungen/benutzer",
  action: "Ansehen",
  run: async ({ orgId, now }) => {
    const n = (await listUsers(orgId, now)).filter((u) => !u.blocked && !u.expired).length;
    if (n === 0) return null;
    return { state: "UNKNOWN", count: 0, text: `${plural(n, "Konto", "Konten")} in Benutzung. Ob mehrere sich eines teilen, kann das Programm nicht erkennen. Leg sonst für jede Person ein eigenes an.` };
  },
};
