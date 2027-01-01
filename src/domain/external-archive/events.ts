/** Ereignisse des zweiten Archivs im verketteten Aenderungsprotokoll. */
import { withChangeLogRetry } from "@/lib/chain-retry";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { appendChangeLog } from "@/domain/audit";

export const EXTERNAL_ARCHIVE_ENTITY = "EXTERNAL_ARCHIVE";

export async function recordArchiveEvent(orgId: string, archiveId: string, action: "DAMAGED" | "RETRY" | "RESTORE", actor: string, at: Date, diff: Record<string, unknown>): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await appendChangeLog(tx, { orgId, entity: EXTERNAL_ARCHIVE_ENTITY, entityId: archiveId, action, actor, at, diff });
    }),
  );
}
