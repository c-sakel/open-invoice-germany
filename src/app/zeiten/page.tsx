import Link from "next/link";
import { EmptyState } from "@/components/ui/EmptyState";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { Pagination } from "@/components/list/Pagination";
import { projectField } from "@/components/project/project-ui";
import { BillCard } from "@/components/time/BillCard";
import { BilledTimes } from "@/components/time/BilledTimes";
import { loadTimerView, loadTimesConfig } from "@/components/time/load-times";
import { TimeList } from "@/components/time/TimeList";
import { TimesActions } from "@/components/time/TimesActions";
import { TimesPanel } from "@/components/time/TimesPanel";
import { TimesProvider } from "@/components/time/TimesProvider";
import { WeekTable } from "@/components/time/WeekTable";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { TabLinks } from "@/components/ui/TabLinks";
import { projectFilterOptions } from "@/domain/project/manage";
import { durationLabel, isoWeek, mondayOf } from "@/domain/time/calc";
import { doneTimes, listTimes, type NamedTimeRow } from "@/domain/time/entries";
import type { Person } from "@/domain/time/people";
import { timeFilterOf, timeFilterParams } from "@/domain/time/query";
import { loadWeek, recentRows } from "@/domain/time/week";
import { germanDay } from "@/domain/travel/calc";
import { requireSessionActor } from "@/lib/auth/require-session";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { addIsoDays } from "@/lib/iso-day";
import { listHref } from "@/lib/list-query";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";
import { dayKeySchema } from "@/schemas/travel";

export const dynamic = "force-dynamic";

const DONE_LIMIT = 200;
const PAGE_SIZE = 100;
const TABS = [
  { key: "woche", label: "Woche", href: "/zeiten" },
  { key: "liste", label: "Alle Zeiten", href: "/zeiten?ansicht=liste" },
  { key: "abrechnen", label: "Abrechnen", href: "/zeiten?ansicht=abrechnen" },
] as const;

type Query = Record<string, string | string[] | undefined>;
const text = (v: string | string[] | undefined): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

export default async function ZeitenPage({ searchParams }: { searchParams: Promise<Query> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const query = await searchParams;
  const now = new Date();
  const me = await requireSessionActor();
  const view = TABS.find((t) => t.key === query.ansicht)?.key ?? "woche";
  const [config, timer] = await Promise.all([loadTimesConfig(org.id, me, now), loadTimerView(org.id, me, now)]);

  return (
    <PageContainer width="wide">
      <TimesProvider config={config}>
        <PageHeader title="Zeiten" subtitle={effectiveTaxScheme(org) === "KLEINUNTERNEHMER" ? undefined : "Stundensätze ohne Umsatzsteuer"} actions={<TimesActions timerRuns={timer !== null} />} />
        <div className="space-y-5">
          <TimesPanel timer={timer} />
          <TabLinks label="Ansicht" tabs={TABS} active={view} />
          {view === "woche" && <WeekView orgId={org.id} me={me} people={config.people} query={query} now={now} />}
          {view === "liste" && <ListView orgId={org.id} people={config.people} query={query} />}
          {view === "abrechnen" && <BillView orgId={org.id} people={config.people.length > 1} />}
        </div>
      </TimesProvider>
    </PageContainer>
  );
}

async function WeekView({ orgId, me, people, query, now }: { orgId: string; me: string; people: Person[]; query: Query; now: Date }) {
  const today = berlinDateKey(now);
  const asked = dayKeySchema.safeParse(query.woche);
  const monday = mondayOf(asked.success ? asked.data : today);
  // Das Steuerbüro erfasst selbst keine Zeiten und sieht zuerst die der ersten Person.
  const own = people.find((p) => p.id === me)?.id ?? people[0]?.id ?? me;
  const person = people.find((p) => p.id === query.person)?.id ?? own;
  const week = await loadWeek(orgId, person, monday);
  const recent = await recentRows(orgId, person, monday, week.rows);
  const href = (day: string, who = person): string => listHref("/zeiten", { woche: day === mondayOf(today) ? undefined : day, person: who === own ? undefined : who });
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">Woche {isoWeek(monday)}</h2>
          <p className="text-sm text-ink-muted tabular-nums">
            {germanDay(monday)} bis {germanDay(addIsoDays(monday, 6))}
          </p>
        </div>
        <nav aria-label="Woche wechseln" className="flex items-center gap-2">
          <Link href={href(addIsoDays(monday, -7))} className={buttonClass("secondary")} aria-label="Eine Woche zurück">
            ←
          </Link>
          <Link href={href(mondayOf(today))} className={buttonClass("secondary")}>
            Heute
          </Link>
          <Link href={href(addIsoDays(monday, 7))} className={buttonClass("secondary")} aria-label="Eine Woche weiter">
            →
          </Link>
        </nav>
      </div>
      {people.length > 1 && (
        <nav aria-label="Person" className="mb-4 flex flex-wrap gap-2">
          {people.map((p) => (
            <Link key={p.id} href={href(monday, p.id)} aria-current={p.id === person ? "page" : undefined} className={chipClass(p.id === person)}>
              {p.name}
            </Link>
          ))}
        </nav>
      )}
      <WeekTable key={`${monday} ${person}`} week={week} recent={recent} person={person} listBase={`/zeiten?ansicht=liste&person=${encodeURIComponent(person)}`} />
    </Card>
  );
}

