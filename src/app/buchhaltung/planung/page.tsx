import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { YearNav } from "@/components/accounting/report/ReportHeader";
import { PlanForm } from "@/components/planning/PlanForm";
import { PrefillForm } from "@/components/planning/PrefillForm";
import { one, type SearchParams } from "@/components/reporting/open-items-ui";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { PLAN_GROUPS, type PlanDirection } from "@/domain/planning/groups";
import { loadPlan, planCompare, planYearSchema, planYears, type PlanCompare, type PlanCompareRow } from "@/domain/planning/plan";
import { MONTH_NAMES } from "@/components/accounting/report/report-ui";
import { berlinYear } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/planung";
const signed = (cents: number): string => (cents === 0 ? formatCents(0) : `${cents > 0 ? "+" : "−"}${formatCents(Math.abs(cents))}`);
/** Weniger eingenommen oder mehr ausgegeben als geplant. */
const worse = (direction: PlanDirection, diff: number): boolean => (direction === "INCOME" ? diff < 0 : diff > 0);
const input = (cents: number): string => (cents === 0 ? "" : cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(".", ","));

function GroupRow({ r, through }: { r: PlanCompareRow; through: number }) {
  const diff = r.actualCents - r.planCents;
  return (
    <details className="group border-b border-rule text-sm">
      <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 py-2 hover:bg-well sm:grid-cols-[1rem_minmax(0,1fr)_8rem_8rem_8rem] sm:gap-x-3 [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-ink-muted transition-transform group-open:rotate-90">›</span>
        <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{r.label}</span>
        <span className="tabular col-start-2 row-start-2 text-ink-muted sm:hidden">Plan {formatCents(r.planCents)}, Ist {formatCents(r.actualCents)}</span>
        <span className="tabular hidden text-right text-ink-soft sm:block">{formatCents(r.planCents)}</span>
        <span className="tabular hidden text-right text-ink sm:block">{formatCents(r.actualCents)}</span>
        <span className={`tabular col-start-3 row-span-2 row-start-1 text-right font-medium sm:col-start-auto sm:row-span-1 sm:row-start-auto ${worse(r.direction, diff) ? "text-stamp" : "text-ink"}`}>
          <span className="sr-only">Abweichung </span>{signed(diff)}
        </span>
      </summary>
      <table className="mb-3 w-full text-[0.8125rem]">
        <caption className="sr-only">{r.label} je Monat</caption>
        <thead>
          <tr className="text-ink-muted">
            <th scope="col" className="py-1 text-left font-medium">Monat</th>
            <th scope="col" className="py-1 text-right font-medium">Plan</th>
            <th scope="col" className="py-1 text-right font-medium">Ist</th>
            <th scope="col" className="hidden py-1 text-right font-medium sm:table-cell">Abweichung</th>
          </tr>
        </thead>
        <tbody>
          {r.plan.map((plan, i) => (
            <tr key={i} className={`border-t border-rule ${i >= through ? "text-ink-muted" : "text-ink"}`}>
              <th scope="row" className="py-1 text-left font-normal">{MONTH_NAMES[i]}</th>
              <td className="tabular py-1 text-right">{formatCents(plan)}</td>
              <td className="tabular py-1 text-right">{i >= through && r.actual[i] === 0 ? "–" : formatCents(r.actual[i])}</td>
              <td className="tabular hidden py-1 text-right sm:table-cell">{i >= through ? "–" : signed(r.actual[i] - plan)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Compare({ c }: { c: PlanCompare }) {
  const { INCOME: inc, EXPENSE: exp } = c.totals;
  const period = c.through === 0 ? "" : c.through === 12 ? `ganzes Jahr ${c.year}` : c.through === 1 ? `Januar ${c.year}${c.throughRunning ? " (läuft noch)" : ""}` : `Januar bis ${MONTH_NAMES[c.through - 1]} ${c.year}`;
  const kpis = [
    { label: "Einnahmen", actual: inc.actualCents, plan: inc.planCents, bad: inc.actualCents < inc.planCents, year: inc.planYearCents },
    { label: "Ausgaben", actual: exp.actualCents, plan: exp.planCents, bad: exp.actualCents > exp.planCents, year: exp.planYearCents },
    { label: "Ergebnis", actual: inc.actualCents - exp.actualCents, plan: inc.planCents - exp.planCents, bad: inc.actualCents - exp.actualCents < inc.planCents - exp.planCents, year: inc.planYearCents - exp.planYearCents },
  ];
  return (
    <>
      <Card title={c.through === 0 ? `Plan für ${c.year}` : `Plan gegen Ist, ${period}`}>
        <div className="grid gap-4 sm:grid-cols-3">
          {kpis.map((k) =>
            c.through === 0 ? (
              <Kpi key={k.label} label={`${k.label} geplant`} value={formatCents(k.year)} />
            ) : (
              <Kpi
                key={k.label} label={`${k.label} (Ist)`} value={formatCents(k.actual)}
                hint={
                  <>
                    <span className="block">Plan {formatCents(k.plan)}, <span className={k.bad ? "text-stamp" : undefined}>{signed(k.actual - k.plan)}</span></span>
                    <span className="block">Plan ganzes Jahr {formatCents(k.year)}</span>
                  </>
                }
              />
            ),
          )}
        </div>
      </Card>
      {(["INCOME", "EXPENSE"] as const).map((direction) => {
        const rows = c.rows.filter((r) => r.direction === direction);
        return rows.length === 0 ? null : (
          <Card key={direction} title={direction === "INCOME" ? "Einnahmen" : "Ausgaben"}>
            <div aria-hidden="true" className="hidden grid-cols-[1rem_minmax(0,1fr)_8rem_8rem_8rem] gap-3 border-b border-rule pb-2 text-xs text-ink-muted sm:grid">
              <span />
              <span>Gruppe</span>
              <span className="text-right">Plan</span>
              <span className="text-right">Ist</span>
              <span className="text-right">Abweichung</span>
            </div>
            {rows.map((r) => <GroupRow key={r.groupKey} r={r} through={c.through} />)}
          </Card>
        );
      })}
    </>
  );
}

/** Woher die Ist-Werte stammen, in einem Satz. */
function sourceText(s: PlanCompare["source"], year: number): string {
  if (s.fromLedger && s.fromDocuments) return `Ist-Werte ${year}: aus deiner Buchhaltung. Was noch nicht gebucht ist, kommt aus Rechnungen und Belegen dazu.`;
  if (s.fromLedger) return `Ist-Werte ${year}: aus deiner Buchhaltung.`;
  if (s.fromDocuments) return `Ist-Werte ${year}: aus deinen Rechnungen und Belegen, weil in diesem Jahr nichts gebucht ist. Ausgaben ohne Beleg und Abschreibungen fehlen.`;
  return `Für ${year} gibt es noch keine Ist-Werte.`;
}

export default async function PlanungPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const sp = await searchParams;
  const now = new Date();
  const wanted = planYearSchema.safeParse(one(sp.year) || undefined);
  const year = wanted.success ? wanted.data : berlinYear(now);
  const edit = one(sp.ansicht) === "bearbeiten";
  const known = await planYears(org.id, now);
  const years = known.includes(year) ? known : [...known, year].sort((a, b) => a - b);
  const header = (
    <>
      <PageHeader
        title="Planung"
        subtitle="Was du in einem Jahr einnehmen und ausgeben willst, und wie es wirklich läuft. Alle Beträge ohne Umsatzsteuer."
        actions={edit ? null : <a href={`${BASE}/csv?year=${year}`} className={buttonClass("secondary", "sm")}>CSV herunterladen</a>}
      />
      <YearNav base={BASE} years={years} year={year} extra={edit ? { ansicht: "bearbeiten" } : undefined} />
    </>
  );

  if (edit) {
    const plan = new Map((await loadPlan(org.id, year)).map((l) => [l.groupKey, l]));
    const initial = PLAN_GROUPS.map((g) => {
      const l = plan.get(g.key);
      const months = l?.months ?? new Array<number>(12).fill(0);
      return { groupKey: g.key, direction: g.direction, label: g.label, mode: l?.mode ?? ("YEARLY" as const), year: input(months.reduce((a, b) => a + b, 0)), months: months.map(input) };
    });
    return (
      <div className="space-y-6">
        {header}
        <p className="text-sm text-ink-soft">
          Gib je Gruppe einen Betrag fürs Jahr ein (er wird gleichmäßig verteilt) oder plane Monat für Monat.{" "}
          <AllowedLink href={`${BASE}?year=${year}`} className="font-medium text-pen hover:underline">Zurück zum Vergleich</AllowedLink>
        </p>
        <PlanForm key={`${year}|${JSON.stringify(initial)}`} year={year} initial={initial} monthNames={MONTH_NAMES} />
        <Card title={`Aus ${year - 1} übernehmen`}>
          <PrefillForm year={year} hasPlan={plan.size > 0} />
        </Card>
      </div>
    );
  }

  const c = await planCompare(org.id, year, now);
  return (
    <div className="space-y-6">
      {header}
      {c.hasPlan ? (
        <p>
          <AllowedLink hide href={`${BASE}?year=${year}&ansicht=bearbeiten`} className={buttonClass("primary")}>Plan bearbeiten</AllowedLink>
        </p>
      ) : (
        <Card title={`Noch kein Plan für ${year}`}>
          <p className="mb-4 max-w-prose text-sm text-ink-soft">Am schnellsten geht es mit den Werten aus {year - 1}. Du kannst danach alles ändern. Monate, die {year - 1} noch nicht vorbei sind, bekommen den Durchschnitt der übrigen.</p>
          <PrefillForm year={year} hasPlan={false} />
          <p className="mt-4 text-sm">
            <AllowedLink href={`${BASE}?year=${year}&ansicht=bearbeiten`} className="font-medium text-pen hover:underline">Lieber selbst eintragen</AllowedLink>
          </p>
        </Card>
      )}
      {c.rows.length === 0 ? <EmptyState text={`Für ${year} gibt es weder einen Plan noch Einnahmen oder Ausgaben.`} /> : <Compare c={c} />}
      <Card title="Gut zu wissen">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          <li>{sourceText(c.source, year)}</li>
          <li>Es zählt das Datum auf Rechnung und Beleg, nicht der Tag der Zahlung. Die Werte können deshalb von der Finanzübersicht abweichen.</li>
          {c.through > 0 && c.through < 12 ? <li>Verglichen werden nur Monate, die vorbei sind{c.throughRunning ? ". Der Januar läuft noch und ist deshalb nur ein Zwischenstand" : ""}.</li> : null}
          {c.source.withoutData > 0 ? <li>{c.source.withoutData === 1 ? "1 Beleg hat" : `${c.source.withoutData} Belege haben`} noch kein Datum oder keinen Betrag und {c.source.withoutData === 1 ? "fehlt" : "fehlen"} hier.</li> : null}
          {c.source.withoutRate > 0 ? <li>{c.source.withoutRate === 1 ? "1 Rechnung oder Beleg" : `${c.source.withoutRate} Rechnungen oder Belege`} in fremder Währung ohne Wechselkurs {c.source.withoutRate === 1 ? "fehlt" : "fehlen"} hier.</li> : null}
          <li>Der Plan ist nur für dich. Er ändert nichts an Rechnungen, Belegen oder Buchungen.</li>
        </ul>
      </Card>
    </div>
  );
}
