import { getActiveOrg } from "@/lib/org";
import { FORM_YEARS } from "@/domain/accounting/report/forms";
import { getSummary, type SummaryReport } from "@/domain/accounting/report/summary";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { FormYearNav, ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { SummaryTable } from "@/components/accounting/report/SummaryTable";
import { loadReportContext, reportErrorText } from "@/components/accounting/report/report-page";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/kurzauswertung";

export default async function SummaryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);
  const formYears = [...new Set([...FORM_YEARS, ctx.formYear ?? ctx.year])].sort((a, b) => a - b);

  let report: SummaryReport | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      report = await getSummary(org.id, { year: ctx.year, formYear: ctx.formYear, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }

  return (
    <div className="space-y-6">
      <ReportNav current={BASE} year={ctx.year} />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} />}
      {ctx.enabled && error !== null && <FormYearNav base={BASE} years={formYears} year={ctx.year} formYear={ctx.formYear ?? ctx.year} />}
      {report !== null && (
        <>
          <ReportHeader
            title={`Kurzauswertung ${report.year}`}
            disclaimer={report.header.disclaimer}
            partialWarning={report.header.partialWarning}
            meta={`Berichtsjahr ${report.year}, Formularjahr ${report.formYear}`}
            complete={report.header.complete}
            notices={[]}
            csvHref={`${BASE}/csv?year=${report.year}${ctx.formYear !== undefined ? `&formYear=${ctx.formYear}` : ""}`}
          >
            <FormYearNav base={BASE} years={formYears} year={report.year} formYear={report.formYear} />
          </ReportHeader>
          <SummaryTable report={report} />
        </>
      )}
    </div>
  );
}
