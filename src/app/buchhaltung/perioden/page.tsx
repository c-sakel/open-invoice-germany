import { AllowedLink } from "@/components/auth/AllowedLink";
import { getActiveOrg } from "@/lib/org";
import { berlinYear } from "@/lib/berlin-time";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listPeriods } from "@/domain/accounting/period";
import { PeriodTable } from "@/components/accounting/PeriodTable";
import { buttonClass } from "@/components/ui/Button";
import { ACCOUNTING_DISCLAIMER, toPeriodRowDto } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function PeriodsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const raw = Array.isArray(sp.year) ? sp.year[0] : sp.year;
  const now = berlinYear(new Date());
  const parsed = raw !== undefined && /^\d{4}$/.test(raw) ? Number(raw) : now;
  const year = parsed >= 2000 && parsed <= 2999 ? parsed : now;
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  const startYear = settings.bookkeepingStart ? berlinYear(settings.bookkeepingStart) : now;
  const years: number[] = [];
  for (let y = Math.max(2000, Math.min(startYear, now)); y <= Math.max(now, year); y++) years.push(y);
  const rows = setUp ? (await listPeriods(org.id, { year })).map(toPeriodRowDto) : [];

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Perioden</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Monate werden der Reihe nach geschlossen und danach an die Kanzlei übergeben. Die Übergabe als Datei läuft über den{" "}
        <AllowedLink href="/buchhaltung/datev" className="font-medium text-pen hover:underline">
          DATEV-Stapel
        </AllowedLink>
        ; „An Kanzlei übergeben“ setzt nur den Vermerk, wenn die Kanzlei die Buchungen auf anderem Weg erhält. Ein übergebener Monat kann nur mit Nachtrag wieder geöffnet werden. Auf Wunsch schließt das Programm{" "}
        <AllowedLink href="/einstellungen/buchhaltung#monate-abschliessen" className="font-medium text-pen hover:underline">
          vergangene Monate von selbst ab
        </AllowedLink>
        .
      </p>
      {!setUp ? (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </AllowedLink>
        </p>
      ) : (
        <>
          <nav aria-label="Jahr" className="flex flex-wrap gap-2">
            {years.map((y) => (
              <AllowedLink hide key={y} href={`/buchhaltung/perioden?year=${y}`} aria-current={y === year ? "page" : undefined} className={buttonClass(y === year ? "primary" : "secondary", "sm")}>
                {y}
              </AllowedLink>
            ))}
          </nav>
          <PeriodTable year={year} rows={rows} enabled={enabled} />
        </>
      )}
    </div>
  );
}
