/** Haelt jede Datenueberlassung im verketteten Aenderungsprotokoll fest: wer, welcher Zeitraum, welche Datei (SHA-256). */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";

export type AuditExportChannel = "UI" | "API" | "MCP";

export interface AuditExportRecord {
  /** Id des Pakets bzw. des Exports. */
  id: string;
  from: string;
  to: string;
  sha256: string;
  sizeKb: number;
  invoices: number;
  actor: string;
  channel: AuditExportChannel;
}

export async function recordAuditExport(orgId: string, r: AuditExportRecord): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction((tx) =>
      appendChangeLog(tx, {
        orgId, entity: "AUDIT_EXPORT", entityId: r.id, action: "EXPORT", actor: r.actor, at: new Date(),
        diff: { from: r.from, to: r.to, sha256: r.sha256, sizeKb: r.sizeKb, invoices: r.invoices, channel: r.channel },
      }),
    ),
  );
}
