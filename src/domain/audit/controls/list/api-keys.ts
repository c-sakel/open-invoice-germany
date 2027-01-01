import { dbInternal } from "@/lib/db";
import { plural } from "../dates";
import type { ControlDef } from "../types";

const WRITES = new Set(["write", "admin"]);

export const apiKeys: ControlDef = {
  key: "API_KEYS",
  group: "ZUGANG",
  title: "Zugänge für andere Programme laufen ab",
  why: "Ein Schlüssel, mit dem ein anderes Programm Daten ändern darf, sollte nicht ewig gelten. Gerät er in falsche Hände, ist er sonst immer noch offen.",
  rz: "GoBD Rz. 100, 103",
  href: "/einstellungen/api",
  action: "Prüfen",
  run: async ({ orgId, now }) => {
    const keys = await dbInternal.apiKey.findMany({ where: { orgId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { name: true, scopesJson: true, expiresAt: true } });
    if (keys.length === 0) return null;
    const open = keys.filter((k) => k.expiresAt === null && k.scopesJson.split(",").some((s) => WRITES.has(s)));
    if (open.length === 0) return { state: "OK", count: 0, text: `${plural(keys.length, "Schlüssel", "Schlüssel")} in Benutzung, keiner davon schreibt unbegrenzt.` };
    return { state: "HINT", count: open.length, text: `${plural(open.length, "Schlüssel darf", "Schlüssel dürfen")} ohne Enddatum Daten ändern.` };
  },
};
