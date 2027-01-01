/** Meldung als abgegeben markieren und die letzte Markierung wieder aufheben. Das Programm sendet nichts an das BZSt. */
import { dbInternal } from "@/lib/db";
import { recordChanges, recordedTx } from "@/domain/audit/record";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { logActivity } from "@/domain/activity/log";
import { canonicalJson } from "@/domain/accounting/report/canonical";
import { ossCanonicalValues } from "./report-calc";
import { getOssReport } from "./report";
import { quarterIndex, type OssQuarter } from "./quarters";

/** Gibt es schon eine abgegebene Meldung? Dann steht der Beginn im One-Stop-Shop fest. */
export async function hasOssReturns(orgId: string): Promise<boolean> {
  return (await dbInternal.ossReturn.findFirst({ where: { orgId }, select: { id: true } })) !== null;
}

/** `valuesSha256` stammt aus der angezeigten Meldung: Haben sich die Zahlen seitdem geändert, wird nichts markiert. */
export async function markOssReturn(orgId: string, q: OssQuarter, valuesSha256: string, actor: string, now: Date = new Date()): Promise<void> {
  const report = await getOssReport(orgId, q, now);
  if (report === null) throw new NotFoundError("Für dieses Quartal gibt es keine OSS-Meldung.");
  if (report.submission !== null) throw new InvalidOperationError("Diese Meldung ist schon als abgegeben markiert.");
  if (!report.ended) throw new InvalidOperationError("Das Quartal läuft noch. Abgeben geht erst danach.");
  if (report.undecided.length > 0) throw new InvalidOperationError("Bitte bestätige zuerst die Steuer der offenen Rechnungen.");
  if (report.valuesSha256 !== valuesSha256) throw new InvalidOperationError("Die Zahlen haben sich gerade geändert. Lade die Seite neu und prüfe sie.");
  await recordedTx(orgId, async (tx) => {
    const where = { orgId_year_quarter: { orgId, year: q.year, quarter: q.quarter } };
    if (await tx.ossReturn.findUnique({ where, select: { id: true } })) throw new InvalidOperationError("Diese Meldung ist schon als abgegeben markiert.");
    await recordChanges(tx, { orgId, actor, at: now }, { table: "OSS_RETURN", where: { orgId, year: q.year, quarter: q.quarter } }, () =>
      tx.ossReturn.create({
        data: { orgId, year: q.year, quarter: q.quarter, valuesJson: canonicalJson(ossCanonicalValues(report)), valuesSha256, submittedBy: actor, submittedAt: now },
        select: { id: true },
      }),
    );
    await logActivity(tx, { orgId, entityType: "ACCOUNTING", entityId: orgId, type: "OSS_RETURN_MARKED", actor, at: now, data: { year: q.year, quarter: q.quarter, valuesSha256 } });
  });
}

/** Nur die jüngste Markierung lässt sich aufheben: Spätere Meldungen bauen auf den früheren auf. */
export async function reopenOssReturn(orgId: string, q: OssQuarter, actor: string, now: Date = new Date()): Promise<void> {
  await recordedTx(orgId, async (tx) => {
    const rows = await tx.ossReturn.findMany({ where: { orgId }, select: { id: true, year: true, quarter: true, valuesSha256: true } });
    const own = rows.find((r) => r.year === q.year && r.quarter === q.quarter);
    if (!own) throw new NotFoundError("Diese Meldung ist nicht als abgegeben markiert.");
    if (rows.some((r) => quarterIndex(r) > quarterIndex(q))) throw new InvalidOperationError("Es gibt schon eine spätere abgegebene Meldung. Hebe zuerst deren Markierung auf.");
    await recordChanges(tx, { orgId, actor, at: now }, { table: "OSS_RETURN", where: { orgId, year: q.year, quarter: q.quarter } }, () => tx.ossReturn.delete({ where: { id: own.id }, select: { id: true } }));
    await logActivity(tx, { orgId, entityType: "ACCOUNTING", entityId: orgId, type: "OSS_RETURN_REOPENED", actor, at: now, data: { year: q.year, quarter: q.quarter, valuesSha256: own.valuesSha256 } });
  });
}
