import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { listPlugins } from "@/domain/plugin/settings";

export const dynamic = "force-dynamic";

export default async function PluginsPage() {
  const org = await getActiveOrg();
  const plugins = await listPlugins(org.id);
  return (
    <div className="space-y-6">
      <SettingsTabs active="plugins" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Plugins</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        Plugins holen Rechnungen direkt bei Anbietern ab oder leiten Belege weiter. Jedes Plugin ist standardmäßig ausgeschaltet. Gebucht oder bezahlt wird dabei nichts.
      </p>
      <p className="max-w-3xl text-sm text-ink-soft">
        Du möchtest Bestellungen aus WooCommerce, Shopify, Shopware oder Amazon übernehmen? Das geht unter <Link href="/shops" className="font-medium text-pen hover:underline">Onlineshops</Link>.
      </p>
      <ul className="grid max-w-4xl gap-4 sm:grid-cols-2">
        {plugins.map((p) => (
          <li key={p.id} className="flex flex-col gap-3 card p-5 text-sm">
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-semibold text-ink">{p.name}</h2>
              <span className={`rounded px-2 py-0.5 text-xs font-medium ${p.enabled ? "bg-ledger-tint/12 text-ledger" : "bg-paper text-ink-muted"}`}>{p.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
            </div>
            <p className="flex-1 text-ink-soft">{p.summary}</p>
            {p.enabled && p.lastRunOk === false ? <p className="text-xs text-red-900">Der letzte Lauf ist fehlgeschlagen.</p> : null}
            <Link href={`/einstellungen/plugins/${p.id}`} className="font-medium underline">
              {p.configured ? "Einstellungen" : "Einrichten"}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
