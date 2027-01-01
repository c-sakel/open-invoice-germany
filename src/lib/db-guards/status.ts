/** Stand des Manipulationsschutzes in der Datenbank fuer die Uebersicht „Prüfung“. */
import { dbInternal } from "@/lib/db";
import { inspectDbGuards } from "./install";

export interface DbGuardStatus {
  /** true, wenn alle erwarteten Sperren vorhanden, eingeschaltet und unveraendert sind. */
  ok: boolean;
  expected: number;
  active: number;
  /** Namen der fehlenden, abgeschalteten oder abweichenden Sperren. */
  missing: string[];
}

export async function dbGuardStatus(): Promise<DbGuardStatus> {
  const { expected, missing } = await inspectDbGuards(dbInternal);
  return { ok: expected.length > 0 && missing.length === 0, expected: expected.length, active: expected.length - missing.length, missing };
}
