import Link from "next/link";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { YearEndList } from "@/components/year-end/YearEndList";
import { defaultYearEndYear, YEAR_END_MAX, YEAR_END_MIN, yearEndChecklist } from "@/domain/year-end/checklist";
import { berlinYear } from "@/lib/berlin-time";
import { formatIsoDayDe } from "@/lib/iso-day";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

export default async function JahreswechselPage({ searchParams }: { searchParams: Promise<{ jahr?: string | string[] }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const now = new Date();
  const { jahr } = await searchParams;
  const asked = typeof jahr === "string" && /^\d{4}$/.test(jahr) ? Number(jahr) : null;
  const year = asked !== null && asked >= YEAR_END_MIN && asked <= YEAR_END_MAX ? asked : defaultYearEndYear(now);
  const list = await yearEndChecklist(org.id, year, now);
  const thisYear = berlinYear(now);
  const years = [...new Set([thisYear, thisYear - 1, year])].sort((a, b) => b - a);
  const total = list.items.length;

  return (
    <PageContainer width="form">
      <PageHeader title={`Jahreswechsel ${year}/${String(year + 1).slice(2)}`} subtitle="Schritt für Schritt ins neue Jahr. Was die Software selbst sehen kann, hakt sie für dich ab." />
      <div className="space-y-5">
        <nav aria-label="Jahr" className="flex flex-wrap gap-1">
          {years.map((y) => (
            <Link
              key={y}
              href={`/jahreswechsel?jahr=${y}`}
              aria-current={y === year ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium ${y === year ? "bg-pen-wash text-pen" : "text-ink-soft hover:bg-well"}`}
            >
              {y}
            </Link>
          ))}
        </nav>
        <div>
          <p className="text-sm font-medium text-ink" data-testid="jahreswechsel-stand">
            {list.done === total ? "Alles erledigt." : `${list.done} von ${total} erledigt`}
          </p>
          <div aria-hidden className="mt-2 h-2 overflow-hidden rounded-full bg-well">
            <div className="h-full rounded-full bg-ledger" style={{ width: `${Math.round((list.done / total) * 100)}%` }} />
          </div>
        </div>
        {!list.yearOver && <p className="rounded-md bg-pen-wash p-3 text-sm text-ink">Das Jahr {year} läuft noch. Bis zum 31.12. kann noch etwas dazukommen.</p>}
        {list.accountingFrom && (
          <p className="rounded-md bg-pen-wash p-3 text-sm text-ink">Deine Buchhaltung beginnt am {formatIsoDayDe(list.accountingFrom)}. Für {year} fehlen hier deshalb Belege, Zahlungen und Steuern.</p>
        )}
        <YearEndList list={list} />
        <p className="text-sm text-ink-muted">Die Liste hilft beim Aufräumen. Sie ersetzt keine Steuerberatung.</p>
      </div>
    </PageContainer>
  );
}
