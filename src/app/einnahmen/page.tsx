import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { IncomeDropzone } from "@/components/income/IncomeDropzone";
import { checkAllLabel, incomeTitle, STATE_BADGE, TAB_LABEL } from "@/components/income/income-ui";
import { costCenterField } from "@/components/cost-center/cost-center-ui";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { ListHeadline } from "@/components/list/ListHeadline";
import { ListSearch } from "@/components/list/ListSearch";
import { Pagination } from "@/components/list/Pagination";
import { StatusTabs } from "@/components/list/StatusTabs";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { costCenterFilterOptions } from "@/domain/cost-center/manage";
import { incomeListQuerySchema, incomeSummary, listIncomes, nextIncomeDraft, type IncomeListItem } from "@/domain/income/read";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { relativeDueLabel } from "@/lib/relative-date";
import { INCOME_LIST_FILTERS } from "@/schemas/income";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const day = (d: Date | null): string => (d ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(d) : "ohne Datum");

export default async function EinnahmenPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const org = await getActiveOrg();
  const now = new Date();
  // Eine von Hand veraenderte Adresse faellt auf die Vorgaben zurueck statt auf eine Fehlerseite.
  const parsed = incomeListQuerySchema.safeParse({ status: first(sp.status) || undefined, q: first(sp.q)?.slice(0, 100), customerId: first(sp.customerId) || undefined, costCenterId: first(sp.costCenterId) || undefined, from: first(sp.from) || undefined, to: first(sp.to) || undefined, offset: first(sp.offset) || undefined });
  const query = parsed.success ? parsed.data : incomeListQuerySchema.parse({});
  const [list, summary, next, costCenters] = await Promise.all([listIncomes(org.id, query, now), incomeSummary(org.id, now), nextIncomeDraft(org.id, null), costCenterFilterOptions(org.id)]);
  const params = { q: query.q || undefined, status: query.status === "all" ? undefined : query.status, customerId: query.customerId, costCenterId: query.costCenterId, from: query.from, to: query.to };
  const counts: Partial<Record<string, number>> = { draft: summary.drafts, open: summary.open.count, overdue: summary.overdue.count };
  const filtered = query.q !== "" || query.status !== "all" || query.customerId !== undefined || query.costCenterId !== undefined || query.from !== undefined || query.to !== undefined;
  // Die Leiste kommt mit der ersten Kostenstelle; ein Zeitraum aus der Auswertung bleibt immer sichtbar.
  const dates: FilterField[] = [{ type: "date", name: "from", label: "Von" }, { type: "date", name: "to", label: "Bis" }];
  const fields: FilterField[] = costCenters.length > 0 || query.from !== undefined || query.to !== undefined ? [...costCenterField("costCenterId", costCenters), ...dates] : [];

  const columns: DataColumn<IncomeListItem>[] = [
    {
      key: "title",
      header: "Einnahme",
      mobile: "title",
      cell: (r) => (
        <span className={nameCellCls}>
          <Link prefetch={false} href={`/einnahmen/${r.id}`} className="font-medium text-pen hover:underline">
            {incomeTitle(r)}
          </Link>
          {r.number ? null : <span className="block text-xs text-ink-muted">{r.description}</span>}
        </span>
      ),
    },
    { key: "partner", header: "Von wem", mobile: "meta", cell: (r) => <span className={`${nameCellCls} text-ink-soft`}>{r.partner ?? "–"}</span>, mobileCell: (r) => r.partner },
    { key: "date", header: "Datum", mobile: "meta", cell: (r) => <span className="text-ink-soft">{day(r.issueDate)}</span> },
    {
      key: "due",
      header: "Fällig",
      mobile: "meta",
      cell: (r) => {
        const due = r.openCents > 0 && r.dueDate !== null ? relativeDueLabel(r.dueDate, now, "FINALIZED") : null;
        return <span className={due?.overdue ? "text-stamp" : "text-ink-soft"}>{due ? due.text : "–"}</span>;
      },
      mobileCell: (r) => {
        const due = r.openCents > 0 && r.dueDate !== null ? relativeDueLabel(r.dueDate, now, "FINALIZED") : null;
        return due ? <span className={due.overdue ? "text-stamp" : undefined}>{due.text}</span> : null;
      },
    },
    { key: "status", header: "Status", mobile: "meta", cell: (r) => <StatusBadge status={STATE_BADGE[r.state]} /> },
    { key: "gross", header: "Betrag", mobile: "amount", cell: (r) => <span className="font-medium">{formatCents(r.grossCents)}</span> },
    {
      key: "open",
      header: "Offen",
      align: "right",
      wideOnly: true,
      mobile: "meta",
      cell: (r) => <span className="text-ink-soft">{r.openCents > 0 ? formatCents(r.openCents) : "–"}</span>,
      mobileCell: (r) => (r.state === "PARTIAL" || (r.state === "OVERDUE" && r.openCents !== r.grossCents) ? `Offen ${formatCents(r.openCents)}` : null),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Einnahmen" subtitle="Rechnungen aus anderen Programmen und sonstige Einnahmen, zum Beispiel Marktplatz, Erstattung, Zinsen oder Zuschuss." />
      <IncomeDropzone />
      {next.id !== null ? (
        <IfAllowed>
          <Link href={`/einnahmen/${next.id}`} className="flex min-h-12 items-center justify-center gap-2 rounded-[var(--radius-card)] border border-pen/30 bg-pen-wash px-4 py-2 text-sm font-medium text-pen hover:border-pen sm:inline-flex">
            {checkAllLabel(next.remaining)} <span aria-hidden="true">→</span>
          </Link>
        </IfAllowed>
      ) : null}
      {summary.open.count > 0 ? (
        <ListHeadline
          items={[
            { label: "Offen", value: formatCents(summary.open.cents), hint: summary.open.count === 1 ? "1 Einnahme" : `${summary.open.count} Einnahmen` },
            { label: "Überfällig", value: formatCents(summary.overdue.cents), tone: summary.overdue.count > 0 ? "danger" : "default", hint: summary.overdue.count === 1 ? "1 Einnahme" : `${summary.overdue.count} Einnahmen` },
          ]}
        />
      ) : null}
      <StatusTabs basePath="/einnahmen" searchParams={params} tabs={INCOME_LIST_FILTERS.map((value) => ({ value, label: TAB_LABEL[value], count: counts[value] ?? null }))} active={query.status} />
      <ListSearch basePath="/einnahmen" q={query.q} placeholder="Nummer, Name oder Betrag" keep={{ ...params, q: undefined }} />
      {fields.length > 0 ? <FilterBar basePath="/einnahmen" fields={fields} values={params} /> : null}
      <div className="rounded-[var(--radius-card)] bg-sheet px-2 border border-rule sm:px-3">
        <DataTable
          caption="Einnahmen"
          rows={list.rows}
          rowKey={(r) => r.id}
          columns={columns}
          empty={filtered ? { text: "Dazu gibt es keine Einnahmen.", action: { label: "Alle anzeigen", href: "/einnahmen" } } : { text: "Noch keine Einnahmen. Lade oben eine Rechnung hoch oder erfasse eine Einnahme ohne Datei." }}
        />
        <Pagination basePath="/einnahmen" searchParams={params} total={list.total} limit={list.limit} offset={list.offset} />
      </div>
      <p className="text-sm text-ink-muted">Eigene Rechnungen aus diesem Programm stehen unter <Link href="/rechnungen" className="font-medium text-pen hover:underline">Rechnungen</Link>. Erfasse sie hier nicht noch einmal.</p>
    </div>
  );
}
