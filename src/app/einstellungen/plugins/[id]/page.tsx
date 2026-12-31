import Link from "next/link";
import { notFound } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { findPlugin } from "@/lib/plugin/registry";
import { getPlugin, listPluginDocuments } from "@/domain/plugin/settings";
import { PLUGIN_CALLBACK_PATH, pluginOrigin } from "@/domain/plugin/connect";
import { formatReceivedAt } from "@/components/incoming/incoming-ui";
import { toPluginClientView } from "@/components/plugins/plugin-actions-core";
import { documentStatusLabel, pluginErrorText } from "@/components/plugins/plugin-ui";
import { PluginSettingsForm } from "@/components/plugins/PluginSettingsForm";
import { PushPluginPanel } from "@/components/plugins/PushPluginPanel";

export const dynamic = "force-dynamic";

/** Kalendertage liegen auf Mitternacht UTC und haben keine Uhrzeit. */
function documentDateText(d: Date): string {
  const iso = d.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10).split("-").reverse().join(".") : formatReceivedAt(iso);
}

export default async function PluginPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ verbunden?: string | string[]; fehler?: string | string[] }> }) {
  const { id } = await params;
  const plugin = findPlugin(id);
  if (!plugin) notFound();
  const query = await searchParams;
  const org = await getActiveOrg();
  const [view, documents] = await Promise.all([getPlugin(org.id, plugin.id), listPluginDocuments(org.id, plugin.id)]);
  const origin = pluginOrigin();
  const steps = plugin.setupSteps.map((s) => s.replace("{origin}", origin ?? "https://…").replace("{redirectUri}", `${origin ?? "https://…"}${PLUGIN_CALLBACK_PATH}`));
  const fields = plugin.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, maxLength: f.maxLength, options: f.options ? [...f.options] : [], help: f.help ?? null }));
  return (
    <div className="space-y-6">
      <SettingsTabs active="plugins" />
      <div className="space-y-1">
        <Link href="/einstellungen/plugins" className="text-sm underline">
          Alle Plugins
        </Link>
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{plugin.name}</h1>
      </div>
      <p className="max-w-3xl text-sm text-ink-soft">{plugin.summary}</p>
      {typeof query.fehler === "string" ? (
        <p role="alert" className="max-w-3xl rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          {pluginErrorText(query.fehler)}
        </p>
      ) : null}
      {query.verbunden === "1" && view.connected ? (
        <p role="status" className="max-w-3xl text-sm text-ledger">
          Das Konto ist verbunden. Der Abruf kann jetzt eingeschaltet werden.
        </p>
      ) : null}
      {origin === null && plugin.kind === "SOURCE" && plugin.oauth ? (
        <p role="alert" className="max-w-3xl rounded-md border border-seal/30 bg-seal/10 p-3 text-sm text-ink">
          {pluginErrorText("BASE_URL_MISSING")}
        </p>
      ) : null}
      <section className="max-w-3xl space-y-2 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="font-semibold text-ink">Einrichtung</h2>
        <ol className="list-decimal space-y-1 pl-5 text-ink-soft [overflow-wrap:anywhere]">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <a href={plugin.docsUrl} target="_blank" rel="noopener noreferrer" className="underline">
          {plugin.kind === "PUSH" ? "Bestellungen beim Anbieter öffnen" : "Dokumentation des Anbieters"}
        </a>
      </section>
      {plugin.kind === "PUSH" ? (
        <PushPluginPanel view={toPluginClientView(view)} notice={plugin.notice} />
      ) : (
        <PluginSettingsForm initial={toPluginClientView(view)} fields={fields} sinceLabel={plugin.sinceLabel} sinceHelp={plugin.sinceHelp} />
      )}
      <section className="max-w-3xl space-y-3 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="font-semibold text-ink">{plugin.kind === "SOURCE" ? "Abgerufene Belege" : plugin.kind === "PUSH" ? "Übertragene Belege" : "Weitergeleitete Belege"}</h2>
        {documents.length === 0 ? (
          <p className="text-ink-muted">Noch keine Belege.</p>
        ) : (
          <ul className="divide-y divide-rule">
            {documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {d.documentDate ? `${documentDateText(d.documentDate)} · ` : ""}
                  {d.label ?? "Beleg"}
                </span>
                <span className="text-ink-soft">
                  {documentStatusLabel(d.status)}
                  {d.reason ? `: ${pluginErrorText(d.reason)}` : ""}
                  {d.incomingInvoiceId ? (
                    <Link href={`/eingang/${d.incomingInvoiceId}`} className="ml-2 underline">
                      Zum Beleg
                    </Link>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
