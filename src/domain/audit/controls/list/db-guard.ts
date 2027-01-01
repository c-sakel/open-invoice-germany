import { plural } from "../dates";
import type { ControlDef, ControlResult, DbGuardStatus } from "../types";

export function dbGuardResult(s: DbGuardStatus): ControlResult {
  if (s.ok) return { state: "OK", count: 0, text: `Alle ${s.expected} Sperren sind aktiv.` };
  const missing = Math.max(s.missing.length, s.expected - s.active, 1);
  return { state: "ACTION", count: missing, text: `${plural(missing, "Sperre ist", "Sperren sind")} nicht aktiv. Starte das Programm neu. Bleibt es dabei, wende dich an die Person, die es betreibt.` };
}

export const dbGuard: ControlDef = {
  key: "DB_GUARD",
  group: "DATEN",
  title: "Feste Daten sind auch in der Datenbank gesperrt",
  why: "Die Datenbank selbst lehnt es ab, Buchungen und fertige Rechnungen zu ändern oder zu löschen. So hilft auch kein Weg am Programm vorbei.",
  rz: "GoBD Rz. 107 bis 112",
  href: "#sicherung",
  action: "Ansehen",
  run: async ({ providers }) => {
    const s = await providers.dbGuard();
    return s === null ? null : dbGuardResult(s);
  },
};
