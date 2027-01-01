import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { COST_CENTER_REPORT_BASE, readCostCenterReportParams } from "@/components/cost-center/report-ui";
import { PERIOD_LABEL, PERIOD_PARAM } from "@/components/reporting/breakdown-ui";
import { filterInputCls, type SearchParams } from "@/components/reporting/open-items-ui";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { costCenterReport, revenueOf, type CostCenterReportRow } from "@/domain/cost-center/report";
import { PERIOD_KINDS } from "@/domain/reporting/period";
import { listHref } from "@/lib/list-query";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const LINK = "text-pen hover:underline";

function Docs({ href, count, one, many }: { href: string; count: number; one: string; many: string }) {
  if (count === 0) return null;
  return (
    <AllowedLink prefetch={false} href={href} className={LINK}>
      {count} {count === 1 ? one : many}
    </AllowedLink>
  );
}

function docsOf(r: CostCenterReportRow) {
  return (
    <span className="inline-flex flex-wrap gap-x-3 gap-y-1">
      <Docs href={r.links.invoices} count={r.invoiceCount} one="Rechnung" many="Rechnungen" />
      <Docs href={r.links.incomes} count={r.incomeCount} one="Einnahme" many="Einnahmen" />
      <Docs href={r.links.receipts} count={r.receiptCount} one="Beleg" many="Belege" />
    </span>
  );
}

