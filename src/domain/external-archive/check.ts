/**
 * Nachsehen im zweiten Archiv: jede Kopie etwa einmal im Monat (vorhanden, Groesse, Sperre), etwa zweimal im Jahr ganz zuruecklesen und
 * gegen die Pruefsumme vergleichen. Ausserdem Sperren verlaengern, wenn eine Frist weiterlaeuft.
 */
import type { ExternalArchive, ExternalArchiveCopy } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";
import { sha256Hex } from "@/lib/archive/storage";
import type { S3Client } from "@/lib/s3/client";
import { S3Error, type LockMode } from "@/lib/s3/types";
import { inParallel, lockOfCopy } from "./copy";
import { heldLockEnd, lockEnd } from "./period";
import { heldYears } from "./plan";

const DAY = 86_400_000;
export const CHECK_AFTER_MS = 30 * DAY;
export const READ_AFTER_MS = 180 * DAY;
export const CHECKS_PER_RUN = 400;
const EXTENDS_PER_RUN = 500;

/** Speicher runden auf Sekunden. */
const SLACK_MS = 2_000;

async function problemOf(s3: S3Client, c: ExternalArchiveCopy, full: boolean, now: Date): Promise<string | null> {
  try {
    const lock = lockOfCopy(c);
    const info = await s3.head(c.objectKey, c.versionId);
    if (c.sizeBytes !== null && info.size !== c.sizeBytes) return "CHANGED";
    if (full && sha256Hex(await s3.get(c.objectKey, c.versionId, (c.sizeBytes ?? info.size) + 1024)) !== c.sha256) return "CHANGED";
    // Eine abgelaufene Sperre ist in Ordnung.
    if (lock !== null && lock.until > now && (info.lock === null || info.lock.until.getTime() < lock.until.getTime() - SLACK_MS || (lock.mode === "COMPLIANCE" && info.lock.mode !== "COMPLIANCE"))) return "LOCK_GONE";
    return null;
  } catch (e) {
    if (!(e instanceof S3Error)) throw e;
    if (e.code === "NOT_FOUND" || e.code === "RIGHTS_MISSING" || e.code === "TOO_LARGE") return e.code === "TOO_LARGE" ? "CHANGED" : e.code;
    throw e.connection ? e : new S3Error("BUSY");
  }
}

/** Faellige Kopien nachsehen. Lehnt der Speicher jede Anfrage ab, liegt es am Zugang und nicht an den Dateien. */
export async function checkCopies(a: ExternalArchive, s3: S3Client, now: Date, deadline: number, all = false): Promise<{ checked: number; damaged: number }> {
  const rows = await dbInternal.externalArchiveCopy.findMany({
    where: { archiveId: a.id, status: "STORED", ...(all ? {} : { checkedAt: { lt: new Date(now.getTime() - CHECK_AFTER_MS) } }) }, orderBy: [{ checkedAt: "asc" }, { id: "asc" }], take: CHECKS_PER_RUN,
  });
  const results: { c: ExternalArchiveCopy; full: boolean; problem: string | null }[] = [];
  await inParallel(rows, () => Date.now() >= deadline, async (c) => {
    const full = all || c.readAt === null || c.readAt.getTime() < now.getTime() - READ_AFTER_MS;
    results.push({ c, full, problem: await problemOf(s3, c, full, now) });
  });
  if (results.length > 1 && results.every((r) => r.problem === "RIGHTS_MISSING")) throw new S3Error("RIGHTS_MISSING");
  for (const r of results) {
    await dbInternal.externalArchiveCopy.update({
      where: { id: r.c.id },
      data: r.problem === null ? { checkedAt: now, ...(r.full ? { readAt: now } : {}) } : { status: "DAMAGED", error: r.problem, checkedAt: now },
    });
  }
  return { checked: results.length, damaged: results.filter((r) => r.problem !== null).length };
}

/** Sperre verlaengern: angehaltene Jahre und die gueltige Fassung der Verfahrensdokumentation, deren Frist erst mit ihrer Ablösung beginnt. */
export async function extendLocks(a: ExternalArchive, s3: S3Client, now: Date, deadline: number): Promise<number> {
  if (a.lockMode === "NONE") return 0;
  const held = [...(await heldYears(a.orgId))];
  const doc = await dbInternal.procedureDocVersion.findFirst({ where: { orgId: a.orgId }, orderBy: { version: "desc" }, select: { id: true } });
  const locked = { archiveId: a.id, status: "STORED", lockMode: { not: "NONE" } } as const;
  const goals = [
    ...(held.length > 0 ? [{ until: heldLockEnd(now), where: { year: { in: held } } }] : []),
    ...(doc ? [{ until: lockEnd(berlinYear(now), 10), where: { source: "PROCEDURE_DOC", sourceId: doc.id } }] : []),
  ];
  let done = 0;
  for (const g of goals) {
    const rows = await dbInternal.externalArchiveCopy.findMany({ where: { ...locked, ...g.where, lockUntil: { lt: g.until } }, orderBy: { id: "asc" }, take: EXTENDS_PER_RUN });
    await inParallel(rows, () => Date.now() >= deadline, async (c) => {
      await s3.extend(c.objectKey, c.versionId, { mode: c.lockMode as LockMode, until: g.until });
      await dbInternal.externalArchiveCopy.update({ where: { id: c.id }, data: { lockUntil: g.until } });
      done++;
    });
  }
  return done;
}
