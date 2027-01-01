import { getGuv, visibleGuvRows, type GuvReport } from "@/domain/accounting/report/bwa/guv";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { PeriodPicker } from "@/components/accounting/report/PeriodPicker";
import { ReportActions } from "@/components/accounting/report/ReportActions";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { reportErrorText } from "@/components/accounting/report/report-page";
import { ResultNotes } from "@/components/accounting/report/ResultNotes";
import { loadResultContext } from "@/components/accounting/report/result-page";
import { guvTable } from "@/components/accounting/report/result-rows";
import { ResultTable } from "@/components/accounting/report/ResultTable";
import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/guv";

/** Gewinn- und Verlustrechnung nach dem Gesamtkostenverfahren: Hilfe für die Kanzlei, kein Jahresabschluss. Vorgabe ist das ganze Jahr. */
export default async function GuvPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const ctx = await loadResultContext(org.id, { period: "YEAR", ...(await searchParams) });
  let report: GuvReport | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      report = await getGuv(org.id, { year: ctx.year, period: ctx.period, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  return (
    <div className="space-y-6">
      <div>
        <ReportNav />
        <PageHeader title="Gewinn- und Verlustrechnung" subtitle={report === null ? "GuV" : `GuV, ${report.periodLabel}`} actions={report === null ? undefined : <ReportActions file={{ kind: "guv", year: report.year, period: report.period }} />} />
        {ctx.enabled ? <PeriodPicker base={BASE} years={ctx.years} year={ctx.year} period={ctx.period} /> : null}
      </div>
      {ctx.enabled ? null : <GateNotice setUp={ctx.setUp} what="Die GuV" />}
      {error === null ? null : <ReportError text={error} year={ctx.year} />}
      {report === null ? null : (
        <>
          <section aria-label="Einordnung" className="max-w-3xl space-y-1 rounded-[var(--radius-card)] border border-rule-strong px-4 py-3 text-sm" data-result={report.resultCents}>
            <p className="font-semibold text-ink">{report.header.draftNote}</p>
            <p className="text-ink-soft">{report.header.scopeNote}</p>
          </section>
          <ResultNotes notes={report.notes} partialWarning={report.header.partialWarning} />
          <div className="space-y-2">
            <ResultTable key={`${report.year}-${report.period}`} caption={`GuV ${report.periodLabel}`} {...guvTable(report, visibleGuvRows(report))} year={report.year} period={report.period} />
            <p className="text-[0.8125rem] text-ink-muted print:hidden">Aufbau nach § 275 Abs. 2 HGB (Gesamtkostenverfahren). Aufwand steht mit Minus. Posten ohne Betrag sind ausgeblendet. Tippe auf einen Posten, um die Konten und Buchungen zu sehen.</p>
          </div>
        </>
      )}
    </div>
  );
}
