/** Hash-Pruefung der abgelegten Dateien von Einnahmen; laeuft in der woechentlichen Kettenpruefung mit. */
import { dbInternal } from "@/lib/db";
import { hashArchiveFile } from "@/lib/archive/storage";
import { onIncomeArchiveTampered } from "@/domain/notifications/hooks";

const BLOCK = 200;

export async function verifyIncomeFiles(orgId: string): Promise<{ checked: number; tampered: number }> {
  let checked = 0;
  let tampered = 0;
  let cursor = "";
  for (;;) {
    const rows = await dbInternal.externalIncome.findMany({ where: { orgId, originalPath: { not: null }, id: { gt: cursor } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, originalPath: true, originalSha256: true } });
    for (const row of rows) {
      checked++;
      let ok = false;
      try {
        ok = row.originalPath !== null && (await hashArchiveFile(row.originalPath)) === row.originalSha256;
      } catch (e) {
        console.error("Einnahme: Datei nicht lesbar", e instanceof Error ? e.message : "unbekannt");
      }
      if (ok) continue;
      tampered++;
      await onIncomeArchiveTampered(orgId, { incomeId: row.id });
    }
    if (rows.length < BLOCK) break;
    cursor = rows[rows.length - 1]!.id;
  }
  return { checked, tampered };
}
