/** Lauf des zweiten Archivs: suchen, uebertragen, nachsehen, Sperren verlaengern. Hintergrundaufgabe `external-archive` und „Jetzt kopieren“. */
import type { ExternalArchive } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { S3Error } from "@/lib/s3/types";
import { InvalidOperationError } from "@/domain/errors";
import { withJobLock } from "@/domain/scheduler/lock";
import { recordArchiveEvent } from "./events";
import { checkCopies, extendLocks } from "./check";
import { copyPending } from "./copy";
import { planFiles, planLogs } from "./plan";
import { clientFor, findArchive, type ArchiveDeps } from "./store";

export const EXTERNAL_ARCHIVE_JOB = "external-archive";
export const PLAN_EVERY_MS = 55 * 60 * 1000;
/** Je Firma und Hintergrundlauf; andere Aufgaben warten so lange. */
export const RUN_MS = 3 * 60 * 1000;
const MANUAL_MS = 25_000;

export interface ArchiveRunResult {
  planned: number;
  stored: number;
  failed: number;
  checked: number;
  damaged: number;
  extended: number;
  /** Noch offen. */
  open: number;
  error: string | null;
}

export async function runArchive(a: ExternalArchive, now: Date, opts: { maxMs?: number; force?: boolean; deps?: ArchiveDeps } = {}): Promise<ArchiveRunResult> {
  const deadline = Date.now() + (opts.maxMs ?? RUN_MS);
  const r: ArchiveRunResult = { planned: 0, stored: 0, failed: 0, checked: 0, damaged: 0, extended: 0, open: 0, error: null };
  try {
    if (opts.force || a.plannedAt === null || now.getTime() - a.plannedAt.getTime() >= PLAN_EVERY_MS) r.planned += await planFiles(a, now);
    r.planned += await planLogs(a, now);
    const s3 = clientFor(a, opts.deps);
    Object.assign(r, await copyPending(a, s3, now, deadline));
    if (Date.now() < deadline) Object.assign(r, await checkCopies(a, s3, now, deadline));
    if (Date.now() < deadline) r.extended = await extendLocks(a, s3, now, deadline);
  } catch (e) {
    if (!(e instanceof S3Error)) throw e;
    r.error = e.code;
  }
  r.open = await dbInternal.externalArchiveCopy.count({ where: { archiveId: a.id, status: "PENDING" } });
  await dbInternal.externalArchive.update({ where: { id: a.id }, data: { lastRunAt: now, lastError: r.error, ...(r.error === null ? { lastSuccessAt: now } : {}) } });
  if (r.damaged > 0) await recordArchiveEvent(a.orgId, a.id, "DAMAGED", "scheduler", now, { files: r.damaged });
  return r;
}

export async function runExternalArchiveJob(now: Date, deps: ArchiveDeps = {}): Promise<Record<string, unknown>> {
  const out = { archives: 0, planned: 0, stored: 0, failed: 0, checked: 0, damaged: 0, errors: 0 };
  for (const a of await dbInternal.externalArchive.findMany({ where: { status: "ACTIVE" }, orderBy: { id: "asc" } })) {
    out.archives++;
    try {
      const r = await runArchive(a, now, { deps });
      out.planned += r.planned;
      out.stored += r.stored;
      out.failed += r.failed;
      out.checked += r.checked;
      out.damaged += r.damaged;
      if (r.error !== null) out.errors++;
    } catch (e) {
      out.errors++;
      console.error("external-archive: Lauf fehlgeschlagen", a.id, e instanceof Error ? e.message : "unbekannt");
    }
  }
  return out;
}

/** „Jetzt kopieren“: unter derselben Sperre wie der Zeitplaner und nur kurz, den Rest macht der Hintergrund. */
export async function runArchiveNow(orgId: string, now: Date = new Date(), deps: ArchiveDeps = {}): Promise<{ locked: true } | { locked: false; result: ArchiveRunResult }> {
  const a = await findArchive(orgId);
  if (a.status !== "ACTIVE") throw new InvalidOperationError("Das zweite Archiv ist angehalten.");
  const r = await withJobLock(EXTERNAL_ARCHIVE_JOB, "MANUAL", now, async () => ({ ...(await runArchive(a, now, { maxMs: MANUAL_MS, force: true, deps })) }));
  return r.locked ? { locked: true } : { locked: false, result: r.value };
}
