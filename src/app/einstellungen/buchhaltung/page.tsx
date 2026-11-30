import { getActiveOrg } from "@/lib/org";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { SettingsTabs } from "@/components/SettingsTabs";
import { loadAccountingViewCore } from "@/components/accounting/accounting-actions-core";
import { SetupWizard } from "@/components/accounting/SetupWizard";
import { AccountingSettingsPanel } from "@/components/accounting/AccountingSettingsPanel";

export const dynamic = "force-dynamic";

export default async function AccountingSettingsPage() {
  const org = await getActiveOrg();
  const view = await loadAccountingViewCore(org.id);
  const now = new Date();
  return (
    <div className="space-y-6">
      <SettingsTabs active="buchhaltung" />
      <h1 className="text-2xl font-bold tracking-tight">Buchhaltung</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        Vorerfassung der Buchungen aus Rechnungen und Zahlungen. Die Buchhaltung ist standardmäßig ausgeschaltet; Einrichtung und Einschalten sind getrennte Schritte.
      </p>
      {view.setUp ? (
        <AccountingSettingsPanel initial={view} />
      ) : (
        <SetupWizard datevChart={view.datevChart} currentYear={berlinYear(now)} today={berlinDateKey(now)} />
      )}
    </div>
  );
}
