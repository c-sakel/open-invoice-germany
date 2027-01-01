/**
 * Systemstatus fuer Administratoren (Phase 16a, Task 8): Datenbank, Scheduler-Laeufe,
 * Belegarchiv (freier Platz, nicht archivierte Belege), letzte Kettenpruefung, letzte Sicherung.
 */
import { dbInternal } from "@/lib/db";
import { checkDb } from "@/lib/health";
import { archiveRoot } from "@/lib/archive/storage";
import { attachmentsDir, diskSpace, readBackupStatus } from "@/domain/system/storage-status";
import { JOB_ORDER } from "@/domain/scheduler/runner";

export interface SystemHealth {
  db: boolean;
  scheduler: Record<string, string | null>;
  archive: { freeBytes: number | null; pending: number };
  attachments: { freeBytes: number | null };
  chain: { lastCheckedAt: string; valid: boolean } | null;
  backup: { lastOkAt: string } | null;
}

/** Letzter erfolgreicher Lauf je Scheduler-Job (Ende bzw. Start), null = nie. */
export async function lastOkByJob(): Promise<Record<string, Date | null>> {
  const out: Record<string, Date | null> = {};
  for (const job of JOB_ORDER) {
    const last = await dbInternal.schedulerRun.findFirst({
      where: { job, status: "OK" },
      orderBy: { startedAt: "desc" },
      select: { finishedAt: true, startedAt: true },
    });
    out[job] = last ? (last.finishedAt ?? last.startedAt) : null;
  }
  return out;
}

export async function getSystemHealth(orgId: string): Promise<SystemHealth> {
  const db = await checkDb();
  const scheduler: Record<string, string | null> = {};
  for (const [job, at] of Object.entries(await lastOkByJob())) scheduler[job] = at ? at.toISOString() : null;
  const [invoicesPending, dunningsPending, chain] = await Promise.all([
    dbInternal.invoice.count({ where: { orgId, status: { not: "DRAFT" }, number: { not: null }, archivedDocuments: { none: {} } } }),
    dbInternal.dunning.count({ where: { pdfPath: null, invoice: { orgId } } }),
    dbInternal.chainVerification.findFirst({ where: { orgId }, orderBy: { checkedAt: "desc" }, select: { checkedAt: true, valid: true } }),
  ]);
  return {
    db,
    scheduler,
    archive: { freeBytes: (await diskSpace(archiveRoot()))?.freeBytes ?? null, pending: invoicesPending + dunningsPending },
    attachments: { freeBytes: (await diskSpace(attachmentsDir()))?.freeBytes ?? null },
    chain: chain ? { lastCheckedAt: chain.checkedAt.toISOString(), valid: chain.valid } : null,
    backup: await readBackupStatus(),
  };
}
