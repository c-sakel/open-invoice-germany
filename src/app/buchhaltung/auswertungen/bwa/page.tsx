import { AccountingError } from "@/domain/accounting/errors";
import { getBwa, visibleBwaRows, type BwaReport } from "@/domain/accounting/report/bwa/bwa";
import { getReconciliation, type ReconcileReport } from "@/domain/accounting/report/bwa/reconcile";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { PeriodPicker } from "@/components/accounting/report/PeriodPicker";
import { ReconcileCard } from "@/components/accounting/report/ReconcileCard";
import { ReportActions } from "@/components/accounting/report/ReportActions";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { reportErrorText } from "@/components/accounting/report/report-page";
import { MONTH_NAMES } from "@/components/accounting/report/report-ui";
import { ResultNotes } from "@/components/accounting/report/ResultNotes";
import { loadResultContext } from "@/components/accounting/report/result-page";
import { bwaTable } from "@/components/accounting/report/result-rows";
import { ResultTable } from "@/components/accounting/report/ResultTable";
import { ResponsiveBarChart } from "@/components/dashboard/ResponsiveBarChart";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/bwa";

const bars = (cents: readonly number[]) => cents.map((c, i) => ({ label: (MONTH_NAMES[i] ?? "").slice(0, 3), value: c, valueLabel: formatCents(c) }));

/** Abstimmung zur EÜR nur für das ganze Jahr; ohne EÜR-Formular des Jahres entfällt sie. */
async function reconciliation(orgId: string, r: BwaReport, now: Date): Promise<ReconcileReport | null> {
  if (r.period !== "YEAR") return null;
  try {
    return await getReconciliation(orgId, { year: r.year, now });
  } catch (e) {
    if (e instanceof AccountingError) return null;
    throw e;
  }
}

/** Betriebswirtschaftliche Auswertung: was im Zeitraum übrig blieb, in Sätzen, als Tabelle bis zum Beleg und je Monat. */
export default async function BwaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const ctx = await loadResultContext(org.id, await searchParams);
  let report: BwaReport | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      report = await getBwa(org.id, { year: ctx.year, period: ctx.period, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  const reconcile = report === null ? null : await reconciliation(org.id, report, ctx.now);
  const booked = report !== null && report.rows.some((r) => r.accounts.length > 0);
  const table = report === null ? null : bwaTable(report, visibleBwaRows(report));
  const [lead, ...more] = report?.sentences ?? [];

  return (
    <div className="space-y-6">
      <div>
        <ReportNav />
        <PageHeader title="BWA" subtitle={report === null ? "Betriebswirtschaftliche Auswertung" : `Betriebswirtschaftliche Auswertung, ${report.periodLabel}`} actions={report === null ? undefined : <ReportActions file={{ kind: "bwa", year: report.year, period: report.period }} />} />
        {ctx.enabled ? <PeriodPicker base={BASE} years={ctx.years} year={ctx.year} period={ctx.period} /> : null}
      </div>
      {ctx.enabled ? null : <GateNotice setUp={ctx.setUp} what="Die BWA" />}
      {error === null ? null : <ReportError text={error} year={ctx.year} />}
      {report === null || table === null ? null : (
        <>
          <section aria-label="Kurz gesagt" className="card space-y-1.5 p-4 sm:p-5.5" data-result={report.totals.resultCents}>
            <p className="text-xl font-semibold leading-snug tracking-tight text-ink">{lead}</p>
            {more.map((s) => <p key={s} className="text-[0.9375rem] text-ink-soft">{s}</p>)}
          </section>
          <ResultNotes notes={report.notes} partialWarning={report.header.partialWarning} />
          {booked ? (
            <>
              <div className="space-y-2">
                <ResultTable key={`${report.year}-${report.period}`} caption={`BWA ${report.periodLabel}`} {...table} year={report.year} period={report.period} />
                <p className="text-[0.8125rem] text-ink-muted print:hidden">
                  Tippe auf eine Zeile: Du siehst die Konten, die Buchungen und den Beleg dazu. Kosten stehen ohne Minus. Anteil heißt Anteil an der Gesamtleistung.
                  {report.comparable.period ? "" : " Einen Vergleich mit dem Vorjahr gibt es nicht, weil die Buchführung da noch nicht begonnen hatte."}
                </p>
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <Card title={`Umsatz ${report.year} je Monat`}>
                  <ResponsiveBarChart title={`Umsatz ${report.year} je Monat`} hideTitle seriesLabel={String(report.year)} data={bars(report.monthly.revenueCents)} compare={report.previousMonthly === null ? undefined : bars(report.previousMonthly.revenueCents)} compareLabel={`Vorjahr ${report.year - 1}`} />
                </Card>
                <Card title={`Ergebnis ${report.year} je Monat`}>
                  <ResponsiveBarChart title={`Ergebnis ${report.year} je Monat`} hideTitle seriesLabel={String(report.year)} data={bars(report.monthly.resultCents)} compare={report.previousMonthly === null ? undefined : bars(report.previousMonthly.resultCents)} compareLabel={`Vorjahr ${report.year - 1}`} />
                </Card>
              </div>
            </>
          ) : null}
          {reconcile === null ? null : <ReconcileCard report={reconcile} />}
        </>
      )}
    </div>
  );
}