export default async function KostenstellenPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const { params, query } = readCostCenterReportParams(await searchParams);
  const report = await costCenterReport(org.id, query);
  const p = report.period;
  const hrefWith = (over: Record<string, string | undefined>): string => listHref(COST_CENTER_REPORT_BASE, { ...params, ...over });
  const money = (cents: number, r: CostCenterReportRow) => <span className="tabular">{formatCents(cents, r.currency)}</span>;

  const columns: DataColumn<CostCenterReportRow>[] = [
    {
      key: "name", header: "Kostenstelle", mobile: "title",
      cell: (r) => (
        <span className={nameCellCls}>
          {r.number ? <span className="tabular mr-2 text-ink-muted">{r.number}</span> : null}
          <span className="font-medium text-ink">{r.name}</span>
          {r.archived ? <span className="ml-2 text-xs text-ink-muted">archiviert</span> : null}
        </span>
      ),
    },
    { key: "docs", header: "Dazu gehören", mobile: "meta", cell: docsOf },
    { key: "revenue", header: "Einnahmen", align: "right", mobile: "meta", cell: (r) => money(revenueOf(r), r), mobileCell: (r) => `Einnahmen ${formatCents(revenueOf(r), r.currency)}` },
    { key: "expense", header: "Ausgaben", align: "right", mobile: "meta", cell: (r) => money(r.expenseCents, r), mobileCell: (r) => `Ausgaben ${formatCents(r.expenseCents, r.currency)}` },
    { key: "result", header: "Ergebnis", mobile: "amount", cell: (r) => <span className={`tabular font-medium ${r.resultCents < 0 ? "text-stamp" : ""}`}>{formatCents(r.resultCents, r.currency)}</span> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kostenstellen"
        subtitle="Was jeder Bereich bringt und was er kostet."
        actions={<a href={listHref(`${COST_CENTER_REPORT_BASE}/csv`, params)} className={buttonClass("secondary", "sm")}>CSV herunterladen</a>}
      />
      {report.configured ? null : (
        <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-pen-wash p-4 text-sm text-ink">
          <p>Du hast noch keine Kostenstelle. Lege zum Beispiel „Werkstatt“ und „Laden“ an. Danach kannst du sie an Belegen und Rechnungen wählen.</p>
          <IfAllowed href="/einstellungen/kostenstellen">
            <AllowedLink hide href="/einstellungen/kostenstellen" className={buttonClass("primary", "sm")}>Kostenstelle anlegen</AllowedLink>
          </IfAllowed>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <nav aria-label="Zeitraum" className="flex flex-wrap gap-2">
          {PERIOD_KINDS.map((k) => (
            <AllowedLink hide
              key={k}
              href={hrefWith({ zeitraum: PERIOD_PARAM[k], von: k === "custom" ? p.fromDay : params.von, bis: k === "custom" ? p.toDay : undefined })}
              aria-current={k === p.kind ? "page" : undefined}
              className={buttonClass(k === p.kind ? "primary" : "secondary", "sm")}
            >
              {PERIOD_LABEL[k]}
            </AllowedLink>
          ))}
        </nav>
        {p.kind === "custom" ? (
          <form method="get" action={COST_CENTER_REPORT_BASE} className="grid grid-cols-2 items-end gap-3 text-sm sm:flex sm:flex-wrap">
            <input type="hidden" name="zeitraum" value={PERIOD_PARAM.custom} />
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-medium text-ink-soft">Von</span>
              <input key={p.fromDay} type="date" name="von" defaultValue={p.fromDay} className={`w-full min-w-0 ${filterInputCls}`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-medium text-ink-soft">Bis</span>
              <input key={p.toDay} type="date" name="bis" defaultValue={p.toDay} className={`w-full min-w-0 ${filterInputCls}`} />
            </label>
            <button type="submit" className={`col-span-2 ${buttonClass("secondary")}`}>Anzeigen</button>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            {p.prevStart ? <AllowedLink hide href={hrefWith({ von: p.prevStart })} aria-label="Zeitraum davor" className={buttonClass("secondary", "sm")}>←</AllowedLink> : null}
            <span className="min-w-24 text-center text-sm font-medium text-ink">{p.label}</span>
            {p.nextStart ? <AllowedLink hide href={hrefWith({ von: p.nextStart })} aria-label="Zeitraum danach" className={buttonClass("secondary", "sm")}>→</AllowedLink> : null}
          </div>
        )}
      </div>

      <Card title={`Je Kostenstelle, ${p.label}`}>
        {report.totals.map((t) => {
          const unit = report.totals.length > 1 ? ` in ${t.currency}` : "";
          return (
            <div key={t.currency} className="mb-4 grid gap-4 border-b border-rule pb-4 sm:grid-cols-3">
              <Kpi label={`Einnahmen netto${unit}`} value={formatCents(t.revenueCents, t.currency)} />
              <Kpi label={`Ausgaben netto${unit}`} value={formatCents(t.expenseCents, t.currency)} />
              <Kpi label={`Ergebnis${unit}`} value={formatCents(t.resultCents, t.currency)} />
            </div>
          );
        })}
        <DataTable rows={report.rows} columns={columns} rowKey={(r) => `${r.currency}|${r.id ?? ""}`} empty={{ text: "In diesem Zeitraum gibt es keine Belege." }} caption={`Kostenstellen, ${p.label}`} />
      </Card>

      <Card title="So wird gerechnet">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          <li>Einnahmen sind festgeschriebene Rechnungen und gebuchte sonstige Einnahmen, ohne Umsatzsteuer. Gutschriften und Stornos sind abgezogen.</li>
          <li>Ausgaben sind deine Belege ohne Vorsteuer, gebucht oder nicht. Nennt ein Beleg keine Steuer, zählt der ganze Betrag. Es gilt das Datum auf dem Beleg.</li>
          <li>Buchungen ohne Beleg fehlen hier, zum Beispiel Bankgebühren, Abschreibungen, Kassenbuch und Buchungen von Hand. Das Ergebnis ist deshalb nicht dein Gewinn.</li>
          {report.withoutData > 0 ? <li>{report.withoutData === 1 ? "1 Beleg hat" : `${report.withoutData} Belege haben`} noch kein Datum oder keinen Betrag und {report.withoutData === 1 ? "fehlt" : "fehlen"} hier.</li> : null}
        </ul>
      </Card>
    </div>
  );
}
