/** Freigegebene Fassungen als Dateien, z. B. fuer die Datenueberlassung an die Betriebspruefung. Aelteste zuerst. */
import { dbInternal } from "@/lib/db";
import { readArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";

export class ProcedureDocFileError extends InvalidOperationError {
  constructor(version: number) {
    super(`Die Datei zu Fassung ${version} fehlt im Archiv oder wurde verändert. Spiele sie aus einer Sicherung zurück.`);
    this.name = "ProcedureDocFileError";
  }
}

/** Archivierte Datei einer Fassung; die Pruefsumme wird bei jedem Lesen verglichen. */
export async function readVersionFile(orgId: string, version: number): Promise<Buffer> {
  const row = await dbInternal.procedureDocVersion.findUnique({ where: { orgId_version: { orgId, version } }, select: { path: true, sha256: true } });
  if (!row) throw new NotFoundError("Diese Fassung gibt es nicht.");
  const bytes = await readArchiveFile(row.path);
  if (!bytes || sha256Hex(bytes) !== row.sha256) throw new ProcedureDocFileError(version);
  return bytes;
}

export interface ProcedureDocFile {
  version: number;
  approvedAt: Date;
  fileName: string;
  /** Prueft die SHA-256-Summe und wirft, wenn die Datei fehlt oder veraendert wurde. */
  read: () => Promise<Buffer>;
}

export const procedureDocFileName = (version: number): string => `verfahrensdokumentation-fassung-${version}.pdf`;

export async function listProcedureDocFiles(orgId: string): Promise<ProcedureDocFile[]> {
  const rows = await dbInternal.procedureDocVersion.findMany({ where: { orgId }, orderBy: { version: "asc" }, select: { version: true, approvedAt: true } });
  return rows.map((r) => ({ ...r, fileName: procedureDocFileName(r.version), read: () => readVersionFile(orgId, r.version) }));
}
