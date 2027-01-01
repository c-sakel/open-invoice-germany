/** Serialisierer fuer `/api/v1/CostCenter` (nur lesen): liefert die Ids fuer `costCenterId` an Rechnung, Beleg und Einnahme. */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import type { CostCenterRow } from "@/domain/cost-center/manage";

export function serializeCostCenter(c: CostCenterRow) {
  return { objectName: "CostCenter" as const, id: c.id, number: c.number, name: c.name, archived: c.archived };
}

export const costCenterSchema = z.object({
  objectName: z.literal("CostCenter"),
  id: z.string(),
  number: z.string().nullable().describe("Geht in DATEV nach KOST1; ohne Nummer der Name"),
  name: z.string(),
  archived: z.boolean().describe("Archivierte lassen sich nicht neu zuordnen"),
});
