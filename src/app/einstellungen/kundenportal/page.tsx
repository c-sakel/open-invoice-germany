import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { loadPortalSettings } from "@/domain/portal/settings";
import { PortalSettingsForm } from "@/components/settings/PortalSettingsForm";

export const dynamic = "force-dynamic";

export default async function PortalSettingsPage() {
  const org = await getActiveOrg();
  const settings = await loadPortalSettings(org.id);
  return (
    <div className="space-y-6">
      <SettingsTabs active="kundenportal" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Kundenportal</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        Über einen persönlichen Link sieht dein Kunde seine Rechnungen, Angebote und Mahnungen, ohne Anmeldung. Den Link erzeugst du
        beim Kunden unter „Kundenportal“.
      </p>
      <PortalSettingsForm initial={settings} />
    </div>
  );
}
