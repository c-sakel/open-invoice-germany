import { getActiveOrg } from "@/lib/org";
import { listTenDayCandidates } from "@/domain/accounting/report/euer/ten-day";
import { reportHeaderTexts } from "@/domain/accounting/report/common";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { TenDayList, type TenDayRowDto } from "@/components/accounting/report/TenDayList";
import { loadReportContext, reportErrorText } from "@/components/accounting/report/report-page";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/zehn-tage";

export default async function TenDayPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);

  let rows: TenDayRowDto[] = [];
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      rows = (await listTenDayCandidates(org.id, ctx.year)).map((c) => ({
        entryId: c.entryId,
        journalNumber: c.journalNumber,
        bookingDate: c.bookingDate,
        bookingYear: c.bookingYear,
        origin: c.origin,
        amountCents: c.amountCents,
        categoryKeys: c.categoryKeys,
        allowedTargetYear: c.allowedTargetYear,
        window: c.window,
        suggestion: c.suggestion,
        decision: c.decision === null ? null : { targetYear: c.decision.targetYear, dueDate: c.decision.dueDate },
      }));
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  const header = reportHeaderTexts(false);

  return (
    <div className="space-y-6">
      <ReportNav current={BASE} year={ctx.year} />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {(!ctx.enabled || error !== null) && <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">10-Tage-Regel</h1>}
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} />}
      {ctx.enabled && error === null && (
        <>
          <ReportHeader
            title={`10-Tage-Regel ${ctx.year}`}
            disclaimer={header.disclaimer}
            partialWarning={header.partialWarning}
            meta="Regelmäßig wiederkehrende Zahlungen (§ 11 EStG) gehören zum Jahr ihrer Fälligkeit, wenn sie kurz vor oder nach dem Jahreswechsel gezahlt werden (Fenster 22.12. bis 10.01.). Bestätigen Sie die Zuordnung je Zahlung mit dem Fälligkeitstag."
            complete
            notices={[]}
          />
          <TenDayList rows={rows} enabled={ctx.enabled} />
        </>
      )}
    </div>
  );
}
