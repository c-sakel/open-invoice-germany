import { TabLinks } from "@/components/ui/TabLinks";

export type BriefpapierTab = "briefpapier" | "layouts" | "designer" | "druckoptionen";

const TABS: { tab: BriefpapierTab; label: string; href: string }[] = [
  { tab: "briefpapier", label: "Briefpapier", href: "/einstellungen/briefpapier?tab=briefpapier" },
  { tab: "layouts", label: "Layouts", href: "/einstellungen/briefpapier?tab=layouts" },
  { tab: "designer", label: "Designer", href: "/einstellungen/briefpapier/designer" },
  { tab: "druckoptionen", label: "Druckoptionen", href: "/einstellungen/briefpapier?tab=druckoptionen" },
];

/**
 * Reiter INNERHALB der Briefpapier-Seite (Phase 11b, Task 7): Briefpapier (Logo/Farbe/
 * Fußzeile), Layouts (Galerie mit Live-Vorschau, Layout je Belegtyp) und Druckoptionen
 * (globale Schalter, vormals eigene Seite `/einstellungen/druckoptionen`, die jetzt hierher
 * umleitet). Reine `?tab=`-Links, kein eigener Client-State — die Seite selbst entscheidet
 * server-seitig anhand von `searchParams.tab`, welches Formular gerendert wird.
 */
export function BriefpapierTabs({ active }: { active: BriefpapierTab }) {
  return <TabLinks label="Briefpapier" active={active} tabs={TABS.map((t) => ({ key: t.tab, label: t.label, href: t.href }))} />;
}
