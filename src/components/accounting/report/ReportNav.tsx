import { TabLinks } from "@/components/ui/TabLinks";

const ITEMS = [
  { href: "/buchhaltung/auswertungen", label: "Übersicht" },
  { href: "/buchhaltung/auswertungen/euer", label: "EÜR" },
  { href: "/buchhaltung/auswertungen/umsatzsteuer", label: "Umsatzsteuer" },
  { href: "/buchhaltung/auswertungen/zm", label: "Zusammenfassende Meldung" },
  { href: "/buchhaltung/auswertungen/kurzauswertung", label: "Kurzauswertung" },
  { href: "/buchhaltung/auswertungen/salden", label: "Summen und Salden" },
  { href: "/buchhaltung/auswertungen/zehn-tage", label: "10-Tage-Regel" },
] as const;

/** Unterpunkte der Auswertungen (das Berichtsjahr bleibt erhalten). */
export function ReportNav({ current, year }: { current: string; year: number }) {
  return <TabLinks label="Auswertungen" active={current} tabs={ITEMS.map((i) => ({ key: i.href, label: i.label, href: `${i.href}?year=${year}` }))} />;
}
