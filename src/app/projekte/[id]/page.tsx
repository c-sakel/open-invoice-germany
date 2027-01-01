import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { TYPE_TITLE } from "@/app/rechnungen/[id]/_parts/invoice-view-model";
import { loadAccountingGate } from "@/components/accounting/asset/asset-core";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { AssignDocs } from "@/components/project/AssignDocs";
import { BudgetBar } from "@/components/project/BudgetBar";
import { ProjectActions, ProjectStatusButtons } from "@/components/project/ProjectActions";
import { ProjectDot } from "@/components/project/ProjectDot";
import { StatusBadge } from "@/components/StatusBadge";
import { TasksCard } from "@/components/task/TasksCard";
import { BillCard } from "@/components/time/BillCard";
import { loadTimerView, loadTimesConfig } from "@/components/time/load-times";
import { TimeList } from "@/components/time/TimeList";
import { TimesPanel } from "@/components/time/TimesPanel";
import { TimesProvider } from "@/components/time/TimesProvider";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Kpi } from "@/components/ui/Kpi";
import { NotFoundError } from "@/domain/errors";
import { assignableDocs, projectDocs, QUOTE_KIND_LABEL } from "@/domain/project/docs";
import { projectBudget, projectFigures, type ProjectFigures } from "@/domain/project/figures";
import { PROJECT_STATUS_LABEL, projectLabel } from "@/domain/project/label";
import { getProject, type ProjectRow } from "@/domain/project/manage";
import { tasksOfProject } from "@/domain/task/tasks";
import { clockDuration, durationLabel } from "@/domain/time/calc";
import { listTimes, type NamedTimeRow } from "@/domain/time/entries";
import { germanDay } from "@/domain/travel/calc";
import { travelTitle } from "@/domain/travel/describe";
import { taskWhere } from "@/domain/user-access/visible";
import { requireSessionActor } from "@/lib/auth/require-session";
import { berlinDateKey } from "@/lib/berlin-time";
import { pageRights } from "@/lib/auth/viewer-access";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { statusLabel as receiptStatusLabel } from "@/components/incoming/incoming-ui";

export const dynamic = "force-dynamic";

/** So viele Zeiten stehen auf der Seite, der Rest in der gefilterten Liste. */
const TIMES_SHOWN = 20;

