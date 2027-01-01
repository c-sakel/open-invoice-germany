/**
 * Pruefpakete zur Datenueberlassung als Hintergrundlauf: grosse Zeitraeume brauchen laenger als eine Anfrage dauern darf. Der Lauf
 * arbeitet im selben Prozess, meldet Fortschritt und Lebenszeichen in `AuditExportPackage` und legt die Datei unter
 * ATTACHMENTS_DIR/pruefpakete ab. Nach 14 Tagen wird nur die Datei entfernt, die Zeile mit SHA-256 bleibt als Nachweis.
 */
import { createReadStream, promises as fs, type ReadStream } from "node:fs";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { InvalidOperationError, NotFoundError, ArchiveTamperedError } from "@/domain/errors";
import { diskSpace } from "@/domain/system/storage-status";
import { formatBytes } from "@/domain/system/disk";
import { auditExportQuerySchema, auditExportRange, type AuditExportQuery } from "@/schemas/audit";
import { AuditExportPendingError, AuditExportStatementError, AuditExportTooLargeError, writeAuditExportFile } from "./export";

const DIR = "pruefpakete";
const DAY_MS = 86_400_000;
/** So lange liegt die Datei bereit. */
export const PACKAGE_KEEP_DAYS = 14;
const HEARTBEAT_MS = 20_000;
/** Ohne Lebenszeichen gilt ein Lauf als abgebrochen, z. B. nach einem Neustart. */
export const PACKAGE_STALE_MS = 3 * 60_000;
const PROGRESS_MS = 1_000;
/** Ein Paket enthaelt alle Belege; darunter reicht der Platz im Zweifel nicht. */
const MIN_FREE_BYTES = 1024 ** 3;

const ABORTED = "Der Lauf wurde unterbrochen, zum Beispiel durch einen Neustart. Bitte noch einmal starten.";
const FAILED = "Das Paket ließ sich nicht erstellen. Bitte noch einmal versuchen. Bleibt es dabei, hilft das Protokoll des Servers.";

export type PackageStatus = "RUNNING" | "READY" | "FAILED";

export interface AuditPackage {
  id: string;
  from: string;
  to: string;
  status: PackageStatus;
  /** Woran gerade gearbeitet wird. */
  step: string | null;
  done: number;
  total: number;
  invoices: number | null;
  sizeKb: number | null;
  sha256: string | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
  /** Bis dahin laesst sich die Datei laden; `null`, wenn sie fehlt. */
  availableUntil: string | null;
}

/** Laeufe dieses Prozesses. */
const active = new Set<string>();
const starting = new Set<string>();

function packagesRoot(): string {
  const dir = process.env.ATTACHMENTS_DIR || "./data/attachments";
  return path.join(path.isAbsolute(dir) ? dir : path.resolve(/*turbopackIgnore: true*/ process.cwd(), dir), DIR);
}

/** Der Pfad entsteht nur aus der Kennung, nie aus gespeichertem Text. */
function packageFile(id: string, ext: "zip" | "part" = "zip"): string {
  if (!/^[a-z0-9]{10,40}$/i.test(id)) throw new NotFoundError("Dieses Paket gibt es nicht.");
  return path.join(packagesRoot(), `${id}.${ext}`);
}

const known = (e: unknown): e is Error =>
  e instanceof AuditExportTooLargeError || e instanceof AuditExportPendingError || e instanceof AuditExportStatementError || e instanceof ArchiveTamperedError || e instanceof InvalidOperationError;

async function run(orgId: string, id: string, q: AuditExportQuery, actor: string): Promise<void> {
  const mine = { id, orgId, status: "RUNNING" };
  const beat = (data: { step?: string; doneCount?: number; totalCount?: number } = {}) => dbInternal.auditExportPackage.updateMany({ where: mine, data: { ...data, heartbeatAt: new Date() } });
  const timer = setInterval(() => void beat().catch(() => undefined), HEARTBEAT_MS);
  timer.unref();
  let step = "";
  let shownAt = 0;
  try {
    const part = packageFile(id, "part");
    await fs.mkdir(packagesRoot(), { recursive: true, mode: 0o700 });
    const out = await writeAuditExportFile(orgId, auditExportRange(q), part, { actor, channel: "UI", id }, {
      // Fehlende Archivdateien legt der Lauf selbst an, er haelt keine Anfrage auf.
      maxPending: Number.MAX_SAFE_INTEGER,
      onProgress: async (p) => {
        if (p.step === step && Date.now() - shownAt < PROGRESS_MS) return;
        step = p.step;
        shownAt = Date.now();
        await beat({ step: p.step, doneCount: p.done, totalCount: p.total });
      },
    });
    await fs.chmod(part, 0o600);
    await fs.rename(part, packageFile(id));
    const now = new Date();
    await dbInternal.auditExportPackage.update({
      where: { id },
      data: { status: "READY", step: null, error: null, invoices: out.invoices, sizeKb: out.sizeKb, sha256: out.sha256, filePath: `${DIR}/${id}.zip`, finishedAt: now, heartbeatAt: now, expiresAt: new Date(now.getTime() + PACKAGE_KEEP_DAYS * DAY_MS) },
    });
  } catch (e) {
    if (!known(e)) console.error("Prüfpaket:", describeError(e));
    await dropFiles(id);
    await dbInternal.auditExportPackage
      .updateMany({ where: mine, data: { status: "FAILED", step: null, error: known(e) ? e.message : FAILED, finishedAt: new Date() } })
      .catch((err: unknown) => console.error("Prüfpaket: Stand nicht gespeichert:", describeError(err)));
  } finally {
    clearInterval(timer);
    active.delete(id);
  }
}

