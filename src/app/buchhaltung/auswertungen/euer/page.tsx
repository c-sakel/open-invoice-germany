import { getActiveOrg } from "@/lib/org";
import { getEuerReport, type EuerReport } from "@/domain/accounting/report/euer/report";
import { defaultEuerFormYear, EUER_FORM_YEARS } from "@/domain/accounting/report/forms";
import { EuerTable } from "@/components/accounting/report/EuerTable";
import { DeviationTable } from "@/components/accounting/report/DeviationTable";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { FormYearNav, ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { SnapshotPanel } from "@/components/accounting/report/SnapshotPanel";
import { blockTextFor, loadReportContext, loadSnapshotPanelData, reportErrorText } from "@/components/accounting/report/report-page";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/euer";

export default async function EuerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);
  const formYear = ctx.formYear ?? defaultEuerFormYear(ctx.year);
  const formYears = [...new Set([...EUER_FORM_YEARS, formYear])].sort((a, b) => a - b);

  let report: EuerReport | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      report = await getEuerReport(org.id, { year: ctx.year, formYear: ctx.formYear, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  // Das Formularjahr geht nur mit, wenn der Bericht nach einer Formulartabelle gerechnet wurde (sonst gilt der Standard).
  const markFormYear = report !== null && report.formAvailable ? report.formYear : null;
  const panel = report !== null ? await loadSnapshotPanelData(org.id, "EUER", ctx.year, "YEAR", markFormYear, ctx.now) : null;
  const notEnded = report?.notices.some((n) => n.code === "PERIOD_NOT_ENDED") ?? false;

  return (
    <div className="space-y-6">
      <ReportNav />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {report === null && <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Anlage EÜR</h1>}
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} year={ctx.year} />}
      {ctx.enabled && error !== null && <FormYearNav base={BASE} years={formYears} year={ctx.year} formYear={formYear} />}
      {report !== null && panel !== null && (
        <>
          <ReportHeader
            title={`Anlage EÜR ${report.year}`}
            disclaimer={report.header.disclaimer}
            partialWarning={report.header.partialWarning}
            meta={`Berichtsjahr ${report.year}, Formularjahr ${report.formYear}${report.formAvailable ? "" : " (keine Formulartabelle, Werte je EÜR-Schlüssel)"}, ${report.header.taxation === "IST" ? "Ist-Versteuerung" : "Soll-Versteuerung"}`}
            complete={report.complete}
            notices={report.notices}
            file={{ kind: "euer", year: report.year, formYear: ctx.formYear }}
            csvHref={`${BASE}/csv?year=${report.year}${ctx.formYear !== undefined ? `&formYear=${ctx.formYear}` : ""}`}
          >
            <FormYearNav base={BASE} years={formYears} year={report.year} formYear={report.formYear} />
          </ReportHeader>
          <EuerTable report={report} />
          <SnapshotPanel
            kind="EUER"
            year={report.year}
            period={null}
            formYear={markFormYear}
            valuesSha256={report.valuesSha256}
            blockText={blockTextFor(notEnded ? "PERIOD_NOT_ENDED" : null)}
            enabled={ctx.enabled}
            correctionNeeded={panel.deviation?.correctionNeeded ?? false}
            snapshots={panel.snapshots}
          >
            {panel.deviation !== null && <DeviationTable deviation={panel.deviation} />}
          </SnapshotPanel>
        </>
      )}
    </div>
  );
}