export default async function ProjektPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const project = await getProject(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const now = new Date();
  const may = await pageRights();
  const [sales, receipts] = [may.read("RECHNUNGEN"), may.read("BELEGE")];
  const me = await requireSessionActor();
  const [config, timer, figuresById, times, open, docs, assignable, tasks, gate] = await Promise.all([
    loadTimesConfig(org.id, me, now, id),
    loadTimerView(org.id, me, now),
    projectFigures(org.id, [id]),
    listTimes(org.id, { projectId: id }, { take: TIMES_SHOWN }),
    listTimes(org.id, { projectId: id, state: "open" }, { order: "asc" }),
    projectDocs(org.id, id),
    assignableDocs(org.id, project.customerId),
    tasksOfProject(org.id, id, now, taskWhere(may)),
    loadAccountingGate(org.id),
  ]);
  const figures = figuresById.get(id)!;
  const people = config.people.length > 1;
  const byCustomer = new Map<string, NamedTimeRow[]>();
  for (const r of open.rows) byCustomer.set(r.customerId, [...(byCustomer.get(r.customerId) ?? []), r]);
  const active = project.status !== "DONE";

  return (
    <PageContainer width="wide">
      <TimesProvider config={config}>
        <PageHeader
          title={projectLabel(project)}
          backHref="/projekte"
          backLabel="Projekte"
          subtitle={<Subtitle project={project} />}
          actions={<ProjectActions projectId={id} status={project.status} timerRuns={timer !== null} />}
        />
        <div className="space-y-5">
          <TimesPanel timer={timer?.projectId === id ? timer : null} />
          <Overview project={project} figures={figures} money={sales && receipts} />
          <div className="grid items-start gap-5 xl:grid-cols-[3fr_2fr]">
            <div className="min-w-0 space-y-5">
              {[...byCustomer.values()].map((rows) => (
                <BillCard key={rows[0]!.customerId} rows={rows} title={byCustomer.size > 1 ? `Abrechnen: ${rows[0]!.customerName}` : "Offene Zeiten abrechnen"} projectId={id} people={people} />
              ))}
              <Card title="Zeiten" action={times.total > 0 ? <MoreLink href={`/zeiten?ansicht=liste&projekt=${id}`}>{times.total > TIMES_SHOWN ? `Alle ${times.total} ansehen` : "In der Liste öffnen"}</MoreLink> : undefined}>
                {times.total === 0 ? <Empty text="Noch keine Zeiten. Starte oben die Uhr oder trage eine Zeit ein." /> : <TimeList rows={times.rows} hideProject hideCustomer={project.customerId !== null} people={people} />}
              </Card>
            </div>
            <div className="min-w-0 space-y-5">
              {sales && <Card title="Rechnungen und Angebote">
                <div className="space-y-3">
                  {docs.invoices.length + docs.quotes.length === 0 && <Empty text="Noch nichts geschrieben." />}
                  <Rows
                    rows={[
                      ...docs.invoices.map((i) => ({ id: i.id, day: i.day, href: `/rechnungen/${i.id}`, title: `${TYPE_TITLE[i.type] ?? "Rechnung"} ${i.number ?? "(Entwurf)"}`, status: i.status, amount: formatCents(i.netCents, i.currency) })),
                      ...docs.quotes.map((q) => ({ id: q.id, day: q.day, href: `/dokumente/${q.id}`, title: `${QUOTE_KIND_LABEL[q.kind] ?? "Dokument"} ${q.number ?? "(Entwurf)"}`, status: q.status, amount: formatCents(q.netCents, q.currency) })),
                    ].sort((a, b) => b.day.localeCompare(a.day))}
                  />
                  <div className="flex flex-wrap gap-2">
                    {active && (
                      <IfAllowed href="/rechnungen/neu">
                        <Link href={`/rechnungen/neu?projekt=${id}`} className={buttonClass("secondary", "sm")}>
                          Rechnung schreiben
                        </Link>
                        <Link href={`/dokumente/neu?projekt=${id}`} className={buttonClass("secondary", "sm")}>
                          Angebot schreiben
                        </Link>
                      </IfAllowed>
                    )}
                    {active && <AssignDocs projectId={id} label="Vorhandene zuordnen" searchLabel="Nummer, Kunde oder Betrag suchen" groups={[{ kind: "INVOICE", docs: assignable.INVOICE }, { kind: "QUOTE", docs: assignable.QUOTE }]} />}
                  </div>
                </div>
              </Card>}
              {receipts && <Card title="Belege" action={docs.receipts.length > 0 ? <MoreLink href={`/eingang?projekt=${id}`}>In der Liste öffnen</MoreLink> : undefined}>
                <div className="space-y-3">
                  {docs.receipts.length === 0 && <Empty text="Noch keine Kosten zugeordnet, zum Beispiel Material." />}
                  <Rows rows={docs.receipts.map((r) => ({ id: r.id, day: r.day ?? "", href: `/eingang/${r.id}`, title: r.supplier ?? r.fileName, note: r.booked ? "Gebucht" : receiptStatusLabel(r.status), amount: r.netCents === null ? "" : formatCents(r.netCents, r.currency ?? "EUR") }))} />
                  {active && <AssignDocs projectId={id} label="Beleg zuordnen" searchLabel="Lieferant, Datei oder Betrag suchen" groups={[{ kind: "RECEIPT", docs: assignable.RECEIPT }]} />}
                </div>
              </Card>}
              {receipts && (docs.trips.length > 0 || gate.state === "ON") && (
                <Card title="Fahrten">
                  <div className="space-y-3">
                    {docs.trips.length === 0 && <Empty text="Noch keine Fahrten." />}
                    <Rows rows={docs.trips.map((t) => ({ id: t.id, day: t.endDay, href: `/buchhaltung/fahrten?jahr=${t.endDay.slice(0, 4)}`, title: travelTitle(t), note: t.purpose, amount: formatCents(t.amountCents) }))} />
                    {active && gate.state === "ON" && (
                      <IfAllowed>
                        <Link href={`/buchhaltung/fahrten?projekt=${id}`} className={buttonClass("secondary", "sm")}>
                          Fahrt eintragen
                        </Link>
                      </IfAllowed>
                    )}
                  </div>
                </Card>
              )}
              <TasksCard projectId={id} tasks={tasks.open} today={berlinDateKey(now)} />
            </div>
          </div>
          <ProjectStatusButtons projectId={id} status={project.status} openTimes={open.total} />
        </div>
      </TimesProvider>
    </PageContainer>
  );
}

