/** Stand des zweiten Archivs fuer Oberflaeche und Kontrolle. Zugangsdaten sind nie dabei. */
import { dbInternal } from "@/lib/db";
import { S3_ERROR_TEXT, type S3ErrorCode } from "@/lib/s3/types";
import type { ExternalArchiveStatus } from "@/domain/audit/controls/types";
import type { ArchiveProvider } from "@/schemas/external-archive";
import { ARCHIVE_SOURCE_NAMES, SOURCE_LABEL } from "./source-names";
import { COPY_ERROR_TEXT, type ArchiveLockMode, type CopySource } from "./types";

const PROBLEMS_SHOWN = 20;
const EMPTY = { STORED: 0, PENDING: 0, FAILED: 0, DAMAGED: 0 };
type Counts = typeof EMPTY;

const current = (orgId: string) => dbInternal.externalArchive.findFirst({ where: { orgId, status: { not: "REPLACED" } }, orderBy: { createdAt: "desc" }, omit: { secretsEnc: true } });

async function countCopies(archiveId: string): Promise<Map<CopySource, Counts>> {
  const rows = await dbInternal.externalArchiveCopy.groupBy({ by: ["source", "status"], where: { archiveId }, _count: { _all: true } });
  const out = new Map<CopySource, Counts>();
  for (const r of rows) {
    const c = out.get(r.source as CopySource) ?? { ...EMPTY };
    c[r.status as keyof Counts] = r._count._all;
    out.set(r.source as CopySource, c);
  }
  return out;
}

const total = (m: ReadonlyMap<CopySource, Counts>, k: keyof Counts): number => [...m.values()].reduce((n, c) => n + c[k], 0);

export async function externalArchiveStatus(orgId: string): Promise<ExternalArchiveStatus | null> {
  const a = await current(orgId);
  if (!a) return null;
  const [counts, oldest] = await Promise.all([
    countCopies(a.id),
    dbInternal.externalArchiveCopy.findFirst({ where: { archiveId: a.id, status: "PENDING" }, orderBy: { id: "asc" }, select: { plannedAt: true } }),
  ]);
  return {
    paused: a.status === "PAUSED", lockMode: a.lockMode as ArchiveLockMode, stored: total(counts, "STORED"), pending: total(counts, "PENDING"), failed: total(counts, "FAILED"), damaged: total(counts, "DAMAGED"),
    since: a.createdAt, lastSuccessAt: a.lastSuccessAt, oldestPendingAt: oldest?.plannedAt ?? null,
  };
}

export interface ArchiveView {
  id: string;
  provider: ArchiveProvider;
  endpoint: string;
  region: string;
  bucket: string;
  folder: string;
  lockMode: ArchiveLockMode;
  paused: boolean;
  testedAt: Date | null;
  lastSuccessAt: Date | null;
  error: string | null;
  stored: number;
  pending: number;
  /** Fehlgeschlagen oder beschaedigt. */
  trouble: number;
  /** Abgelaufene Fristen und Archive ohne Schutz. */
  unlocked: number;
  sources: { key: CopySource; label: string; stored: number; total: number }[];
  problems: { id: number; label: string; path: string; text: string }[];
}

export async function archiveView(orgId: string): Promise<ArchiveView | null> {
  const a = await current(orgId);
  if (!a) return null;
  const [counts, rows, unlocked] = await Promise.all([
    countCopies(a.id),
    dbInternal.externalArchiveCopy.findMany({ where: { archiveId: a.id, status: { in: ["FAILED", "DAMAGED"] } }, orderBy: { id: "asc" }, take: PROBLEMS_SHOWN, select: { id: true, source: true, path: true, error: true } }),
    dbInternal.externalArchiveCopy.count({ where: { archiveId: a.id, status: "STORED", lockMode: "NONE" } }),
  ]);
  return {
    id: a.id, provider: a.provider as ArchiveProvider, endpoint: a.endpoint, region: a.region, bucket: a.bucket, folder: a.folder, lockMode: a.lockMode as ArchiveLockMode, paused: a.status === "PAUSED", testedAt: a.testedAt, lastSuccessAt: a.lastSuccessAt,
    error: a.lastError === null ? null : (S3_ERROR_TEXT[a.lastError as S3ErrorCode] ?? S3_ERROR_TEXT.ANSWER_INVALID),
    stored: total(counts, "STORED"), pending: total(counts, "PENDING"), trouble: total(counts, "FAILED") + total(counts, "DAMAGED"), unlocked,
    sources: ARCHIVE_SOURCE_NAMES.flatMap((key) => {
      const c = counts.get(key);
      return c ? [{ key, label: SOURCE_LABEL[key], stored: c.STORED, total: c.STORED + c.PENDING + c.FAILED + c.DAMAGED }] : [];
    }),
    problems: rows.map((r) => ({ id: r.id, label: SOURCE_LABEL[r.source as CopySource] ?? r.source, path: r.path, text: COPY_ERROR_TEXT[r.error ?? ""] ?? COPY_ERROR_TEXT.ANSWER_INVALID! })),
  };
}
