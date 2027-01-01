/** Filter des Änderungsprotokolls: Seite, Tabelle, REST (`GET /api/v1/ChangeLog`) und MCP (`list_change_log`) lesen dieselben Angaben. */
import { z } from "zod";
import { CHANGE_AREAS, CHANGE_KINDS, type ChangeArea, type ChangeKind } from "@/domain/changelog-view/labels";

const keys = <K extends string>(o: Record<K, string>) => Object.keys(o) as [K, ...K[]];

export const changeLogFilterSchema = z.object({
  /** Belegnummer oder Name (Kunde, Artikel, Lieferant, Projekt). */
  q: z.string().trim().min(2).max(100).optional(),
  area: z.enum(keys<ChangeArea>(CHANGE_AREAS)).optional(),
  kind: z.enum(keys<ChangeKind>(CHANGE_KINDS)).optional(),
  /** Genaue Art wie gespeichert, z. B. INVOICE. */
  entity: z.string().regex(/^[A-Z_]{2,40}$/).optional(),
  entityId: z.string().min(1).max(100).optional(),
  /** Wer, wie gespeichert: Kennung des Kontos, `api:<name>`, `mcp`, `system`. */
  actor: z.string().min(1).max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
});
export type ChangeLogFilter = z.output<typeof changeLogFilterSchema>;
