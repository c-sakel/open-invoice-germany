/** Steuer anderer EU-Länder je Rechnung (Belegwährung), damit Schätzungen der deutschen Umsatzsteuer sie weglassen können. Nur lesend. */
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { parseBreakdown } from "@/domain/export/datev/load";
import { isOssBuyer } from "@/domain/reporting/oss-calc";
import { ossVerdict } from "./classify";
import { loadOssConfig } from "./config";
import { loadOssSources, parseOssBuyer } from "./source";

/** Nur Rechnungen mit OSS-Umsatz stehen im Ergebnis; ohne eingestellten One-Stop-Shop ist es leer. */
export async function loadOssTaxCents(orgId: string, ids: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const config = await loadOssConfig(orgId);
  if (config.since === null) return out;
  for (const chunk of chunkIds(ids)) {
    const rows = (await dbInternal.invoice.findMany({ where: { orgId, id: { in: chunk } }, select: { id: true, buyerSnapshotJson: true, taxBreakdownJson: true } })).filter((r) => isOssBuyer(parseOssBuyer(r.buyerSnapshotJson)));
    if (rows.length === 0) continue;
    const sources = await loadOssSources(dbInternal, orgId, rows.map((r) => r.id));
    for (const r of rows) {
      const src = sources.get(r.id)?.source;
      if (!src) continue;
      const tax = parseBreakdown(r.taxBreakdownJson).items.reduce((s, b) => s + (ossVerdict(src, b.taxCategory, b.taxRate, config) === "OSS" ? b.taxCents : 0), 0);
      if (tax !== 0) out.set(r.id, tax);
    }
  }
  return out;
}
