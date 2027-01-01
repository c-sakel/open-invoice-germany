import Link from "next/link";
import { CostCenterManager } from "@/components/cost-center/CostCenterManager";
import { PageHeader } from "@/components/PageHeader";
import { SettingsTabs } from "@/components/SettingsTabs";
import { listCostCenters } from "@/domain/cost-center/manage";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

export default async function KostenstellenSettingsPage() {
  const org = await getActiveOrg();
  return (
    <div className="space-y-6">
      <SettingsTabs active="kostenstellen" />
      <PageHeader title="Kostenstellen" subtitle="Ordne Einnahmen und Ausgaben einem Bereich zu, zum Beispiel Werkstatt, Laden oder einem Projekt." />
      <CostCenterManager rows={await listCostCenters(org.id)} />
      <p className="text-sm text-ink-muted">
        Sobald es eine Kostenstelle gibt, kannst du sie an Belegen, Rechnungen und Einnahmen wählen. Was jeder Bereich bringt und kostet, steht unter{" "}
        <Link href="/buchhaltung/kostenstellen" className="font-medium text-pen hover:underline">Auswertungen, Kostenstellen</Link>. Beim DATEV-Export steht die Nummer im Feld KOST1, ohne Nummer der Name.
      </p>
    </div>
  );
}
