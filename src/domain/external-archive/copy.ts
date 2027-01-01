/**
 * Uebertragung ins zweite Archiv. Das Archiv auf dem Server bleibt das fuehrende: Festschreiben, Drucken und Lesen haengen nie am
 * Speicher. Eine Stoerung der Verbindung beendet den Lauf, der naechste macht weiter; eine einzelne fehlerhafte Datei haelt die
 * uebrigen nicht auf. Vor dem Senden wird jede Datei gegen ihre Pruefsumme geprueft.
 */
import type { ExternalArchive, ExternalArchiveCopy } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { readArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { readFile as readAttachment } from "@/lib/attachments/storage";
import type { S3Client } from "@/lib/s3/client";
import { S3Error, type LockMode, type ObjectLock } from "@/lib/s3/types";
import { buildLog, type LogSource } from "./logs";

export const COPY_PARALLEL = 4;
/** So oft versucht es das Programm bei einer einzelnen Datei von selbst. */
export const COPY_ATTEMPTS = 5;
const BLOCK = 100;
/** Von so vielen Kopien wird eine gleich nach dem Ablegen ganz zurueckgelesen; Auszuege immer. */
const READ_BACK_EVERY = 25;
/** Einzelnes PUT: groesser werden Belege hier nicht. */
const MAX_BYTES = 500 * 1024 * 1024;

const isLog = (source: string): source is LogSource => source === "CHANGE_LOG" || source === "JOURNAL" || source === "INDEX";

async function readAttachmentFile(path: string): Promise<Buffer | null> {
  try {
    return await readAttachment(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Inhalt einer Kopie, wie er auf dem Server liegt oder sich aus der Datenbank ergibt; `null`, wenn es ihn nicht mehr gibt. */
export async function localBytes(c: ExternalArchiveCopy): Promise<Buffer | null> {
  if (isLog(c.source)) return c.rangeFrom === null || c.rangeTo === null ? null : buildLog(c.source, c.orgId, c.archiveId, { from: c.rangeFrom, to: c.rangeTo });
  if (c.source === "CONTROL_REPORT") {
    const r = await dbInternal.controlReport.findFirst({ where: { id: c.sourceId, orgId: c.orgId }, select: { contentJson: true } });
    return r ? Buffer.from(r.contentJson, "utf8") : null;
  }
  return c.source === "ATTACHMENT" ? readAttachmentFile(c.path) : readArchiveFile(c.path);
}

export const lockOfCopy = (c: Pick<ExternalArchiveCopy, "lockMode" | "lockUntil">): ObjectLock | null => (c.lockMode === "NONE" || c.lockUntil === null ? null : { mode: c.lockMode as LockMode, until: c.lockUntil });

async function storeOne(s3: S3Client, c: ExternalArchiveCopy, now: Date): Promise<boolean> {
  const body = await localBytes(c);
  const problem = body === null ? "LOCAL_MISSING" : sha256Hex(body) !== c.sha256 ? "LOCAL_CHANGED" : body.length > MAX_BYTES ? "TOO_LARGE" : null;
  if (body === null || problem !== null) {
    // Wiederholen hilft hier nicht: erst muss die Datei auf dem Server wieder stimmen.
    await dbInternal.externalArchiveCopy.update({ where: { id: c.id }, data: { status: "FAILED", attempts: COPY_ATTEMPTS, error: problem } });
    return false;
  }
  const lock = lockOfCopy(c);
  // Lag die Frist beim Planen noch in der Zukunft und ist inzwischen vorbei, gibt es nichts mehr zu sperren.
  const active = lock !== null && lock.until > now ? lock : null;
  const { versionId } = await s3.put(c.objectKey, body, { contentType: c.contentType, lock: active, meta: { sha256: c.sha256, source: c.source.toLowerCase() } });
  const readBack = isLog(c.source) || c.id % READ_BACK_EVERY === 0;
  if (readBack && sha256Hex(await s3.get(c.objectKey, versionId, body.length + 1024)) !== c.sha256) throw new S3Error("ANSWER_INVALID");
  await dbInternal.externalArchiveCopy.update({
    where: { id: c.id },
    data: { status: "STORED", versionId, sizeBytes: body.length, storedAt: now, checkedAt: now, readAt: readBack ? now : null, attempts: c.attempts + 1, error: null },
  });
  return true;
}

/** Fuehrt `work` fuer alle Zeilen aus, hoechstens `COPY_PARALLEL` zugleich. Nach einer Stoerung der Verbindung beginnt nichts Neues mehr. */
export async function inParallel<T>(rows: readonly T[], stop: () => boolean, work: (row: T) => Promise<void>): Promise<void> {
  let next = 0;
  let broken: unknown = null;
  await Promise.all(
    Array.from({ length: Math.min(COPY_PARALLEL, rows.length) }, async () => {
      while (next < rows.length && broken === null && !stop()) {
        const row = rows[next++]!;
        try {
          await work(row);
        } catch (e) {
          broken ??= e;
        }
      }
    }),
  );
  if (broken !== null) throw broken;
}

/** Uebertraegt Offenes, aelteste Zeilen zuerst, bis nichts mehr offen oder die Zeit um ist. Wirft bei einer Stoerung der Verbindung. */
export async function copyPending(a: ExternalArchive, s3: S3Client, now: Date, deadline: number): Promise<{ stored: number; failed: number }> {
  const out = { stored: 0, failed: 0 };
  const late = (): boolean => Date.now() >= deadline;
  // Erst Neues, dann was schon einmal nicht ging: eine Datei, an der die Verbindung abbricht, haelt die uebrigen sonst fuer immer auf.
  for (const attempts of [0, { gt: 0, lt: COPY_ATTEMPTS }]) {
    for (let after = 0; !late(); ) {
      const rows = await dbInternal.externalArchiveCopy.findMany({ where: { archiveId: a.id, id: { gt: after }, status: { in: ["PENDING", "FAILED"] }, attempts }, orderBy: { id: "asc" }, take: BLOCK });
      if (rows.length === 0) break;
      after = rows[rows.length - 1]!.id;
      await inParallel(rows, late, async (c) => {
        try {
          if (await storeOne(s3, c, now)) out.stored++;
          else out.failed++;
        } catch (e) {
          if (!(e instanceof S3Error)) throw e;
          // Eine Stoerung der Verbindung zaehlt nur fuer die Reihenfolge; die Datei bleibt offen.
          const data = e.connection ? { attempts: Math.min(c.attempts + 1, COPY_ATTEMPTS - 1) } : { status: "FAILED", attempts: c.attempts + 1, error: e.code };
          await dbInternal.externalArchiveCopy.update({ where: { id: c.id }, data });
          if (e.connection) throw e;
          out.failed++;
        }
      });
    }
  }
  return out;
}
