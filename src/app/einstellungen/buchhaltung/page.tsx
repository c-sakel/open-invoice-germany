import { randomUUID } from "node:crypto";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { SettingsTabs } from "@/components/SettingsTabs";
import { loadAccountingViewCore } from "@/components/accounting/accounting-actions-core";
import { ZeroRateQuestions } from "@/components/accounting/ZeroRateQuestions";
import { openZeroRateQuestions } from "@/domain/accounting/zero-rate";
import { SetupWizard } from "@/components/accounting/SetupWizard";
import { AutoCloseCard } from "@/components/audit/AutoCloseCard";
import { AccountingSettingsPanel } from "@/components/accounting/AccountingSettingsPanel";
import { ReportSettingsPanel } from "@/components/accounting/ReportSettingsPanel";
import { AdvisorSettingsForm } from "@/components/accounting/report/AdvisorSettingsForm";
import { Card } from "@/components/ui/Card";
import { getAdvisorSettings, nextAutoSend } from "@/domain/accounting/report/advisor/settings";
import { OssSettingsCard } from "@/components/oss/OssSettingsCard";
import { getAutoClose } from "@/domain/accounting/auto-close";
import { loadOssConfig } from "@/domain/oss/config";
import { hasOssReturns } from "@/domain/oss/returns";
import { loadReportSettingsCore } from "@/components/accounting/asset/asset-core";

export const dynamic = "force-dynamic";

export default async function AccountingSettingsPage() {
  const org = await getActiveOrg();
  const [view, oss, ossLocked, advisor] = await Promise.all([loadAccountingViewCore(org.id), loadOssConfig(org.id), hasOssReturns(org.id), getAdvisorSettings(org.id)]);
  const ossDay = oss.since === null ? "" : berlinDateKey(oss.since);
  const now = new Date();
  // Meldeeinstellungen lesen (Vorschlag der Sondervorauszahlung) nur bei eingeschalteter Buchhaltung.
  const report = view.setUp && view.enabled ? await loadReportSettingsCore(org.id) : null;
  return (
    <div className="space-y-6">
      <SettingsTabs active="buchhaltung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Buchhaltung</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        Vorerfassung der Buchungen aus Rechnungen und Zahlungen. Die Buchhaltung ist standardmäßig ausgeschaltet; Einrichtung und Einschalten sind getrennte Schritte.
      </p>
      {view.setUp ? (
        <>
          <ZeroRateQuestions questions={await openZeroRateQuestions(org.id)} />
          <AccountingSettingsPanel initial={view} />
          {view.enabled && <AutoCloseCard enabled={await getAutoClose(org.id)} />}
          {report ? (
            <ReportSettingsPanel initial={report} enabled initialKey={randomUUID()} />
          ) : (
            <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
              Meldeeinstellungen (Umsatzsteuer je Jahr, Zusammenfassende Meldung) und der Kontenplan lassen sich bei eingeschalteter Buchhaltung ändern.
            </p>
          )}
        </>
      ) : (
        <SetupWizard datevChart={view.datevChart} currentYear={berlinYear(now)} today={berlinDateKey(now)} />
      )}
      <Card title="Auswertungen an die Steuerberatung" className="max-w-3xl">
        <AdvisorSettingsForm initial={{ email: advisor.email, kinds: advisor.kinds, includeCsv: advisor.includeCsv, autoEnabled: advisor.autoEnabled, autoDay: advisor.autoDay, next: nextAutoSend(advisor, now) }} />
      </Card>
      <OssSettingsCard key={`${ossDay}-${oss.defaultKind}`} since={ossDay} defaultKind={oss.defaultKind} locked={ossLocked} />
    </div>
  );
}