async function dropFiles(id: string): Promise<void> {
  for (const ext of ["zip", "part"] as const) await fs.rm(packageFile(id, ext), { force: true });
}

/** Startet ein Paket. `finished` ist fuer Tests: die Oberflaeche wartet nicht, sondern fragt den Stand ab. */
export async function startAuditPackage(orgId: string, raw: AuditExportQuery, actor: string): Promise<{ id: string; finished: Promise<void> }> {
  const q = auditExportQuerySchema.parse(raw);
  if (starting.has(orgId)) throw new InvalidOperationError("Es wird gerade schon ein Paket erstellt.");
  starting.add(orgId);
  try {
    await failStalePackages(orgId);
    if ((await dbInternal.auditExportPackage.count({ where: { orgId, status: "RUNNING" } })) > 0) throw new InvalidOperationError("Es wird gerade schon ein Paket erstellt. Bitte warte, bis es fertig ist.");
    await fs.mkdir(packagesRoot(), { recursive: true, mode: 0o700 });
    const disk = await diskSpace(packagesRoot());
    if (disk && disk.freeBytes < MIN_FREE_BYTES) throw new InvalidOperationError(`Auf dem Datenträger sind nur noch ${formatBytes(disk.freeBytes)} frei. Für ein Paket muss mindestens 1 GB frei sein.`);
    const now = new Date();
    const { id } = await dbInternal.auditExportPackage.create({ data: { orgId, fromDay: q.from, toDay: q.to, status: "RUNNING", step: "Vorbereitung", createdBy: actor, heartbeatAt: now }, select: { id: true } });
    active.add(id);
    return { id, finished: run(orgId, id, q, actor) };
  } finally {
    starting.delete(orgId);
  }
}

/** Laeufe ohne Lebenszeichen abschliessen. */
async function failStalePackages(orgId?: string, now: Date = new Date()): Promise<number> {
  const rows = await dbInternal.auditExportPackage.findMany({
    where: { ...(orgId ? { orgId } : {}), status: { in: ["QUEUED", "RUNNING"] }, OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(now.getTime() - PACKAGE_STALE_MS) } }] },
    select: { id: true },
  });
  let failed = 0;
  for (const { id } of rows) {
    if (active.has(id)) continue;
    await dropFiles(id);
    failed += (await dbInternal.auditExportPackage.updateMany({ where: { id, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "FAILED", step: null, error: ABORTED, finishedAt: now } })).count;
  }
  return failed;
}

/** Aufraeumen im taeglichen Lauf: abgebrochene Laeufe abschliessen, abgelaufene Dateien entfernen. */
export async function cleanupAuditPackages(now: Date = new Date()): Promise<number> {
  await failStalePackages(undefined, now);
  const rows = await dbInternal.auditExportPackage.findMany({ where: { status: "READY", removedAt: null, expiresAt: { lte: now } }, select: { id: true } });
  for (const { id } of rows) {
    await dropFiles(id);
    await dbInternal.auditExportPackage.update({ where: { id }, data: { filePath: null, removedAt: now } });
  }
  return rows.length;
}

export async function listAuditPackages(orgId: string, limit = 50): Promise<AuditPackage[]> {
  await failStalePackages(orgId);
  const rows = await dbInternal.auditExportPackage.findMany({ where: { orgId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  return rows.map((r) => ({
    id: r.id,
    from: r.fromDay,
    to: r.toDay,
    status: r.status === "READY" ? "READY" : r.status === "FAILED" ? "FAILED" : "RUNNING",
    step: r.step,
    done: r.doneCount,
    total: r.totalCount,
    invoices: r.invoices,
    sizeKb: r.sizeKb,
    sha256: r.sha256,
    error: r.error,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    availableUntil: r.filePath && !r.removedAt ? (r.expiresAt?.toISOString() ?? null) : null,
  }));
}

/** Datei zum Senden; sie wird gestreamt, ein Paket kann mehrere GB haben. */
export async function openAuditPackage(orgId: string, id: string): Promise<{ stream: ReadStream; size: number; fileName: string }> {
  const gone = () => new NotFoundError("Dieses Paket gibt es nicht mehr. Du kannst es jederzeit neu erstellen.");
  const row = await dbInternal.auditExportPackage.findFirst({ where: { id, orgId, status: "READY", removedAt: null, filePath: { not: null } }, select: { id: true, fromDay: true, toDay: true } });
  if (!row) throw gone();
  const file = packageFile(row.id);
  const info = await fs.lstat(file).catch(() => null);
  if (!info?.isFile()) throw gone();
  return { stream: createReadStream(file), size: info.size, fileName: `pruefpaket-${row.fromDay}-${row.toDay}.zip` };
}

/** Datei vorzeitig entfernen; die Zeile bleibt als Nachweis. */
export async function removeAuditPackageFile(orgId: string, id: string): Promise<void> {
  const row = await dbInternal.auditExportPackage.findFirst({ where: { id, orgId, status: "READY", removedAt: null }, select: { id: true } });
  if (!row) throw new NotFoundError("Diese Datei ist schon entfernt.");
  await dropFiles(row.id);
  await dbInternal.auditExportPackage.update({ where: { id: row.id }, data: { filePath: null, removedAt: new Date() } });
}
