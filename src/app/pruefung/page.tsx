import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { procedureDocSource } from "@/domain/audit/procedure-docs";
import { accessUntilOf } from "@/domain/auth/users";
import { yearSpan } from "@/components/users/user-ui";
import { canAccess } from "@/lib/auth/access-routes";
import { getAccessViewer } from "@/lib/auth/viewer-access";
import { dbInternal } from "@/lib/db";
import { formatIsoDayDe } from "@/lib/iso-day";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const AREAS: readonly { title: string; links: readonly { href: string; label: string; text: string }[] }[] = [
  {
    title: "Belege",
    links: [
      { href: "/rechnungen", label: "Rechnungen", text: "Ausgestellte Rechnungen, Gutschriften und Korrekturen mit PDF und XML" },
      { href: "/dokumente", label: "Angebote und Aufträge", text: "Angebote, Auftragsbestätigungen und Proforma-Rechnungen" },
      { href: "/lieferscheine", label: "Lieferscheine", text: "Mit PDF" },
      { href: "/einnahmen", label: "Andere Einnahmen", text: "Einnahmen ohne eigene Rechnung" },
      { href: "/eingang", label: "Eingangsbelege", text: "Rechnungen und Quittungen von Lieferanten im Original" },
      { href: "/buchhaltung/fahrten", label: "Fahrten und Reisen", text: "Kilometer und Verpflegung" },
      { href: "/bankabgleich", label: "Bank", text: "Kontoumsätze mit Zuordnung" },
      { href: "/buchhaltung/kasse", label: "Kassenbuch", text: "Einträge und Zählungen" },
    ],
  },
  {
    title: "Buchhaltung und Auswertungen",
    links: [
      { href: "/buchhaltung/journal", label: "Journal", text: "Alle Buchungen mit Beleg" },
      { href: "/buchhaltung/auswertungen/salden", label: "Summen und Salden", text: "Je Konto und Monat" },
      { href: "/buchhaltung/auswertungen/kontenblatt", label: "Kontenblatt", text: "Ein Konto mit allen Buchungen" },
      { href: "/buchhaltung/umsatzsteuer", label: "Umsatzsteuer", text: "Voranmeldungen mit Herkunft der Zahlen" },
      { href: "/buchhaltung/auswertungen/euer", label: "Gewinn (EÜR)", text: "Einnahmenüberschussrechnung" },
      { href: "/buchhaltung/anlagen", label: "Anlagen", text: "Anlagegüter und Abschreibung" },
      { href: "/buchhaltung/auswertungen", label: "Alle Auswertungen", text: "Übersicht mit weiteren Berichten" },
    ],
  },
  {
    title: "Nachweise",
    links: [{ href: "/einstellungen/pruefung/protokoll", label: "Änderungsprotokoll", text: "Wer wann was geändert hat" }],
  },
];

/** Startseite des Pruefzugangs: was geprueft werden kann, mit direktem Weg. Der Zeitraum gilt im Proxy, hier wird er nur genannt. */
export default async function AuditorHomePage() {
  const viewer = await getAccessViewer();
  // Inhaber richten den Zugang ein, die Startseite selbst ist nur fuer Pruefer.
  if (!viewer?.auditYears) redirect("/einstellungen/pruefung/export");
  const org = await getActiveOrg();
  const [docs, user] = await Promise.all([procedureDocSource(org.id), dbInternal.user.findUnique({ where: { id: viewer.id }, select: { accessExpiresAt: true } })]);
  const until = accessUntilOf(user?.accessExpiresAt ?? null);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Betriebsprüfung"
        subtitle={
          <>
            {org.legalName}. Jahre {yearSpan(viewer.auditYears.from, viewer.auditYears.to)}
            {until && `, Zugang bis ${formatIsoDayDe(until)}`}.
          </>
        }
      />
      <p className="max-w-3xl text-sm text-ink-soft">
        Dieser Zugang zeigt nur an, er kann nichts ändern. Listen und Auswertungen sind auf die Jahre der Prüfung begrenzt. Kunden, Produkte und Anlagen zeigen den heutigen Stand. Jede geöffnete Seite wird festgehalten. Der Zugang ist für den Arbeitsplatz im Betrieb gedacht, nicht für den Zugriff von außen.
      </p>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {AREAS.map((area) => {
          const links = area.links.filter((l) => canAccess(viewer, l.href));
          if (links.length === 0 && area.title !== "Nachweise") return null;
          return (
            <Card key={area.title} title={area.title}>
              <ul className="-my-1 divide-y divide-rule">
                {links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} className="group block py-2.5">
                      <span className="block text-[0.9375rem] font-medium text-pen group-hover:underline">{l.label}</span>
                      <span className="block text-sm text-ink-muted">{l.text}</span>
                    </Link>
                  </li>
                ))}
                {area.title === "Nachweise" &&
                  docs.map((d) => (
                    <li key={d.version}>
                      <a href={`/api/settings/procedure-doc/${d.version}`} target="_blank" rel="noopener" className="group block py-2.5">
                        <span className="block text-[0.9375rem] font-medium text-pen group-hover:underline">Verfahrensdokumentation, Fassung {d.version}</span>
                        <span className="block text-sm text-ink-muted">Freigegeben am {new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" }).format(d.approvedAt)}</span>
                      </a>
                    </li>
                  ))}
              </ul>
              {area.title === "Nachweise" && docs.length === 0 && <p className="text-sm text-ink-muted">Es gibt noch keine freigegebene Verfahrensdokumentation.</p>}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
