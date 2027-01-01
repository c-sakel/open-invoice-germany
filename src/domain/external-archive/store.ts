/**
 * Verbindung zum zweiten Archiv: pruefen, speichern, anhalten, trennen. Gespeichert wird nur, was den Test besteht. Zugangsdaten
 * liegen verschluesselt in der Datenbank und gehen nie zurueck in die Oberflaeche.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ExternalArchive } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { decryptSecret, encryptSecret, S3_SECRET_PURPOSE } from "@/lib/crypto/secrets";
import { createS3Client, type S3Client } from "@/lib/s3/client";
import type { S3Credentials } from "@/lib/s3/sign";
import { createS3Transport, parseS3Endpoint } from "@/lib/s3/transport";
import { S3Error, type LockMode, type S3Target, type S3Transport } from "@/lib/s3/types";
import { recordCreated, recordedChange, recordedTx, recordChanges } from "@/domain/audit/record";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { externalArchiveSchema } from "@/schemas/external-archive";
import { recordArchiveEvent } from "./events";
import type { ArchiveLockMode } from "./types";

/** Nur fuer Tests: Attrappe statt Netz. */
export interface ArchiveDeps {
  http?: (endpoint: string) => S3Transport;
}

const secretsSchema = z.object({ accessKey: z.string().min(1), secretKey: z.string().min(1) });
const LOCK_RANK: Readonly<Record<ArchiveLockMode, number>> = { NONE: 0, GOVERNANCE: 1, COMPLIANCE: 2 };
const TEST_LOCK_MS = 24 * 60 * 60 * 1000;

const connect = (target: S3Target, keys: S3Credentials, deps: ArchiveDeps = {}): S3Client => createS3Client(target, keys, deps.http ? deps.http(target.endpoint) : createS3Transport(target.endpoint));

export async function currentArchive(orgId: string): Promise<ExternalArchive | null> {
  return dbInternal.externalArchive.findFirst({ where: { orgId, status: { not: "REPLACED" } }, orderBy: { createdAt: "desc" } });
}

export async function findArchive(orgId: string): Promise<ExternalArchive> {
  const a = await currentArchive(orgId);
  if (!a) throw new NotFoundError("Es ist noch kein zweites Archiv eingerichtet.");
  return a;
}

/** Nach einem neuen AUTH_SECRET lassen sich alte Zugangsdaten nicht mehr lesen. */
function storedKeys(enc: string | null): S3Credentials {
  try {
    return secretsSchema.parse(JSON.parse(decryptSecret(enc ?? "", S3_SECRET_PURPOSE)));
  } catch {
    throw new S3Error("KEY_UNREADABLE");
  }
}

export function clientFor(a: ExternalArchive, deps: ArchiveDeps = {}): S3Client {
  return connect(a, storedKeys(a.secretsEnc), deps);
}

/**
 * Verbindungstest: Testdatei ablegen, zuruecklesen, vergleichen. Mit Loeschschutz auch ansehen, ob die Sperre an der Datei steht, und
 * versuchen, sie zu loeschen; nur wenn der Speicher das ablehnt, gilt der Schutz. Die Testdatei ist einen Tag lang gesperrt.
 */
export async function testArchive(s3: S3Client, folder: string, lockMode: ArchiveLockMode, now: Date): Promise<void> {
  if (lockMode !== "NONE" && (await s3.lockEnabled()) === false) throw new S3Error("LOCK_MISSING");
  const stamp = now.toISOString().replace(/[-:.]/g, "");
  const key = [folder, "verbindungstest", `${stamp}-${randomBytes(4).toString("hex")}.txt`].filter((p) => p !== "").join("/");
  const body = Buffer.from(`Verbindungstest des zweiten Archivs, ${now.toISOString()}. Diese Datei kann weg.\n`, "utf8");
  const lock = lockMode === "NONE" ? null : { mode: lockMode as LockMode, until: new Date(now.getTime() + TEST_LOCK_MS) };
  const { versionId } = await s3.put(key, body, { contentType: "text/plain; charset=utf-8", lock });
  if (!(await s3.get(key, versionId, 4096)).equals(body)) throw new S3Error("ANSWER_INVALID");
  if (lock === null) return;
  const info = await s3.head(key, versionId);
  // Ohne Fassung wuerde ein zweites Hochladen die erste Datei ersetzen.
  if (versionId === null || info.lock === null || info.lock.mode !== lock.mode) throw new S3Error("LOCK_MISSING");
  if (await s3.tryDelete(key, versionId)) throw new S3Error("LOCK_MISSING");
}

