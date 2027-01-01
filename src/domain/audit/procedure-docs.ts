/**
 * Freigegebene Fassungen der Verfahrensdokumentation fuer den Ordner verfahrensdokumentation/ im Pruefpaket. Das Paket kennt nur
 * diese Form; woher die Dateien kommen, entscheidet `procedureDocSource` an dieser einen Stelle.
 */
import { listProcedureDocFiles } from "@/domain/procedure-doc/files";

export interface ProcedureDocFile {
  version: number;
  approvedAt: Date;
  fileName: string;
  read: () => Promise<Buffer>;
}

export type ProcedureDocSource = (orgId: string) => Promise<readonly ProcedureDocFile[]>;

export const procedureDocSource: ProcedureDocSource = listProcedureDocFiles;
