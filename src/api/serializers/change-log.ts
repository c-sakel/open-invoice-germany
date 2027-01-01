/** Eintrag des Änderungsprotokolls für `GET /api/v1/ChangeLog` und das MCP-Werkzeug `list_change_log`: lesbar und im Original. */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import type { ChangeLogView } from "@/domain/changelog-view/list";

export function serializeChangeLog(r: ChangeLogView) {
  return {
    objectName: "ChangeLog" as const,
    id: r.id,
    at: r.at.toISOString(),
    actor: r.actor,
    actorName: r.who,
    entity: r.entity,
    entityId: r.entityId,
    action: r.action,
    area: r.area,
    what: r.what,
    target: r.target,
    did: r.did,
    changes: r.changes.map(({ field, label, from, to, hidden }) => ({ field, label, from: hidden ? null : from, to: hidden ? null : to, hidden })),
    facts: r.facts,
    diff: r.diff,
    prevHash: r.prevHash,
    hash: r.hash,
  };
}

export const changeLogSchema = z.object({
  objectName: z.literal("ChangeLog"),
  id: z.number().int().describe("Laufende Nummer, zugleich die Reihenfolge der Kette"),
  at: z.string(),
  actor: z.string().describe("Wer, wie gespeichert: Kennung des Kontos, `api:<name>`, `mcp`, `system`"),
  actorName: z.string(),
  entity: z.string(),
  entityId: z.string(),
  action: z.string(),
  area: z.string(),
  what: z.string(),
  target: z.string().nullable().describe("Nummer oder Name"),
  did: z.string(),
  changes: z.array(z.object({ field: z.string(), label: z.string(), from: z.string().nullable(), to: z.string().nullable(), hidden: z.boolean().describe("true: der Inhalt wird bewusst nicht gespeichert") })),
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
  diff: z.unknown().describe("Gespeicherter Inhalt"),
  prevHash: z.string(),
  hash: z.string(),
});