/**
 * Einrichten oder aendern. Anderer Speicher, Bucket oder Ordner oder ein strengerer Schutz: neue Zeile, alles wird neu abgelegt, die
 * alte bleibt als Nachweis ohne Zugangsdaten. Sonst werden Zugang und Art der Sperre erneuert; eine Lockerung gilt nur fuer neue Dateien.
 */
export async function saveArchive(orgId: string, raw: unknown, actor: string, now: Date = new Date(), deps: ArchiveDeps = {}): Promise<{ id: string; replaced: boolean }> {
  const v = externalArchiveSchema.parse(raw);
  const target = { endpoint: parseS3Endpoint(v.endpoint), region: v.region, bucket: v.bucket };
  const keys = { accessKey: v.accessKey, secretKey: v.secretKey };
  // Vor dem Test: ohne AUTH_SECRET liesse sich nichts speichern.
  const secretsEnc = encryptSecret(JSON.stringify(keys), S3_SECRET_PURPOSE);
  await testArchive(connect(target, keys, deps), v.folder, v.lockMode, now);

  const data = { provider: v.provider, ...target, folder: v.folder, lockMode: v.lockMode, secretsEnc, testedAt: now, lastError: null, status: "ACTIVE" };
  return recordedTx(orgId, async (tx) => {
    const old = await tx.externalArchive.findFirst({ where: { orgId, status: { not: "REPLACED" } }, orderBy: { createdAt: "desc" } });
    const ctx = { orgId, actor, at: now };
    const stricter = old !== null && LOCK_RANK[v.lockMode] > (LOCK_RANK[old.lockMode as ArchiveLockMode] ?? 0);
    if (old && !stricter && old.endpoint === target.endpoint && old.bucket === target.bucket && old.folder === v.folder) {
      await recordChanges(tx, ctx, { table: "EXTERNAL_ARCHIVE", where: { id: old.id, orgId } }, () => tx.externalArchive.update({ where: { id: old.id }, data }));
      return { id: old.id, replaced: false };
    }
    if (old) await recordChanges(tx, ctx, { table: "EXTERNAL_ARCHIVE", where: { id: old.id, orgId } }, () => tx.externalArchive.update({ where: { id: old.id }, data: { status: "REPLACED", secretsEnc: null } }));
    const created = await tx.externalArchive.create({ data: { ...data, orgId, createdBy: actor }, select: { id: true } });
    await recordCreated(tx, ctx, "EXTERNAL_ARCHIVE", created.id);
    return { id: created.id, replaced: old !== null };
  });
}

/** Gespeicherten Zugang noch einmal pruefen. */
export async function retestArchive(orgId: string, now: Date = new Date(), deps: ArchiveDeps = {}): Promise<void> {
  const a = await findArchive(orgId);
  await testArchive(clientFor(a, deps), a.folder, a.lockMode as ArchiveLockMode, now);
  await dbInternal.externalArchive.update({ where: { id: a.id }, data: { testedAt: now, lastError: null } });
}

export async function setArchivePaused(orgId: string, paused: boolean, actor: string): Promise<void> {
  const a = await findArchive(orgId);
  await recordedChange({ orgId, actor, action: paused ? "PAUSE" : "RESUME" }, { table: "EXTERNAL_ARCHIVE", where: { id: a.id, orgId } }, (tx) => tx.externalArchive.update({ where: { id: a.id }, data: { status: paused ? "PAUSED" : "ACTIVE" } }));
}

/** Trennen: Zugangsdaten werden geloescht. Was im Speicher liegt, bleibt dort. */
export async function removeArchive(orgId: string, actor: string): Promise<void> {
  const a = await findArchive(orgId);
  await recordedChange({ orgId, actor, action: "DISCONNECT" }, { table: "EXTERNAL_ARCHIVE", where: { id: a.id, orgId } }, (tx) => tx.externalArchive.update({ where: { id: a.id }, data: { status: "REPLACED", secretsEnc: null } }));
}

/** „Noch einmal kopieren“: fehlgeschlagene und beschaedigte Kopien neu ablegen. Im Speicher entsteht eine neue Fassung, die alte bleibt. */
export async function retryCopies(orgId: string, actor: string, now: Date = new Date()): Promise<number> {
  const a = await findArchive(orgId);
  const { count } = await dbInternal.externalArchiveCopy.updateMany({ where: { archiveId: a.id, status: { in: ["FAILED", "DAMAGED"] } }, data: { status: "PENDING", attempts: 0, error: null } });
  if (count === 0) throw new InvalidOperationError("Es gibt nichts zu wiederholen.");
  await recordArchiveEvent(orgId, a.id, "RETRY", actor, now, { files: count });
  return count;
}
