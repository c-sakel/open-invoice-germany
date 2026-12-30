import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { listSnapshots } from "@/domain/accounting/report/snapshot";
import { reportHeaderTexts } from "@/domain/accounting/report/common";
import { GateNotice } from "@/components/accounting/report/GateNotice";
import { ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { loadReportContext } from "@/components/accounting/report/report-page";
import { REPORT_KIND_LABEL, periodLabel } from "@/components/accounting/report/report-ui";
import { berlinDateKey } from "@/lib/berlin-time";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen";

const CARDS = [
  { href: `${BASE}/euer`, title: "Anlage EÜR", text: "Betriebseinnahmen und -ausgaben je Zeile des Vordrucks mit Aufriss je Buchung." },
  { href: `${BASE}/umsatzsteuer`, title: "Umsatzsteuer-Voranmeldung", text: "Werte je Zeile und Kennzahl, Fälligkeit, Sondervorauszahlung." },
  { href: `${BASE}/zm`, title: "Zusammenfassende Meldung", text: "Je USt-IdNr. und Art mit CSV für das Portal." },
  { href: `${BASE}/kurzauswertung`, title: "Kurzauswertung", text: "Einnahmen und Ausgaben je Kategorie und Monat mit Vorjahr." },
  { href: `${BASE}/salden`, title: "Summen und Salden", text: "Vortrag, Soll, Haben und Saldo je Konto, dazu der Journal-Export für die Kanzlei." },
  { href: `${BASE}/zehn-tage`, title: "10-Tage-Regel", text: "Zahlungen um den Jahreswechsel dem Jahr der Fälligkeit zuordnen." },
] as const;

export default async function ReportsOverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const ctx = await loadReportContext(org.id, await searchParams);
  const header = reportHeaderTexts(false);
  const snapshots = ctx.enabled ? await listSnapshots(org.id, { year: ctx.year }) : [];

  return (
    <div className="space-y-6">
      <ReportNav current={BASE} year={ctx.year} />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      <ReportHeader title="Auswertungen" disclaimer={header.disclaimer} partialWarning={header.partialWarning} meta={`Berichtsjahr ${ctx.year}`} complete notices={[]} />
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {ctx.enabled && (
        <>
          <ul className="grid gap-3 md:grid-cols-2">
            {CARDS.map((c) => (
              <li key={c.href} className="rounded-[var(--radius-card)] bg-sheet px-4 py-3 shadow-[var(--shadow-card)] print:shadow-none">
                <Link href={`${c.href}?year=${ctx.year}`} className="font-medium text-pen hover:underline">
                  {c.title}
                </Link>
                <p className="mt-1 text-sm text-ink-soft">{c.text}</p>
              </li>
            ))}
          </ul>
          <section aria-labelledby="snaps">
            <h2 id="snaps" className="mb-2 text-base font-semibold">
              Als übermittelt markierte Meldungen
            </h2>
            {snapshots.length === 0 ? (
              <p className="text-sm text-ink-muted">Für dieses Jahr ist noch keine Meldung markiert.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {snapshots.map((s) => (
                  <li key={s.id} data-snapshot={s.id}>
                    {`${REPORT_KIND_LABEL[s.kind]}${s.kind === "USTVA" || s.kind === "ZM" ? ` ${periodLabel(s.periodKey)}` : ""} · markiert am ${dayLabel(berlinDateKey(new Date(s.createdAt)))}${s.corrected ? " · Berichtigung" : ""}${s.partial ? " · unvollständig" : ""}`}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
