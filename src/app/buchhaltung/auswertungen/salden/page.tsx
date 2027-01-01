import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { getActiveOrg } from "@/lib/org";
import { getAccountBalances, type BalanceReport, type BalanceRow } from "@/domain/accounting/report/balances";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { ReportHeader, YearNav } from "@/components/accounting/report/ReportHeader";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { loadReportContext, reportErrorText } from "@/components/accounting/report/report-page";
import { eur } from "@/components/accounting/report/report-ui";
import { sheetHref } from "@/components/accounting/report/result-ui";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/salden";

const side = (cents: number): string => (cents === 0 ? eur(0) : `${eur(Math.abs(cents))} ${cents > 0 ? "S" : "H"}`);

const columns = (year: number): DataColumn<BalanceRow>[] => [
  { key: "account", header: "Konto", mobile: "title", cell: (r) => <AllowedLink href={sheetHref(r.accountNumber, year)} className="inline-flex min-h-8 items-center font-medium text-pen hover:underline">{r.accountNumber} {r.name}</AllowedLink> },
  { key: "opening", header: "Vortrag", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{side(r.openingCents)}</span>, mobileCell: (r) => `Vortrag ${side(r.openingCents)}` },
  { key: "debit", header: "Soll", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{eur(r.debitCents)}</span>, mobileCell: (r) => `Soll ${eur(r.debitCents)}` },
  { key: "credit", header: "Haben", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{eur(r.creditCents)}</span>, mobileCell: (r) => `Haben ${eur(r.creditCents)}` },
  { key: "balance", header: "Saldo", mobile: "amount", cell: (r) => <span className="tabular font-medium">{side(r.balanceCents)}</span> },
];

export default async function BalancesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const ctx = await loadReportContext(org.id, await searchParams);
  let report: BalanceReport | null = null;
  let error: string | null = null;
  if (ctx.enabled) {
    try {
      report = await getAccountBalances(org.id, ctx.year);
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  return (
    <div className="space-y-6">
      <ReportNav />
      <YearNav base={BASE} years={ctx.years} year={ctx.year} />
      {report === null && <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Summen und Salden</h1>}
      {!ctx.enabled && <GateNotice setUp={ctx.setUp} />}
      {error !== null && <ReportError text={error} year={ctx.year} />}
      {report !== null && (
        <>
          <ReportHeader
            title={`Summen und Salden ${report.year}`}
            disclaimer={report.header.disclaimer}
            partialWarning={report.header.partialWarning}
            meta={`Geschäftsjahr ${report.year}. S = Soll, H = Haben. Vortrag nur bei Bestandskonten. Tippe auf ein Konto, um seine Buchungen zu sehen.`}
            complete
            notices={[]}
            file={{ kind: "salden", year: report.year }}
            csvHref={`${BASE}/csv?year=${report.year}`}
          >
            <IfAllowed href="/buchhaltung/auswertungen/journal-export">
              <p className="max-w-3xl text-sm text-ink-soft print:hidden">
                Für die Kanzlei:{" "}
                <a href={`/buchhaltung/auswertungen/journal-export?year=${report.year}`} className={buttonClass("secondary", "sm")}>
                  Journal-Export {report.year} herunterladen
                </a>
              </p>
            </IfAllowed>
          </ReportHeader>
          <Card>
            <DataTable rows={report.rows} columns={columns(report.year)} rowKey={(r) => String(r.accountNumber)} empty={{ text: "Noch keine Buchungen in diesem Jahr." }} caption={`Summen und Salden ${report.year}`} />
            <p className="mt-3 text-right text-sm font-medium" data-total="balances">
              Summe Soll {eur(report.totals.debitCents)}, Summe Haben {eur(report.totals.creditCents)}
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
