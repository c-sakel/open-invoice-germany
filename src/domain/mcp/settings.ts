/** Hauptschalter des KI-Zugangs, ab Werk aus. Aus heisst: `/api/mcp` antwortet niemandem, bestehende Verbindungen ruhen. */
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { recordedChange } from "@/domain/audit/record";

export async function isMcpEnabled(orgId: string): Promise<boolean> {
  return (await dbInternal.apiSettings.findUnique({ where: { orgId }, select: { mcpEnabled: true } }))?.mcpEnabled ?? false;
}

export async function setMcpEnabled(orgId: string, enabled: boolean, actor: string): Promise<void> {
  if ((await isMcpEnabled(orgId)) === enabled) return;
  const row = await recordedChange({ orgId, actor }, { table: "API_SETTINGS", where: { orgId } }, (tx) =>
    tx.apiSettings.upsert({ where: { orgId }, create: { orgId, mcpEnabled: enabled }, update: { mcpEnabled: enabled }, select: { id: true } }),
  );
  await logActivity(dbInternal, { orgId, entityType: "MCP_CONNECTION", entityId: row.id, type: "STATUS_CHANGED", actor, data: { enabled } });
}
