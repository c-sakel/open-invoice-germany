import { AllowedLink } from "@/components/auth/AllowedLink";
import { getActiveOrg } from "@/lib/org";
import { berlinYear } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { ResponsiveBarChart } from "@/components/dashboard/ResponsiveBarChart";
import { PrintButton } from "@/components/accounting/report/PrintButton";
import { YearNav } from "@/components/accounting/report/ReportHeader";
import { periodLabel } from "@/components/accounting/report/report-ui";
import { BASIS_LABEL, TASK_TEXT, YEAR_END_REMINDERS, monthName } from "@/components/finance/finance-ui";
import { FINANCE_BASES, FINANCE_NOTE, financeOverview, financeQuerySchema, financeYears, type FinanceMonth, type FinanceSupplier, type FinanceVatPeriod } from "@/domain/reporting/finance-overview";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/uebersicht";
type SearchParams = Record<string, string | string[] | undefined>;

const day = (d: Date): string => new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(d);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const VAT_COLUMNS: DataColumn<FinanceVatPeriod>[] = [
  { key: "period", header: "Zeitraum", mobile: "title", cell: (p) => <>{periodLabel(p.period)}{p.ended ? "" : <span className="text-ink-muted"> (läuft noch)</span>}</> },
  { key: "out", header: "Umsatzsteuer", align: "right", mobile: "meta", cell: (p) => <span className="tabular">{formatCents(p.outputVatCents)}</span>, mobileCell: (p) => `Umsatzsteuer ${formatCents(p.outputVatCents)}` },
  { key: "in", header: "Vorsteuer", align: "right", mobile: "meta", cell: (p) => <span className="tabular">{formatCents(p.inputVatCents)}</span>, mobileCell: (p) => `Vorsteuer ${formatCents(p.inputVatCents)}` },
  { key: "balance", header: "Voraussichtlich", mobile: "amount", cell: (p) => <span className="tabular font-medium">{p.balanceCents < 0 ? `${formatCents(-p.balanceCents)} Erstattung` : `${formatCents(p.balanceCents)} zu zahlen`}</span> },
  { key: "due", header: "Abgabe bis", align: "right", mobile: "meta", cell: (p) => day(p.dueDate), mobileCell: (p) => `Abgabe bis ${day(p.dueDate)}` },
];

const SUPPLIER_COLUMNS: DataColumn<FinanceSupplier>[] = [
  { key: "name", header: "Lieferant", mobile: "title", cell: (s) => s.name },
  { key: "count", header: "Belege", align: "right", mobile: "meta", cell: (s) => s.count, mobileCell: (s) => plural(s.count, "Beleg", "Belege") },
  { key: "net", header: "Ausgaben netto", mobile: "amount", cell: (s) => <span className="tabular">{formatCents(s.netCents)}</span> },
];

const money = (label: string, pick: (m: FinanceMonth) => number) => ({
  cell: (m: FinanceMonth) => <span className="tabular">{formatCents(pick(m))}</span>,
  mobileCell: (m: FinanceMonth) => `${label} ${formatCents(pick(m))}`,
});

const MONTH_COLUMNS: DataColumn<FinanceMonth>[] = [
  { key: "month", header: "Monat", mobile: "title", cell: (m) => monthName(m.month) },
  { key: "income", header: "Einnahmen", align: "right", mobile: "meta", ...money("Einnahmen", (m) => m.incomeNetCents) },
  { key: "expense", header: "Ausgaben", align: "right", mobile: "meta", ...money("Ausgaben", (m) => m.expenseNetCents) },
  { key: "result", header: "Ergebnis", mobile: "amount", cell: (m) => <span className="tabular font-medium">{formatCents(m.resultCents)}</span> },
  { key: "receipts", header: "Belege", align: "right", mobile: "meta", cell: (m) => m.receiptCount, mobileCell: (m) => plural(m.receiptCount, "Beleg", "Belege") },
];

