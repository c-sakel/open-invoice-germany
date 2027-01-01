import { ApiHead } from "@/components/api-keys/ApiHead";
import { AssistantBoard } from "@/components/mcp/AssistantBoard";
import { listConnections } from "@/domain/mcp/connections";
import { isMcpEnabled } from "@/domain/mcp/settings";
import { isLoopbackHost, mcpUrls } from "@/domain/mcp/urls";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** API & Verbindungen, Reiter "KI-Assistent". Nur fuer Inhaber (src/lib/auth/access-routes.ts). */
export default async function AssistantPage() {
  const org = await getActiveOrg();
  const [enabled, connections] = await Promise.all([isMcpEnabled(org.id), listConnections(org.id)]);
  const urls = mcpUrls();
  return (
    <div className="space-y-5">
      <ApiHead active="assistent" />
      <AssistantBoard
        enabled={enabled}
        address={urls?.resource ?? null}
        local={urls !== null && isLoopbackHost(new URL(urls.resource).hostname)}
        connections={connections.map((c) => ({ ...c, createdAt: c.createdAt.toISOString(), lastUsedAt: c.lastUsedAt?.toISOString() ?? null }))}
      />
    </div>
  );
}
