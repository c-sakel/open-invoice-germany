/**
 * Auskuenfte anderer Bereiche fuer die Kontrollen. Hier, und nur hier, werden sie angeschlossen: liefert eine Funktion `null`,
 * erscheint die Kontrolle nicht.
 *
 * - `dbGuard`: Sperren der Datenbank (`dbGuardStatus()` aus src/lib/db-guards/status.ts)
 * - `archiveCheck`: Pruefung der Archivdateien (`archiveCheckStatus(orgId)` aus src/domain/audit/archive-check.ts)
 * - `procedureDoc`: Verfahrensdokumentation (`procedureDocStatus(orgId)` aus src/domain/procedure-doc/status.ts)
 * - `externalArchive`: zweites Archiv in einem S3-Speicher (`externalArchiveStatus(orgId)` aus src/domain/external-archive/status.ts)
 */
import { archiveCheckStatus } from "@/domain/audit/archive-check";
import { externalArchiveStatus } from "@/domain/external-archive/status";
import { procedureDocStatus } from "@/domain/procedure-doc/status";
import { dbGuardStatus } from "@/lib/db-guards/status";
import type { ControlProviders } from "./types";

export const controlProviders: ControlProviders = {
  dbGuard: () => dbGuardStatus(),
  archiveCheck: (orgId) => archiveCheckStatus(orgId),
  procedureDoc: (orgId) => procedureDocStatus(orgId),
  externalArchive: (orgId) => externalArchiveStatus(orgId),
};
