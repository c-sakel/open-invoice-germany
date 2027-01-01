/** Programmversionen im Einsatz, aus dem Versionsprotokoll des Programms (ein Eintrag je Umstellung, Teil des Aenderungsprotokolls). */
import pkg from "@/../package.json";
import { listProgramVersions } from "@/domain/system/version-log";

export interface ProgramVersion {
  version: string;
  since: Date;
  /** true = genauer Tag der Umstellung, false = an diesem Tag nachweislich im Einsatz. */
  exact: boolean;
}

export async function programVersions(orgId: string, now: Date = new Date()): Promise<ProgramVersion[]> {
  const out = (await listProgramVersions(orgId)).map((v) => ({ ...v, exact: true }));
  // Vor dem ersten Hintergrundlauf nach einer Umstellung fehlt der Eintrag noch.
  return out.at(-1)?.version === pkg.version ? out : [...out, { version: pkg.version, since: now, exact: false }];
}
