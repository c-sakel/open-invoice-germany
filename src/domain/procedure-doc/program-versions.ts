/**
 * Programmversionen im Einsatz. Einzige Stelle, an der die Verfahrensdokumentation danach fragt: Fuehrt das Programm ein eigenes
 * Versionsprotokoll (`listProgramVersions` in src/domain/system/version-log.ts), wird nur der Inhalt von `programVersions` ersetzt.
 *
 * Bis dahin stammen die Angaben aus den freigegebenen Fassungen und sind entsprechend vorsichtig benannt.
 */
import pkg from "@/../package.json";
import { dbInternal } from "@/lib/db";

export interface ProgramVersion {
  version: string;
  since: Date;
  /** true = genauer Tag der Umstellung, false = an diesem Tag nachweislich im Einsatz. */
  exact: boolean;
}

export async function programVersions(orgId: string, now: Date = new Date()): Promise<ProgramVersion[]> {
  const rows = await dbInternal.procedureDocVersion.findMany({ where: { orgId }, orderBy: { version: "asc" }, select: { programVersion: true, approvedAt: true } });
  const out: ProgramVersion[] = [];
  for (const r of [...rows, { programVersion: pkg.version, approvedAt: now }]) {
    if (out.at(-1)?.version !== r.programVersion) out.push({ version: r.programVersion, since: r.approvedAt, exact: false });
  }
  return out;
}
