/**
 * Fehlende Dateien aus dem zweiten Archiv zurueckholen. Geschrieben wird nur, was auf dem Server fehlt und mit der Pruefsumme
 * uebereinstimmt; eine vorhandene Datei bleibt unangetastet, auch eine veraenderte. Auszuege und Kontrollberichte entstehen aus der
 * Datenbank und brauchen das nicht.
 */
import { dbInternal } from "@/lib/db";
import { archiveFileExists, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { attachmentExists, restoreFile } from "@/lib/attachments/storage";
import { S3Error } from "@/lib/s3/types";
import { recordArchiveEvent } from "./events";
import { clientFor, findArchive, type ArchiveDeps } from "./store";

const BLOCK = 500;
const RESTORE_MS = 40_000;

export interface RestoreResult {
  missing: number;
  restored: number;
  /** Im Speicher nicht zu finden oder dort veraendert. */
  lost: number;
  /** Zeit war um: beim naechsten Mal geht es weiter. */
  more: boolean;
}

export async function restoreMissing(orgId: string, actor: string, now: Date = new Date(), deps: ArchiveDeps = {}): Promise<RestoreResult> {
  const a = await findArchive(orgId);
  const s3 = clientFor(a, deps);
  const deadline = Date.now() + RESTORE_MS;
  const out: RestoreResult = { missing: 0, restored: 0, lost: 0, more: false };
  try {
    for (let after = 0; ; ) {
      const rows = await dbInternal.externalArchiveCopy.findMany({
        where: { archiveId: a.id, id: { gt: after }, storedAt: { not: null }, source: { notIn: ["CHANGE_LOG", "JOURNAL", "INDEX", "CONTROL_REPORT"] } }, orderBy: { id: "asc" }, take: BLOCK,
        select: { id: true, source: true, path: true, objectKey: true, versionId: true, sizeBytes: true, sha256: true },
      });
      for (const c of rows) {
        const attachment = c.source === "ATTACHMENT";
        if (await (attachment ? attachmentExists(c.path) : archiveFileExists(c.path))) continue;
        if (Date.now() >= deadline) return { ...out, more: true };
        out.missing++;
        const bytes = await s3.get(c.objectKey, c.versionId, (c.sizeBytes ?? 0) + 1024).catch((e: unknown) => {
          if (e instanceof S3Error && (e.code === "NOT_FOUND" || e.code === "TOO_LARGE")) return null;
          throw e;
        });
        if (bytes === null || sha256Hex(bytes) !== c.sha256) {
          out.lost++;
          continue;
        }
        if (attachment) await restoreFile(c.path, bytes);
        else await writeArchiveFile(c.path, bytes);
        out.restored++;
      }
      if (rows.length < BLOCK) return out;
      after = rows[rows.length - 1]!.id;
    }
  } finally {
    if (out.missing > 0) await recordArchiveEvent(orgId, a.id, "RESTORE", actor, now, { missing: out.missing, restored: out.restored });
  }
}
