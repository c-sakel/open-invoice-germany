import Link from "next/link";
import { ResponsiveBarChart } from "@/components/dashboard/ResponsiveBarChart";
import { StackedBar } from "@/components/charts/StackedBar";
import { openBandSegments, openTotalCents } from "@/components/dashboard/chart-data";
import { periodLabel } from "@/components/accounting/report/report-ui";
import { monthName } from "@/components/finance/finance-ui";
import { Card } from "@/components/ui/Card";
import { Kpi } from "@/components/ui/Kpi";
import type { DashboardSummary } from "@/domain/dashboard/summary";
import type { FinanceOverview, FinanceVatPeriod } from "@/domain/reporting/finance-overview";
import type { OpenTask } from "@/domain/task/tasks";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";

/** Was Kunden noch schulden, mit Altersband. */
export function OpenInvoicesCard({ summary, currency }: { summary: DashboardSummary; currency: string }) {
  const total = openTotalCents(summary);
  const count = summary.openInvoices.count + summary.dueInvoices.count + summary.overdueInvoices.count;
  const overdue = summary.overdueInvoices;
  return (
    <Card>
      <Kpi label="Offene Rechnungen" value={formatCents(total, currency)} hint={count === 1 ? "1 Rechnung" : `${count} Rechnungen`} />
      {overdue.count > 0 && (
        <Link href="/rechnungen?status=overdue" className="mt-2 flex items-baseline justify-between gap-3 rounded-md bg-stamp/10 px-3 py-2 text-sm text-stamp hover:underline">
          <span>davon {overdue.count} überfällig</span>
          <span className="tabular font-semibold">{formatCents(overdue.cents, currency)}</span>
        </Link>
      )}
      {total > 0 && (
        <div className="mt-4">
          <StackedBar title="Geldfluss" segments={openBandSegments(summary, currency)} totalLabel={formatCents(total, currency)} />
        </div>
      )}
      {summary.dunningRequired.count > 0 && (
        <p className="mt-3 text-sm">
          <Link href="/mahnwesen" className="font-medium text-pen hover:underline">
            {summary.dunningRequired.count === 1 ? "Für 1 Rechnung ist eine Mahnung fällig" : `Für ${summary.dunningRequired.count} Rechnungen ist eine Mahnung fällig`}
          </Link>
        </p>
      )}
    </Card>
  );
}

/** Der Zeitraum, in dem `now` liegt; sonst der letzte des Jahres. */
export function currentVatPeriod(vat: readonly FinanceVatPeriod[]): FinanceVatPeriod | undefined {
  return vat.find((p) => !p.ended) ?? vat.at(-1);
}

const utcDay = (d: Date): string => new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(d);

/** Voraussichtliche Umsatzsteuer des laufenden Zeitraums, damit das Geld zurueckgelegt werden kann. */
export function VatCard({ finance }: { finance: FinanceOverview }) {
  const p = currentVatPeriod(finance.vat);
  if (!p) return null;
  const refund = p.balanceCents < 0;
  return (
    <Card>
      <Kpi
        label={`Umsatzsteuer ${periodLabel(p.period)} ${finance.year}${p.ended ? "" : ", bisher"}`}
        value={formatCents(Math.abs(p.balanceCents))}
        hint={`${refund ? "voraussichtlich zurück" : "voraussichtlich zu zahlen"}, Abgabe bis ${utcDay(p.dueDate)}`}
      />
      <p className="mt-3 text-sm">
        <Link href="/buchhaltung/umsatzsteuer" className="font-medium text-pen hover:underline">
          Umsatzsteuer vorbereiten
        </Link>
      </p>
    </Card>
  );
}

export function IncomeExpenseCard({ finance }: { finance: FinanceOverview }) {
  const t = finance.totals;
  const hasValues = finance.months.some((m) => m.incomeNetCents !== 0 || m.expenseNetCents !== 0);
  const series = (pick: (m: FinanceOverview["months"][number]) => number) => finance.months.map((m) => ({ label: monthName(m.month).slice(0, 3), value: pick(m), valueLabel: formatCents(pick(m)) }));
  return (
    <Card
      title={`Einnahmen und Ausgaben ${finance.year}`}
      action={
        <Link href="/buchhaltung/uebersicht" className="text-sm text-pen hover:underline">
          Finanzübersicht
        </Link>
      }
    >
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Kpi label="Einnahmen" value={formatCents(t.incomeNetCents)} />
        <Kpi label="Ausgaben" value={formatCents(t.expenseNetCents)} />
        <Kpi label="Bleibt übrig (geschätzt)" value={formatCents(t.resultCents)} tone={t.resultCents < 0 ? "stamp" : "ledger"} />
      </div>
      <ResponsiveBarChart
        title={`Einnahmen und Ausgaben je Monat ${finance.year}`}
        data={hasValues ? series((m) => m.incomeNetCents) : []}
        compare={series((m) => m.expenseNetCents)}
        compareLabel="Ausgaben"
        seriesLabel="Einnahmen"
        hideTitle
        emptyMessage="Noch keine Zahlungen oder Belege in diesem Jahr."
      />
    </Card>
  );
}

/** Die naechsten eigenen Aufgaben; ohne Aufgaben erscheint nichts. */
export function StartTasks({ tasks, limit = 4 }: { tasks: readonly OpenTask[]; limit?: number }) {
  if (tasks.length === 0) return null;
  return (
    <Card
      title="Deine Aufgaben"
      action={
        <Link href="/aufgaben" className="text-sm text-pen hover:underline">
          {tasks.length > limit ? `Alle ${tasks.length}` : "Alle"}
        </Link>
      }
    >
      <ul className="-my-1 divide-y divide-rule text-sm">
        {tasks.slice(0, limit).map((t) => (
          <li key={t.id} className="flex items-baseline gap-3 py-2">
            <Link href={t.link?.href ?? "/aufgaben"} className="min-w-0 flex-1 break-words hover:underline">
              {t.title}
            </Link>
            {t.dueOn && <span className={`shrink-0 text-[13px] ${t.due === "OVERDUE" ? "text-stamp" : "text-ink-muted"}`}>{t.due === "TODAY" ? "heute" : formatIsoDayDe(t.dueOn)}</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
