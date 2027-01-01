import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { listCustomFieldDefinitions } from "@/domain/customer/custom-fields";
import { CustomFieldsEditor } from "@/components/customers/CustomFieldsEditor";

export const dynamic = "force-dynamic";

export default async function KundenfelderSettingsPage() {
  const org = await getActiveOrg();
  const definitions = await listCustomFieldDefinitions(org.id);

  return (
    <div className="space-y-6">
      <SettingsTabs active="kundenfelder" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Kundenfelder</h1>
      <p className="text-sm text-ink-soft">
        Eigene Felder je Kunde, zum Beispiel eine Vertragsnummer. In Textvorlagen setzt du sie mit <code>customField.&lt;Schlüssel&gt;</code> ein.
      </p>
      <CustomFieldsEditor
        initialDefinitions={definitions.map((d) => ({ ...d, type: d.type as "TEXT" | "NUMBER" | "DATE" | "BOOLEAN" | "SELECT" }))}
      />
    </div>
  );
}
