import { headers } from "next/headers";
import { ApiHead } from "@/components/api-keys/ApiHead";
import { KeysBoard } from "@/components/api-keys/KeysBoard";
import { listApiKeys } from "@/domain/api-key/list";
import { berlinDateKey } from "@/lib/berlin-time";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** API & Verbindungen, Reiter "Schlüssel". Nur fuer Inhaber (src/lib/auth/access-routes.ts), wie alle Reiter. */
export default async function ApiKeysPage() {
  const org = await getActiveOrg();
  const { rows } = await listApiKeys(org.id, { limit: 1000, offset: 0 });
  const replaced = new Set(rows.map((k) => k.replacesId));
  const now = new Date();
  return (
    <div className="space-y-5">
      <ApiHead active="schluessel" />
      <KeysBoard
        keys={rows.map(({ replacesId: _, ...k }) => ({
          ...k,
          lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
          expiresAt: k.expiresAt?.toISOString() ?? null,
          revokedAt: k.revokedAt?.toISOString() ?? null,
          createdAt: k.createdAt.toISOString(),
          replaced: replaced.has(k.id),
        }))}
        today={berlinDateKey(now)}
        now={now.getTime()}
        ownIp={clientIpFromHeaders(await headers())}
      />
    </div>
  );
}
