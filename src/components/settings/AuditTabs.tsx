"use client";

import { useGrant } from "@/components/auth/RoleProvider";
import { TabLinks, type TabLink } from "@/components/ui/TabLinks";
import { canAccess } from "@/lib/auth/access-routes";

const BASE = "/einstellungen/pruefung";

const TABS = [
  { key: "uebersicht", label: "Übersicht", href: BASE },
  { key: "protokoll", label: "Änderungsprotokoll", href: `${BASE}/protokoll` },
  { key: "verfahren", label: "Verfahrensdokumentation", href: `${BASE}/verfahrensdokumentation` },
  { key: "export", label: "Daten für die Prüfung", href: `${BASE}/export` },
] as const satisfies readonly TabLink[];

export type AuditTabKey = (typeof TABS)[number]["key"];

/** Reiter des Bereichs „Prüfung“ (GoBD): Stand, Protokoll, Verfahrensdokumentation, Datenüberlassung. Der Prüfzugang sieht nur, was er öffnen darf. */
export function AuditTabs({ active }: { active: AuditTabKey }) {
  const grant = useGrant();
  return <TabLinks tabs={TABS.filter((t) => canAccess(grant, t.href))} active={active} label="Prüfung" />;
}
