import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { loadExtractionViewCore } from "@/components/extraction/extraction-actions-core";
import { ExtractionSettingsForm } from "@/components/extraction/ExtractionSettingsForm";

export const dynamic = "force-dynamic";

export default async function ExtractionSettingsPage() {
  const org = await getActiveOrg();
  const view = await loadExtractionViewCore(org.id);
  return (
    <div className="space-y-6">
      <SettingsTabs active="auslesen" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Belege auslesen</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        Optional: ein Auslesedienst schlägt Felder aus Belegen vor. Die Vorschläge werden nie ungeprüft übernommen. Die Auslesung ist standardmäßig ausgeschaltet.
      </p>
      <ExtractionSettingsForm initial={view} />
    </div>
  );
}
