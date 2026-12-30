import Link from "next/link";

const ITEMS = [
  { href: "/buchhaltung/auswertungen", label: "Übersicht" },
  { href: "/buchhaltung/auswertungen/euer", label: "EÜR" },
  { href: "/buchhaltung/auswertungen/umsatzsteuer", label: "Umsatzsteuer" },
  { href: "/buchhaltung/auswertungen/zm", label: "ZM" },
  { href: "/buchhaltung/auswertungen/kurzauswertung", label: "Kurzauswertung" },
  { href: "/buchhaltung/auswertungen/salden", label: "Summen und Salden" },
  { href: "/buchhaltung/auswertungen/zehn-tage", label: "10-Tage-Regel" },
] as const;

/** Unterpunkte der Auswertungen (das Berichtsjahr bleibt erhalten). */
export function ReportNav({ current, year }: { current: string; year: number }) {
  return (
    <nav aria-label="Auswertungen" className="flex flex-wrap gap-x-4 gap-y-1 border-b border-rule pb-2 text-sm print:hidden">
      {ITEMS.map((i) => (
        <Link key={i.href} href={`${i.href}?year=${year}`} aria-current={i.href === current ? "page" : undefined} className={i.href === current ? "font-semibold text-ink" : "text-pen hover:underline"}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
