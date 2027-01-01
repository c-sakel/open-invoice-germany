/** Stand der Verfahrensdokumentation fuer Uebersicht, Seite und Schnittstellen. Rein lesend. */
import type { ProcedureDocState } from "@/lib/procedure-doc/types";
import { openCount } from "@/lib/procedure-doc/changes";
import { collectFacts } from "./facts";
import { changesSince, loadDraft, loadLastVersion } from "./store";

export interface ProcedureDocStatus {
  /** none = nichts begonnen, draft = begonnen, approved = gueltige Fassung, outdated = seitdem hat sich etwas geaendert. */
  state: ProcedureDocState;
  version: number | null;
  approvedAt: Date | null;
  openAnswers: number;
  /** Aenderungen seit der letzten Fassung in ganzen Saetzen; ohne Fassung leer. */
  changes: string[];
}

export async function procedureDocStatus(orgId: string, now: Date = new Date()): Promise<ProcedureDocStatus> {
  const [draft, last] = await Promise.all([loadDraft(orgId), loadLastVersion(orgId)]);
  const openAnswers = openCount(draft?.answers ?? {});
  if (!last) return { state: draft ? "draft" : "none", version: null, approvedAt: null, openAnswers, changes: [] };
  const changes = changesSince(last, await collectFacts(orgId, now), draft?.answers ?? last.answers);
  return { state: changes.length > 0 ? "outdated" : "approved", version: last.version, approvedAt: last.approvedAt, openAnswers, changes };
}