export default async function FinanceOverviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const now = new Date();
  const wantedYear = financeQuerySchema.shape.year.safeParse(sp.year);
  const wantedBasis = financeQuerySchema.shape.basis.safeParse(sp.basis);
  const year = wantedYear.success ? wantedYear.data : berlinYear(now);
  const [o, years] = await Promise.all([financeOverview(org.id, { year, basis: wantedBasis.success ? wantedBasis.data : undefined }, now), financeYears(org.id, now)]);
  const yearList = years.includes(year) ? years : [...years, year].sort((a, b) => a - b);
  const t = o.totals;
  const chart = (pick: (m: FinanceMonth) => number) => o.months.map((m) => ({ label: monthName(m.month).slice(0, 3), value: pick(m), valueLabel: formatCents(pick(m)) }));
  const hasValues = o.months.some((m) => m.incomeNetCents !== 0 || m.expenseNetCents !== 0);
  const vatOpen = o.vat.find((p) => p.dueDate.getTime() >= now.getTime() - 86_400_000);

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Finanzübersicht {year}</h1>
          <div className="flex gap-2 print:hidden">
            <a href={`${BASE}/csv?year=${year}&basis=${o.basis}`} className={buttonClass("secondary", "sm")}>
              CSV herunterladen
            </a>
            <PrintButton />
          </div>
        </div>
        <YearNav base={BASE} years={yearList} year={year} extra={wantedBasis.success && wantedBasis.data ? { basis: wantedBasis.data } : undefined} />
        <p className="max-w-3xl text-sm text-ink-soft">{FINANCE_NOTE}</p>
      </header>

      <Card>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi label="Einnahmen netto" value={formatCents(t.incomeNetCents)} hint="Nach Zahlungseingang" />
          <Kpi label={o.smallBusiness ? "Ausgaben brutto" : "Ausgaben netto"} value={formatCents(t.expenseNetCents)} hint={`${plural(t.receiptCount, "Beleg", "Belege")}, nach Belegdatum`} />
          <Kpi label="Vorläufiges Ergebnis" value={formatCents(t.resultCents)} tone={t.resultCents < 0 ? "stamp" : "default"} hint="Einnahmen minus Ausgaben" />
          {vatOpen ? (
            <Kpi
              label={`Umsatzsteuer ${periodLabel(vatOpen.period)}`}
              value={formatCents(Math.abs(vatOpen.balanceCents))}
              hint={`${vatOpen.balanceCents < 0 ? "Erstattung" : "Zahlung"}, Abgabe bis ${day(vatOpen.dueDate)}`}
            />
          ) : null}
        </div>
      </Card>

      <Card title="Einnahmen und Ausgaben je Monat">
        <ResponsiveBarChart
          title={`Einnahmen und Ausgaben je Monat ${year}`}
          data={hasValues ? chart((m) => m.incomeNetCents) : []}
          compare={chart((m) => m.expenseNetCents)}
          compareLabel="Ausgaben"
          seriesLabel="Einnahmen"
          hideTitle
          emptyMessage="Noch keine Zahlungen oder Belege in diesem Jahr."
        />
        {hasValues ? (
          <div className="mt-4">
            <DataTable rows={o.months} columns={MONTH_COLUMNS} rowKey={(m) => String(m.month)} empty={{ text: "Keine Werte." }} caption={`Einnahmen und Ausgaben je Monat ${year}`} />
          </div>
        ) : null}
      </Card>

      {o.vat.length > 0 && (
        <Card title="Umsatzsteuer vorausplanen">
          <nav aria-label="Versteuerungsart" className="mb-3 flex flex-wrap gap-2 print:hidden">
            {FINANCE_BASES.map((b) => (
              <AllowedLink hide key={b} href={`${BASE}?year=${year}&basis=${b}`} aria-current={b === o.basis ? "page" : undefined} className={buttonClass(b === o.basis ? "primary" : "secondary", "sm")}>
                {b === "IST" ? "Ist" : "Soll"}
              </AllowedLink>
            ))}
          </nav>
          <p className="mb-3 text-sm text-ink-muted">
            {BASIS_LABEL[o.basis]}. Ohne Umsätze, bei denen du die Steuer als Empfänger schuldest (§ 13b), und ohne Sondervorauszahlung.
            {o.accountingEnabled ? (
              <>
                {" "}
                <AllowedLink href="/buchhaltung/umsatzsteuer" className="font-medium text-pen hover:underline">
                  Voranmeldung Schritt für Schritt vorbereiten
                </AllowedLink>
              </>
            ) : null}
          </p>
          <DataTable rows={o.vat} columns={VAT_COLUMNS} rowKey={(p) => p.period} empty={{ text: "Keine Zeiträume." }} caption={`Voraussichtliche Umsatzsteuer ${year}`} />
        </Card>
      )}

      <Card title={`EÜR ${year} vorbereiten`}>
        {o.tasks.length === 0 && o.gaps.length === 0 ? (
          <p className="text-sm text-ink-soft">Bei Rechnungen und Belegen ist nichts offen.</p>
        ) : (
          <ul className="divide-y divide-rule">
            {o.gaps.length > 0 && (
              <li className="py-3 text-sm" data-task="GAPS">
                <p className="font-medium">Vermutlich fehlende Belege</p>
                <p className="text-ink-muted">Diese Lieferanten schicken sonst fast jeden Monat eine Rechnung.</p>
                <ul className="mt-1 space-y-0.5">
                  {o.gaps.slice(0, 10).map((g) => (
                    <li key={g.supplier}>
                      {g.supplier}: {g.months.map(monthName).join(", ")}
                    </li>
                  ))}
                </ul>
                {o.gaps.length > 10 && <p className="text-ink-muted">und {o.gaps.length - 10} weitere Lieferanten</p>}
              </li>
            )}
            {o.tasks.map((task) => (
              <li key={task.key} className="py-3 text-sm" data-task={task.key}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <AllowedLink href={TASK_TEXT[task.key].href} className="font-medium text-pen hover:underline">
                    {TASK_TEXT[task.key].title}
                  </AllowedLink>
                  <span className="tabular">
                    {task.count}
                    {task.cents !== null ? ` · ${formatCents(task.cents)}` : ""}
                  </span>
                </div>
                <p className="text-ink-muted">{TASK_TEXT[task.key].hint}</p>
                {task.examples.length > 0 && (
                  <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    {task.examples.map((x) => (
                      <AllowedLink key={x.id} href={`/eingang/${x.id}`} className="max-w-full truncate text-pen hover:underline">
                        {x.month === null ? x.label : `${x.label} (${monthName(x.month)})`}
                      </AllowedLink>
                    ))}
                    {task.count > task.examples.length && <span className="text-ink-muted">und {task.count - task.examples.length} mehr</span>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <h3 className="mb-1 mt-4 text-sm font-semibold">Daran denken</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {YEAR_END_REMINDERS.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p className="mt-3 text-sm">
          {o.accountingEnabled ? (
            <AllowedLink href={`/buchhaltung/auswertungen/euer?year=${year}`} className="font-medium text-pen hover:underline">
              Zur Anlage EÜR
            </AllowedLink>
          ) : (
            <>
              Die Anlage EÜR je Zeile entsteht aus Buchungen.{" "}
              <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
                Buchhaltung einrichten
              </AllowedLink>
            </>
          )}
        </p>
      </Card>

      <Card title="Größte Lieferanten" action={<AllowedLink href={`/buchhaltung/umsaetze?nach=lieferanten&von=${year}-01-01`} className="text-sm font-medium text-pen hover:underline">Alle ansehen</AllowedLink>}>
        <DataTable rows={o.suppliers} columns={SUPPLIER_COLUMNS} rowKey={(s) => s.name} empty={{ text: "Noch keine Belege in diesem Jahr." }} caption={`Größte Lieferanten ${year}`} />
      </Card>
    </div>
  );
}
