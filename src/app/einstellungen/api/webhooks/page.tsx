import { ApiHead } from "@/components/api-keys/ApiHead";
import { WebhooksBoard } from "@/components/webhooks/WebhooksBoard";
import { lastDeliveries } from "@/domain/webhook/actions";
import { listWebhookEndpoints } from "@/domain/webhook/endpoints";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

export default async function WebhooksPage() {
  const org = await getActiveOrg();
  const { rows } = await listWebhookEndpoints(org.id);
  const last = await lastDeliveries(org.id, rows.map((w) => w.id));
  return (
    <div className="space-y-5">
      <ApiHead active="webhooks" />
      <WebhooksBoard rows={rows.map(({ id, url, events, active }) => ({ id, url, events, active, last: last.get(id) ?? null }))} />
    </div>
  );
}
