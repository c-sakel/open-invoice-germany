/** Freigegebene Fassungen als Dateien, z. B. fuer die Datenueberlassung an die Betriebspruefung. Aelteste zuerst. */
import { dbInternal } from "@/lib/db";
import { readVersionFile } from "./store";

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
