import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { buttonClass } from "@/components/ui/Button";
import { getZmReport, type ZmReport } from "@/domain/accounting/report/zm/report";
import { reportHeaderTexts } from "@/domain/accounting/report/common";
import { DeviationTable } from "@/components/accounting/report/DeviationTable";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { SnapshotPanel } from "@/components/accounting/report/SnapshotPanel";
import { ZmTable } from "@/components/accounting/report/ZmTable";
import { blockTextFor, firstParam, loadReportContext, loadSnapshotPanelData, reportErrorText } from "@/components/accounting/report/report-page";
import { defaultPeriod, isPeriodOf, periodLabel, periodsOf } from "@/components/accounting/report/report-ui";
import { reportErrorMessage } from "@/components/accounting/report/report-core";
import type { SnapshotBlockReason } from "@/domain/accounting/report/snapshot";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/zm";

export default async function ZmPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);
  const unit = ctx.zmPeriod;
  const raw = firstParam(sp, "period");
  const period = unit !== null ? (raw !== undefined && isPeriodOf(unit, raw) ? raw : defaultPeriod(unit, ctx.year, ctx.today)) : null;

  let report: ZmReport | null = null;
  let error: string | null = null;
  if (ctx.enabled && unit === null) error = reportErrorMessage("ZM_PERIOD_MISSING");
  if (ctx.enabled && period !== null) {
    try {
      report = await getZmReport(org.id, { year: ctx.year, period, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  const panel = report !== null && period !== null ? await loadSnapshotPanelData(org.id, "ZM", ctx.year, period, null, ctx.now) : null;
  const fy = report !== null ? await prisma.fiscalYear.findUnique({ where: { orgId_year: { orgId: org.id, year: ctx.year } }, select: { completeness: true } }) : null;
  const header = reportHeaderTexts(fy?.completeness === "PARTIAL");

  let reason: SnapshotBlockReason | null = null;
  if (report !== null) {
    if (!report.complete) reason = "PERIOD_NOT_ENDED";
    else if (report.smallBusiness) reason = "NOTHING_TO_REPORT";
    else if (report.clarify.length > 0) reason = "CLARIFY";
  }
  const csvBlocked = report === null ? null : report.smallBusiness ? "Kleinunternehmer: keine Zusammenfassende Meldung." : report.clarify.length > 0 ? "Gesperrt: Es gibt Klärposten (fehlende oder ungültige USt-IdNr.). Bitte zuerst klären." : !report.complete ? "Die Portal-Datei gibt es erst nach Ende des Meldezeitraums; die Prüfansicht ist jederzeit verfügbar." : null;

  return (
    <div className="space-y-6">
      <ReportNav />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {report === null && <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Zusammenfassende Meldung</h1>}
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} year={ctx.year} />}
      {ctx.enabled && unit === null && (
        <p className="text-sm">
          <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zu den Einstellungen
          </AllowedLink>
        </p>
      )}
      {unit !== null && period !== null && (
        <nav aria-label="Zeitraum" className="flex flex-wrap gap-2 print:hidden">
          {periodsOf(unit).map((p) => (
            <Link key={p} href={`${BASE}?${new URLSearchParams({ year: String(ctx.year), period: p }).toString()}`} aria-current={p === period ? "page" : undefined} className={buttonClass(p === period ? "primary" : "secondary", "sm")}>
              {unit === "MONTH" ? p : periodLabel(p)}
            </Link>
          ))}
        </nav>
      )}
      {report !== null && panel !== null && period !== null && (
        <>
          <ReportHeader
            title={`Zusammenfassende Meldung ${periodLabel(period)} ${report.year}`}
            disclaimer={header.disclaimer}
            partialWarning={header.partialWarning}
            meta={`Meldezeitraum ${report.zmPeriod === "MONTH" ? "monatlich" : "vierteljährlich"}, Importformat ZM-CSV Version 3.0`}
            complete={report.clarify.length === 0}
            notices={report.complete ? [] : [{ code: "PERIOD_NOT_ENDED", text: "Der Meldezeitraum ist noch nicht beendet; die Werte können sich ändern." }]}
            file={{ kind: "zm", year: report.year, period }}
          />
          <ZmTable report={report} csvHref={`${BASE}/csv?${new URLSearchParams({ year: String(report.year), period }).toString()}`} csvBlockedText={csvBlocked} />
          <SnapshotPanel
            kind="ZM"
            year={report.year}
            period={period}
            formYear={null}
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
    </div>
  );
}
