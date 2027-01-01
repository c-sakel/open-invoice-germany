import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyBlock } from "@/components/api-keys/CopyBlock";
import { SettingsTabs } from "@/components/SettingsTabs";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { Chip, dateTime } from "@/components/users/user-ui";
import { ResendButton, WebhookPanel } from "@/components/webhooks/WebhookPanel";
import { NotFoundError } from "@/domain/errors";
import { listWebhookDeliveries } from "@/domain/webhook/actions";
import { buildDeliveryBody } from "@/domain/webhook/deliver";
import { getWebhookEndpoint } from "@/domain/webhook/endpoints";
import { getActiveOrg } from "@/lib/org";
import { DELIVERY_STATES, webhookEventLabel } from "@/lib/webhook-labels";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const FILTERS = [
  { key: "", label: "Alle" },
  { key: "FAILED", label: "Neuer Versuch folgt" },
  { key: "DEAD", label: "Aufgegeben" },
  { key: "DELIVERED", label: "Zugestellt" },
] as const;

/** Ein Webhook mit seinen Zustellungen: was gesendet wurde, was zurueckkam, noch einmal senden. */
export default async function WebhookPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string; page?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const status = FILTERS.find((f) => f.key && f.key === sp.status)?.key;
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(sp.page)) || 1));
  const org = await getActiveOrg();
  const endpoint = await getWebhookEndpoint(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) return null;
    throw e;
  });
  if (!endpoint) notFound();
  const { rows, total } = await listWebhookDeliveries(org.id, id, { ...(status ? { status: status as "DEAD" } : {}), limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  const base = `/einstellungen/api/webhooks/${id}`;
  const pageHref = (n: number) => `${base}?${new URLSearchParams({ ...(status ? { status } : {}), page: String(n) })}`;

  return (
    <div className="space-y-5">
      <SettingsTabs active="api" />
      <div className="space-y-2">
        <Link href="/einstellungen/api/webhooks" className="text-sm text-ink-muted hover:text-ink">
          ← Webhooks
        </Link>
        <h1 className="break-all text-xl font-bold leading-snug tracking-tight text-ink">{endpoint.url}</h1>
        {endpoint.active ? <Chip tone="good">Aktiv</Chip> : <Chip tone="plain">Pausiert</Chip>}
      </div>
      <WebhookPanel id={endpoint.id} url={endpoint.url} events={endpoint.events} active={endpoint.active} />
      <Card title="Zustellungen">
        <div className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <Link key={f.key} href={f.key ? `${base}?status=${f.key}` : base} aria-current={(status ?? "") === f.key ? "true" : undefined} className={chipClass((status ?? "") === f.key)}>
              {f.label}
            </Link>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-ink-muted">{status ? "Keine Zustellung mit diesem Stand." : "Noch nichts zugestellt. Mit „Test senden“ prüfst du die Verbindung."}</p>
        ) : (
          <div className="divide-y divide-rule">
            {rows.map((d) => {
              const state = DELIVERY_STATES[d.status] ?? { label: d.status, tone: "plain" as const };
              return (
                <details key={d.id} className="group">
                  <summary className="flex min-h-12 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                    <span aria-hidden="true" className="text-ink-muted transition-transform group-open:rotate-90">›</span>
                    <span className="font-medium text-ink">{webhookEventLabel(d.event)}</span>
                    <Chip tone={state.tone}>{state.label}</Chip>
                    <span className="ml-auto text-ink-muted tabular-nums">{dateTime(d.createdAt.toISOString())}</span>
                  </summary>
                  <div className="space-y-3 pb-4">
                    <p className="text-sm text-ink-soft">
                      {d.attempts === 0 ? "Nicht gesendet" : d.attempts === 1 ? "1 Versuch" : `${d.attempts} Versuche`}
                      {d.responseCode ? `, Antwort ${d.responseCode}` : ""}
                      {d.replayOfId ? ", von Hand noch einmal gesendet" : ""}
                      {d.status === "FAILED" ? `, nächster Versuch ${dateTime(d.nextAttemptAt.toISOString())}` : ""}
                    </p>
                    {d.lastError && <p className="text-sm text-stamp [overflow-wrap:anywhere]">{d.lastError}</p>}
                    <CopyBlock label="Gesendet" text={JSON.stringify(JSON.parse(buildDeliveryBody(d)), null, 2)} />
                    {d.responseBody && <CopyBlock label="Antwort" text={d.responseBody} />}
                    <ResendButton endpointId={id} deliveryId={d.id} />
                  </div>
                </details>
              );
            })}
          </div>
        )}
        {total > PAGE_SIZE && (
          <nav aria-label="Seiten" className="mt-4 flex items-center justify-between gap-3 text-sm">
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className={buttonClass("secondary", "sm")}>
                Neuere
              </Link>
            ) : (
              <span />
            )}
            <span className="text-ink-muted">{`Seite ${page} von ${Math.ceil(total / PAGE_SIZE)}`}</span>
            {page * PAGE_SIZE < total ? (
              <Link href={pageHref(page + 1)} className={buttonClass("secondary", "sm")}>
                Ältere
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </Card>
    </div>
  );
}
