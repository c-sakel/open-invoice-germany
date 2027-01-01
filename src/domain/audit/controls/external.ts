/**
 * Auskuenfte anderer Bereiche fuer die Kontrollen. Hier, und nur hier, werden sie angeschlossen: liefert eine Funktion `null`,
 * erscheint die Kontrolle nicht.
 *
 * - `dbGuard`: Sperren der Datenbank (`dbGuardStatus()` aus src/lib/db-guards/status.ts)
 * - `archiveCheck`: Pruefung der Archivdateien (`archiveCheckStatus(orgId)` aus src/domain/audit/archive-check.ts)
 * - `procedureDoc`: Verfahrensdokumentation (`procedureDocStatus(orgId)` aus src/domain/procedure-doc/status.ts)
 */
import type { ControlProviders } from "./types";

export const controlProviders: ControlProviders = {
  dbGuard: () => Promise.resolve(null),
  archiveCheck: () => Promise.resolve(null),
  procedureDoc: () => Promise.resolve(null),
};