function Subtitle({ project: p }: { project: ProjectRow }) {
  const period = p.startOn && p.endOn ? `${germanDay(p.startOn)} bis ${germanDay(p.endOn)}` : p.startOn ? `ab ${germanDay(p.startOn)}` : p.endOn ? `bis ${germanDay(p.endOn)}` : null;
  return (
    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <ProjectDot color={p.color} />
      {p.customerId ? (
        <AllowedLink href={`/kunden/${p.customerId}`} className="font-medium text-pen hover:underline">
          {p.customerName}
        </AllowedLink>
      ) : (
        <span>Ohne Kunden</span>
      )}
      {period && <span className="tabular-nums">{period}</span>}
      {p.status !== "ACTIVE" && <span className="rounded-full bg-well px-2.5 py-0.5 font-medium text-ink-soft">{PROJECT_STATUS_LABEL[p.status]}</span>}
    </span>
  );
}

/** `money`: Umsatz und Ergebnis, nur mit Zugriff auf Rechnungen und Belege. */
function Overview({ project, figures: f, money }: { project: ProjectRow; figures: ProjectFigures; money: boolean }) {
  const budget = projectBudget(project, f);
  return (
    <Card>
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 lg:grid-cols-4">
        <Kpi label="Erfasst" value={durationLabel(f.minutes)} hint={f.minutes === 0 ? undefined : `${clockDuration(f.billableMinutes)} davon abrechenbar`} />
        <Kpi
          label="Noch abzurechnen"
          value={formatCents(f.openCents)}
          tone={f.openCents > 0 ? "seal" : "default"}
          hint={f.billableMinutes === 0 ? undefined : `${durationLabel(f.openMinutes)}, abgerechnet ${clockDuration(f.billedMinutes)}${f.draftMinutes > 0 ? `, im Entwurf ${clockDuration(f.draftMinutes)}` : ""}`}
        />
        {money && <Kpi label="Umsatz (netto)" value={formatCents(f.revenueCents)} hint={f.invoiceCount === 0 ? "noch keine fertige Rechnung" : f.invoiceCount === 1 ? "aus 1 Rechnung" : `aus ${f.invoiceCount} Rechnungen`} />}
        {money && <Kpi
          label="Ergebnis"
          value={formatCents(f.resultCents)}
          tone={f.resultCents < 0 ? "stamp" : f.resultCents > 0 ? "ledger" : "default"}
          hint={`nach ${formatCents(f.costCents)} Kosten${f.travelCents > 0 ? ", davon Fahrten " + formatCents(f.travelCents) : ""}`}
        />}
      </div>
      {(budget.hours || (budget.euro && money)) && (
        <div className="mt-5 grid gap-5 border-t border-rule pt-4 lg:grid-cols-2">
          {budget.hours && <BudgetBar label="Stunden" {...budget.hours} used={clockDuration(budget.hours.used)} budget={durationLabel(budget.hours.budget)} />}
          {budget.euro && money && <BudgetBar label="Stundenwert und Kosten" {...budget.euro} used={formatCents(budget.euro.used)} budget={formatCents(budget.euro.budget)} />}
        </div>
      )}
      {money && f.missing > 0 && <p className="mt-4 text-sm text-seal">{f.missing === 1 ? "1 Beleg fehlt" : `${f.missing} Belege fehlen`} in den Zahlen: ohne Betrag oder in fremder Währung ohne Kurs.</p>}
      {project.note && <p className="mt-4 border-t border-rule pt-4 text-sm whitespace-pre-line text-ink-soft [overflow-wrap:anywhere]">{project.note}</p>}
    </Card>
  );
}

const Empty = ({ text }: { text: string }) => <p className="text-sm text-ink-soft">{text}</p>;
const MoreLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="inline-flex min-h-8 shrink-0 items-center text-sm font-medium text-pen hover:underline">
    {children}
  </Link>
);

interface DocRow {
  id: string;
  href: string;
  title: string;
  /** JJJJ-MM-TT oder leer. */
  day: string;
  status?: string;
  note?: string;
  amount: string;
}
function Rows({ rows }: { rows: DocRow[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="divide-y divide-rule text-sm">
      {rows.map((r) => (
        <li key={r.id} className="flex items-center gap-3 py-2.5 first:pt-0">
          <div className="min-w-0 flex-1">
            <AllowedLink href={r.href} className="font-medium text-ink hover:text-pen [overflow-wrap:anywhere]">
              {r.title}
            </AllowedLink>
            <p className="text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]">{[r.day && germanDay(r.day), r.note].filter(Boolean).join(" · ")}</p>
          </div>
          {r.status && <StatusBadge status={r.status} />}
          <span className="shrink-0 text-right font-medium text-ink tabular-nums">{r.amount}</span>
        </li>
      ))}
    </ul>
  );
}
