/** Auflistung der API-Schluessel einer Organisation (Phase 10, Task 1) — ohne Token/Hash. */
import { dbInternal } from "@/lib/db";
import { parseRights, type AreaRights } from "@/lib/auth/areas";
import { parseIpList } from "@/lib/net/ip-allow";
import type { ApiKey } from "@/generated/prisma/client";
import type { ApiKeyScope } from "@/schemas";
import { NotFoundError } from "@/domain/errors";

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  /** Stufe je Bereich; `null` = alle Bereiche. */
  rights: AreaRights | null;
  /** Erlaubte Absenderadressen; `null` = von ueberall. */
  allowedIps: string[] | null;
  lastUsedIp: string | null;
  /** Vorgaenger, falls dieser Schluessel durch Erneuern entstanden ist. */
  replacesId: string | null;
}

export interface ListApiKeysResult {
  rows: ApiKeySummary[];
  total: number;
}

/** Nie Hash oder Token, nur was angezeigt werden darf. */
export function toApiKeySummary(r: ApiKey): ApiKeySummary {
  return {
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scopes: r.scopesJson.split(",").filter(Boolean) as ApiKeyScope[],
    lastUsedAt: r.lastUsedAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    createdAt: r.createdAt,
    rights: r.rightsJson === null ? null : parseRights(r.rightsJson),
    allowedIps: parseIpList(r.allowedIpsJson),
    lastUsedIp: r.lastUsedIp,
    replacesId: r.replacesId,
  };
}

/**
 * Fix-Welle (Nit 14): vorher lud diese Funktion ALLE Zeilen der Organisation und
 * paginierte erst danach in der Route (`.slice(offset, offset+limit)`) — bei vielen
 * Schluesseln unnoetiger Speicher-/Netzwerk-Overhead. `take`/`skip` + `count` (analog
 * src/domain/attachment/list.ts) laesst die Datenbank paginieren.
 */
export async function listApiKeys(orgId: string, opts: { limit: number; offset: number }): Promise<ListApiKeysResult> {
  const where = { orgId };
  const [total, rows] = await Promise.all([
    dbInternal.apiKey.count({ where }),
    dbInternal.apiKey.findMany({ where, orderBy: { createdAt: "desc" }, skip: opts.offset, take: opts.limit }),
  ]);
  return { rows: rows.map(toApiKeySummary), total };
}

export async function getApiKey(orgId: string, id: string): Promise<ApiKeySummary> {
  const row = await dbInternal.apiKey.findFirst({ where: { id, orgId } });
  if (!row) throw new NotFoundError("API-Schlüssel nicht gefunden.");
  return toApiKeySummary(row);
}