async function ListView({ orgId, people, query }: { orgId: string; people: Person[]; query: Query }) {
  const filter = timeFilterOf(query);
  const offset = Math.max(0, Math.trunc(Number(text(query.offset) ?? 0)) || 0);
  const [projects, list, customer] = await Promise.all([
    projectFilterOptions(orgId),
    listTimes(orgId, filter, { take: PAGE_SIZE, skip: offset }),
    filter.customerId === undefined ? null : dbInternal.customer.findFirst({ where: { id: filter.customerId, orgId }, select: { id: true, name: true } }),
  ]);
  const params = timeFilterParams(filter);
  const filtered = Object.values(params).some(Boolean);
  const fields: FilterField[] = [
    ...projectField("projekt", projects),
    { type: "combo", name: "kunde", label: "Kunde", ...(customer ? { selected: { id: customer.id, label: customer.name } } : {}) },
    ...(people.length > 1 ? [{ type: "select" as const, name: "person", label: "Person", options: people.map((p) => ({ value: p.id, label: p.name })) }] : []),
    {
      type: "select", name: "status", label: "Stand",
      options: [{ value: "open", label: "offen" }, { value: "draft", label: "auf einem Entwurf" }, { value: "billed", label: "berechnet" }, { value: "free", label: "wird nicht berechnet" }],
    },
    { type: "date", name: "von", label: "Von" },
    { type: "date", name: "bis", label: "Bis" },
  ];
  return (
    <div className="space-y-4">
      <FilterBar key={JSON.stringify(params)} basePath="/zeiten" fields={fields} values={{ ansicht: "liste", ...params }} />
      {list.total === 0 ? (
        <EmptyState text={filtered ? "Zu diesem Filter gibt es keine Zeiten." : "Noch keine Zeiten. Starte die Uhr oder trage eine Zeit ein."} />
      ) : (
        <Card>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-soft">
              <span className="text-lg font-semibold text-ink tabular-nums">{durationLabel(list.minutes)}</span>
              {list.amountCents > 0 && <span className="tabular-nums"> · {formatCents(list.amountCents)} netto</span>}
            </p>
            <div className="flex flex-wrap gap-2">
              {/* Ein Nachweis gilt für einen Kunden. */}
              {(filter.customerId !== undefined || (filter.projectId !== undefined && projects.find((p) => p.id === filter.projectId)?.customerId)) && (
                <a href={listHref("/zeiten/nachweis", params)} className={buttonClass("secondary")}>
                  Stundennachweis (PDF)
                </a>
              )}
              <a href={listHref("/zeiten/csv", params)} className={buttonClass("secondary")}>
                Als Tabelle (CSV)
              </a>
            </div>
          </div>
          <TimeList rows={list.rows} people={people.length > 1} />
          <Pagination basePath="/zeiten" searchParams={{ ansicht: "liste", ...params }} total={list.total} limit={PAGE_SIZE} offset={offset} />
        </Card>
      )}
    </div>
  );
}

async function BillView({ orgId, people }: { orgId: string; people: boolean }) {
  const [open, done] = await Promise.all([listTimes(orgId, { state: "open" }, { order: "asc" }), doneTimes(orgId, DONE_LIMIT)]);
  const groups = new Map<string, NamedTimeRow[]>();
  for (const r of open.rows) groups.set(r.customerId, [...(groups.get(r.customerId) ?? []), r]);
  const sorted = [...groups.values()].sort((a, b) => a[0]!.customerName.localeCompare(b[0]!.customerName, "de"));
  return (
    <div className="w-full max-w-4xl space-y-5">
      {sorted.length === 0 && <EmptyState text="Nichts abzurechnen. Hier stehen Zeiten, die noch auf keiner Rechnung sind." />}
      {sorted.map((rows) => (
        <BillCard key={rows[0]!.customerId} rows={rows} title={rows[0]!.customerName} people={people} />
      ))}
      <BilledTimes rows={done} limitReached={done.length === DONE_LIMIT} />
    </div>
  );
}
