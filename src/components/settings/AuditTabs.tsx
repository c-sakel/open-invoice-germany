import { TabLinks, type TabLink } from "@/components/ui/TabLinks";

const BASE = "/einstellungen/pruefung";

const TABS = [
  { key: "uebersicht", label: "Übersicht", href: BASE },
  { key: "protokoll", label: "Änderungsprotokoll", href: `${BASE}/protokoll` },
  { key: "verfahren", label: "Verfahrensdokumentation", href: `${BASE}/verfahrensdokumentation` },
  { key: "export", label: "Daten für die Prüfung", href: `${BASE}/export` },
] as const satisfies readonly TabLink[];

export type AuditTabKey = (typeof TABS)[number]["key"];

/** Reiter des Bereichs „Prüfung“ (GoBD): Stand, Protokoll, Verfahrensdokumentation, Datenüberlassung. */
export function AuditTabs({ active }: { active: AuditTabKey }) {
  return <TabLinks tabs={TABS} active={active} label="Prüfung" />;
}
