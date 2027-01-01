/**
 * Erklaerung einer Luecke im Nummernkreis (GoBD Rz. 36-44, 100): nur fuer eine Luecke, die es gerade gibt. Die Zeile bleibt
 * unveraenderlich und steht im Aenderungsprotokoll.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { InvalidOperationError } from "@/domain/errors";
import { gapExplanationSchema } from "@/schemas/audit-controls";
import { loadNumberSeries } from "./number-read";

export const NUMBER_GAP_ENTITY = "NUMBER_GAP";

export async function explainNumberGap(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<{ id: string }> {
  const input = gapExplanationSchema.parse(raw);
  const series = (await loadNumberSeries(orgId)).find((s) => s.docType === input.docType);
  const gap = series?.gaps.find((g) => g.seriesKey === input.seriesKey && g.from === input.from && g.to === input.to);
  if (!gap) throw new InvalidOperationError("Diese Lücke gibt es so nicht mehr. Lade die Seite neu.");
  const data = { docType: input.docType, seriesKey: gap.seriesKey, fromSeq: gap.from, toSeq: gap.to, fromNumber: gap.fromNumber, toNumber: gap.toNumber, reason: input.reason };
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      // Zweimal gedrueckt: die erste Erklaerung gilt.
      const known = await tx.numberGapExplanation.findFirst({ where: { orgId, docType: data.docType, seriesKey: data.seriesKey, fromSeq: data.fromSeq, toSeq: data.toSeq }, select: { id: true } });
      if (known) return known;
      const row = await tx.numberGapExplanation.create({ data: { orgId, ...data, actor, createdAt: now }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: NUMBER_GAP_ENTITY, entityId: row.id, action: "EXPLAIN", actor, at: now, diff: data });
      return row;
    }),
  );
}

export interface GapExplanationView {
  id: string;
  docType: string;
  fromNumber: string;
  toNumber: string;
  reason: string;
  actor: string;
  createdAt: Date;
}

export function listGapExplanations(orgId: string): Promise<GapExplanationView[]> {
  return dbInternal.numberGapExplanation.findMany({
    where: { orgId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: { id: true, docType: true, fromNumber: true, toNumber: true, reason: true, actor: true, createdAt: true },
  });
}
