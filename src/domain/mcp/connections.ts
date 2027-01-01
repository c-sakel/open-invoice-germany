/** Verbundene Assistenten: auflisten, trennen, aufraeumen. */
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { NotFoundError } from "@/domain/errors";
import { recordedChange } from "@/domain/audit/record";

export interface ConnectionView {
  id: string;
  name: string;
  host: string;
  access: "READ" | "WRITE";
  irreversible: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
  connectedBy: string | null;
}

/** Nur lebende Verbindungen: nicht getrennt und mit einem Token, das noch gilt oder erneuert werden kann. */
export async function listConnections(orgId: string, now: Date = new Date()): Promise<ConnectionView[]> {
  const rows = await dbInternal.mcpConnection.findMany({
    where: { orgId, revokedAt: null, tokens: { some: { usedAt: null, expiresAt: { gt: now } } } },
    orderBy: { createdAt: "desc" },
  });
  const users = new Map((await dbInternal.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]));
  return rows.map((r) => ({
    id: r.id,
    name: r.clientName,
    host: new URL(r.clientId).host,
    access: r.access === "WRITE" ? "WRITE" : "READ",
    irreversible: r.access === "WRITE" && r.irreversible,
    createdAt: r.createdAt,
    lastUsedAt: r.lastUsedAt,
    connectedBy: users.get(r.userId) ?? null,
  }));
}

/** Verbindung beenden. Token und Codes werden geloescht, die Zeile bleibt fuer den Namen im Protokoll. */
export async function endConnection(id: string, now: Date, reason: "owner" | "client" | "code-reuse" | "refresh-reuse", actor = "system"): Promise<void> {
  const row = await dbInternal.mcpConnection.findUnique({ where: { id } });
  if (!row) return;
  const ended = await recordedChange({ orgId: row.orgId, actor, at: now, action: "REVOKE", extra: { reason } }, { table: "MCP_CONNECTION", where: { id } }, (tx) =>
    tx.mcpConnection.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } }),
  );
  await dbInternal.mcpToken.deleteMany({ where: { connectionId: id } });
  if (ended.count === 1) await logActivity(dbInternal, { orgId: row.orgId, entityType: "MCP_CONNECTION", entityId: id, type: "REVOKED", actor, data: { name: row.clientName, reason } });
}

export async function disconnect(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  if (!(await dbInternal.mcpConnection.findFirst({ where: { id, orgId }, select: { id: true } }))) throw new NotFoundError("Diese Verbindung gibt es nicht mehr.");
  await endConnection(id, now, "owner", actor);
}

const DAY = 24 * 60 * 60_000;
/** So lange bleibt eine beendete oder nie fertig gewordene Verbindung stehen (laenger als jedes Protokoll). */
const KEEP_MS = 100 * DAY;

export async function purgeMcp(now: Date = new Date()): Promise<number> {
  // Eingeloeste Codes und Token bleiben einen Tag laenger, damit eine Wiederholung noch auffaellt.
  const codes = await dbInternal.mcpAuthCode.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - DAY) } } });
  const tokens = await dbInternal.mcpToken.deleteMany({ where: { expiresAt: { lt: now } } });
  const old = new Date(now.getTime() - KEEP_MS);
  const connections = await dbInternal.mcpConnection.deleteMany({
    where: { createdAt: { lt: old }, tokens: { none: {} }, OR: [{ revokedAt: { lt: old } }, { revokedAt: null, lastUsedAt: null }, { revokedAt: null, lastUsedAt: { lt: old } }] },
  });
  return codes.count + tokens.count + connections.count;
}
