import { AllowedLink } from "@/components/auth/AllowedLink";
import { getActiveOrg } from "@/lib/org";
import { buttonClass } from "@/components/ui/Button";
import { getFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { ustvaForms, USTVA_FORM_YEARS } from "@/domain/accounting/report/forms";
import { getVatReturn, type VatReturnReport } from "@/domain/accounting/report/vat/report";
import { getSpecialPrepayment, type SpecialPrepaymentView } from "@/domain/accounting/report/vat/prepayment";
import { DeviationTable } from "@/components/accounting/report/DeviationTable";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { PrepaymentCard } from "@/components/accounting/report/PrepaymentCard";
import { FormYearNav, ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { SnapshotPanel } from "@/components/accounting/report/SnapshotPanel";
import { VatReturnTable } from "@/components/accounting/report/VatReturnTable";
import { blockTextFor, firstParam, loadReportContext, loadSnapshotPanelData, reportErrorText } from "@/components/accounting/report/report-page";
import { defaultPeriod, isPeriodOf, periodLabel, periodsOf } from "@/components/accounting/report/report-ui";
import type { SnapshotBlockReason } from "@/domain/accounting/report/snapshot";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/umsatzsteuer";

export default async function VatReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);
  const formYears = [...new Set([...USTVA_FORM_YEARS, ctx.formYear ?? ctx.year])].sort((a, b) => a - b);

  let vatPeriod: "MONTH" | "QUARTER" | "NONE" | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      vatPeriod = (await getFiscalYearVat(org.id, ctx.year)).vatPeriod;
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  const unit = vatPeriod === "MONTH" || vatPeriod === "QUARTER" ? vatPeriod : null;
  const raw = firstParam(sp, "period");
  const period = unit !== null ? (raw !== undefined && isPeriodOf(unit, raw) ? raw : defaultPeriod(unit, ctx.year, ctx.today)) : null;

  let report: VatReturnReport | null = null;
  if (ctx.enabled && period !== null) {
    try {
      report = await getVatReturn(org.id, { year: ctx.year, period, formYear: ctx.formYear, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  let prepayment: SpecialPrepaymentView | null = null;
  if (ctx.enabled && unit !== null && error === null) {
    try {
      const v = await getSpecialPrepayment(org.id, ctx.year, { now: ctx.now });
      prepayment = v.required || v.storedCents !== null ? v : null;
    } catch (e) {
      error = reportErrorText(e);
    }
  }

  const markFormYear = report !== null && ustvaForms(report.formYear) !== null ? report.formYear : null;
  const panel = report !== null && period !== null ? await loadSnapshotPanelData(org.id, "USTVA", ctx.year, period, markFormYear, ctx.now) : null;
  const svzPanel = prepayment !== null ? await loadSnapshotPanelData(org.id, "SVZ", ctx.year, "SVZ", null, ctx.now) : null;

  let reason: SnapshotBlockReason | null = null;
  if (report !== null) {
    if (report.notices.some((n) => n.code === "PERIOD_NOT_ENDED")) reason = "PERIOD_NOT_ENDED";
    else if (!report.complete) reason = "CLARIFY";
  }
  const svzReason: SnapshotBlockReason | null = prepayment !== null && (!prepayment.required || prepayment.storedCents === null) ? "NOTHING_TO_REPORT" : null;

  return (
    <div className="space-y-6">
      <ReportNav />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {report === null && <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Umsatzsteuer-Voranmeldung</h1>}
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} year={ctx.year} />}
      {ctx.enabled && vatPeriod === "NONE" && (
        <p role="status" className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Für dieses Jahr ist keine Voranmeldung eingestellt. Der Voranmeldungszeitraum wird unter Einstellungen → Buchhaltung festgelegt.
        </p>
      )}
      {unit !== null && period !== null && (
        <nav aria-label="Zeitraum" className="flex flex-wrap gap-2 print:hidden">
          {periodsOf(unit).map((p) => (
            <AllowedLink hide
              key={p}
              href={`${BASE}?${new URLSearchParams({ year: String(ctx.year), period: p, ...(ctx.formYear !== undefined ? { formYear: String(ctx.formYear) } : {}) }).toString()}`}
              aria-current={p === period ? "page" : undefined}
              className={buttonClass(p === period ? "primary" : "secondary", "sm")}
            >
              {unit === "MONTH" ? p : periodLabel(p)}
            </AllowedLink>
          ))}
        </nav>
      )}
      {report !== null && panel !== null && period !== null && (
        <>
          <ReportHeader
            title={`Umsatzsteuer-Voranmeldung ${periodLabel(period)} ${report.year}`}
            disclaimer={report.header.disclaimer}
            partialWarning={report.header.partialWarning}
            meta={`Berichtsjahr ${report.year}, Formularjahr ${report.formYear}, ${report.taxation === "IST" ? "Ist-Versteuerung" : "Soll-Versteuerung"}, ${report.vatPeriod === "MONTH" ? "monatliche" : "vierteljährliche"} Voranmeldung${report.permanentExtension ? " mit Dauerfristverlängerung" : ""}`}
            complete={report.complete}
            notices={report.notices.filter((n) => n.kz === undefined)}
            file={{ kind: "umsatzsteuer", year: report.year, period, formYear: ctx.formYear }}
            csvHref={`${BASE}/csv?${new URLSearchParams({ year: String(report.year), period, ...(ctx.formYear !== undefined ? { formYear: String(ctx.formYear) } : {}) }).toString()}`}
          >
            <FormYearNav base={BASE} years={formYears} year={report.year} formYear={report.formYear} extra={{ period }} />
          </ReportHeader>
          <AllowedLink href={`/buchhaltung/umsatzsteuer?year=${report.year}&period=${period}`} className="inline-block text-sm font-medium text-pen hover:underline print:hidden">
            Schritt für Schritt vorbereiten
          </AllowedLink>
          <VatReturnTable report={report} />
          <SnapshotPanel
            kind="USTVA"
            year={report.year}
            period={period}
            formYear={markFormYear}
            valuesSha256={report.valuesSha256}
            blockText={blockTextFor(reason)}
            enabled={ctx.enabled}
            correctionNeeded={panel.deviation?.correctionNeeded ?? false}
            snapshots={panel.snapshots}
          >
            {panel.deviation !== null && <DeviationTable deviation={panel.deviation} />}
          </SnapshotPanel>
        </>
      )}
      {prepayment !== null && svzPanel !== null && (
        <>
          <PrepaymentCard view={prepayment} />
          <SnapshotPanel
            kind="SVZ"
            year={ctx.year}
            period={null}
            formYear={null}
            valuesSha256={prepayment.valuesSha256}
            blockText={blockTextFor(svzReason)}
            enabled={ctx.enabled}
            correctionNeeded={svzPanel.deviation?.correctionNeeded ?? false}
            snapshots={svzPanel.snapshots}
          >
            {svzPanel.deviation !== null && <DeviationTable deviation={svzPanel.deviation} />}
          </SnapshotPanel>
        </>
      )}
    </div>
  );
}
