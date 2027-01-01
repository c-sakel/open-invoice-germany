import { PageHeader } from "@/components/PageHeader";
import { SettingsTabs } from "@/components/SettingsTabs";
import { TabLinks } from "@/components/ui/TabLinks";

const TABS = [
  { key: "schluessel", label: "Schlüssel", href: "/einstellungen/api" },
  { key: "protokoll", label: "Protokoll", href: "/einstellungen/api/protokoll" },
  { key: "doku", label: "Dokumentation", href: "/einstellungen/api/doku" },
  { key: "webhooks", label: "Webhooks", href: "/einstellungen/api/webhooks" },
  { key: "assistent", label: "KI-Assistent", href: "/einstellungen/api/assistent" },
] as const;
type ApiTab = (typeof TABS)[number]["key"];

const HINTS: Record<ApiTab, string> = {
  schluessel: "Ein Schlüssel lässt ein anderes Programm auf deine Daten zugreifen, zum Beispiel deinen Shop oder deine Zeiterfassung. Du legst fest, was es darf.",
  protokoll: "Hier siehst du, welches Programm wann was abgerufen oder geändert hat.",
  doku: "Alle Adressen der Schnittstelle zum Nachschlagen und Ausprobieren. Für dich oder die Person, die dein Programm anbindet.",
  webhooks: "Ein Webhook sagt einem anderen Programm sofort Bescheid, wenn hier etwas passiert, zum Beispiel wenn eine Rechnung bezahlt ist.",
  assistent: "Verbinde Claude oder ChatGPT mit deinen Rechnungen und frag in normaler Sprache, zum Beispiel: Welche Rechnungen sind überfällig?",
};

/** Kopf der Seite "API & Verbindungen": ein Menuepunkt, fuenf Reiter. */
export function ApiHead({ active }: { active: ApiTab }) {
  return (
    <div className="space-y-4">
      <SettingsTabs active="api" />
      <PageHeader title="API & Verbindungen" subtitle={HINTS[active]} />
      <TabLinks tabs={TABS} active={active} label="API & Verbindungen" />
    </div>
  );
}
