import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { NotificationSettingsForm } from "@/components/settings/NotificationSettingsForm";
import { ALL_NOTIFICATION_TYPES, isMandatoryNotificationType, loadNotificationSettings, NOTIFICATION_TYPES } from "@/domain/notifications/settings";

export const dynamic = "force-dynamic";

export default async function BenachrichtigungenEinstellungenPage() {
  const org = await getActiveOrg();
  const settings = await loadNotificationSettings(org.id);

  return (
    <div className="space-y-6">
      <SettingsTabs active="benachrichtigungen" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Benachrichtigungen</h1>
      <p className="text-sm text-ink-soft">
        Steuert, welche Ereignisse In-App-Benachrichtigungen erzeugen (Glocke oben rechts, „/benachrichtigungen“). Der Scheduler-Job „notifications“ prüft dies bei jedem Lauf (siehe Einstellungen →
        Automatisierung).
      </p>
      <NotificationSettingsForm allTypes={Object.entries(NOTIFICATION_TYPES)} mandatoryTypes={ALL_NOTIFICATION_TYPES.filter(isMandatoryNotificationType)} initial={{ enabledTypes: settings.enabledTypes, emailDigest: settings.emailDigest, alarmEmail: settings.alarmEmail }} />
    </div>
  );
}
