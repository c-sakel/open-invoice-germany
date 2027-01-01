import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate } from "@/components/accounting/asset/asset-core";
import { TravelBoard } from "@/components/travel/TravelBoard";
import { projectFilterOptions } from "@/domain/project/manage";
import { threeMonthHints } from "@/domain/travel/calc";
import { lastDrive, listTravelEntries, travelYears } from "@/domain/travel/entries";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

export default async function FahrtenPage({ searchParams }: { searchParams: Promise<{ jahr?: string; projekt?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const now = new Date();
  const { jahr, projekt } = await searchParams;
  const year = /^\d{4}$/.test(jahr ?? "") ? Number(jahr) : berlinYear(now);
  const gate = await loadAccountingGate(org.id);
  const [rows, before, last, years, projects] = await Promise.all([listTravelEntries(org.id, year), listTravelEntries(org.id, year - 1), lastDrive(org.id), travelYears(org.id, berlinYear(now)), projectFilterOptions(org.id)]);
  // Vorjahr mitlesen: die Drei-Monats-Frist laeuft ueber den Jahreswechsel.
  const hints = threeMonthHints([...before, ...rows].filter((r) => r.kind === "TRIP").map((r) => ({ id: r.id, place: r.toPlace, day: r.day, endDay: r.endDay })));

  return (
    <PageContainer width="form">
      <PageHeader title="Fahrten & Reisen" subtitle="Kilometergeld und Verpflegungspauschale für dich selbst" />
      <div className="space-y-5">
        {gate.state !== "ON" ? <AssetGateNotice gate={gate} /> : <TravelBoard rows={rows} last={last} hints={[...hints]} today={berlinDateKey(now)} home={org.city} projects={projects} projectId={projekt} />}
        {years.length > 1 && (
          <nav aria-label="Jahr" className="flex flex-wrap gap-1">
            {years.map((y) => (
              <AllowedLink
                key={y}
                href={`/buchhaltung/fahrten?jahr=${y}`}
                aria-current={y === year ? "page" : undefined}
                className={`inline-flex min-h-9 items-center rounded-full px-3 text-sm font-medium ${y === year ? "bg-pen-wash text-pen" : "text-ink-soft hover:bg-well"}`}
              >
                {y}
              </AllowedLink>
            ))}
          </nav>
        )}
        <details className="text-sm text-ink-soft">
          <summary className="min-h-11 cursor-pointer content-center font-medium text-pen">Was zählt, was nicht?</summary>
          <ul className="list-disc space-y-1 pl-5">
            <li>Nur für dich als Unternehmer, nicht für Mitarbeiter.</li>
            <li>Kilometergeld gibt es für private Fahrzeuge, nicht für den Firmenwagen. Wege zwischen Wohnung und eigenem Betrieb gehören nicht hierher.</li>
            <li>Verpflegung: am selben Tag mehr als 8 Stunden unterwegs, oder mit Übernachtung. Mehrere Tage heißt hier immer: auswärts übernachtet.</li>
            <li>Hotel, Bahn, Taxi und Parken buchst du mit dem Beleg unter „Belege“.</li>
            <li>Die Liste ist kein Fahrtenbuch für das Finanzamt.</li>
          </ul>
        </details>
      </div>
    </PageContainer>
  );
}
