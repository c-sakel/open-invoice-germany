import { AllowedLink } from "@/components/auth/AllowedLink";
import { ACCOUNT_SHEET_PAGE, getAccountSheet, listBookedAccounts, type AccountSheet, type AccountSheetRow } from "@/domain/accounting/report/account-sheet";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { AccountList, AccountSelect } from "@/components/accounting/report/AccountChooser";
import { GateNotice, ReportError } from "@/components/accounting/report/GateNotice";
import { PeriodPicker } from "@/components/accounting/report/PeriodPicker";
import { ReportActions } from "@/components/accounting/report/ReportActions";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { firstParam, reportErrorText } from "@/components/accounting/report/report-page";
import { loadResultContext } from "@/components/accounting/report/result-page";
import { reportQuery } from "@/components/accounting/report/result-ui";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/kontenblatt";

/** Saldo mit Seite statt Vorzeichen: S = Soll, H = Haben. */
const side = (cents: number): string => (cents === 0 ? formatCents(0) : `${formatCents(Math.abs(cents))} ${cents > 0 ? "S" : "H"}`);
const amount = (cents: number): string => (cents === 0 ? "" : formatCents(cents));

const documentCell = (r: AccountSheetRow) =>
  r.document === null ? null : <AllowedLink href={r.document.href} className="-my-1.5 inline-flex min-h-8 items-center font-medium text-pen hover:underline">{r.document.label}</AllowedLink>;

const COLUMNS: DataColumn<AccountSheetRow>[] = [
  { key: "day", header: "Datum", mobile: "meta", cell: (r) => <span className="whitespace-nowrap">{dayLabel(r.bookingDate)}</span> },
  { key: "text", header: "Text", mobile: "title", cell: (r) => <span className="[overflow-wrap:anywhere]">{r.text}</span> },
  { key: "document", header: "Beleg", mobile: "meta", cell: documentCell },
  { key: "counter", header: "Gegenkonto", mobile: "meta", wideOnly: true, cell: (r) => <span className="tabular">{r.counterAccounts.join(", ")}</span>, mobileCell: (r) => `Stand danach ${side(r.balanceCents)}` },
  { key: "debit", header: "Soll", align: "right", mobile: "hidden", cell: (r) => <span className="tabular">{amount(r.debitCents)}</span> },
  { key: "credit", header: "Haben", align: "right", mobile: "hidden", cell: (r) => <span className="tabular">{amount(r.creditCents)}</span> },
  {
    key: "balance",
    header: "Saldo",
    mobile: "amount",
    cell: (r) => <span className="tabular font-medium">{side(r.balanceCents)}</span>,
    mobileCell: (r) => <span className="tabular">{r.debitCents !== 0 ? `${formatCents(r.debitCents)} S` : `${formatCents(r.creditCents)} H`}</span>,
  },
];

/** Kontenblatt: alle Buchungen eines Kontos mit laufendem Saldo. Ohne Konto erst die Auswahl. */
export default async function AccountSheetPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadResultContext(org.id, { period: "YEAR", ...sp });
  const wanted = firstParam(sp, "account");
  const account = wanted !== undefined && /^\d{1,8}$/.test(wanted) ? Number(wanted) : null;
  const wantedOffset = firstParam(sp, "offset");
  const offset = wantedOffset !== undefined && /^\d{1,7}$/.test(wantedOffset) ? Number(wantedOffset) : 0;
  const accounts = ctx.enabled ? await listBookedAccounts(org.id) : [];
  let sheet: AccountSheet | null = null;
  let error: string | null = null;
  if (ctx.enabled && account !== null) {
    try {
      sheet = await getAccountSheet(org.id, { account, year: ctx.year, period: ctx.period, offset });
    } catch (e) {
      error = reportErrorText(e);
    }
  }
  const pageHref = (o: number): string => `${BASE}?${reportQuery({ account: account ?? undefined, year: ctx.year, period: ctx.period, offset: o === 0 ? undefined : o })}`;
  const last = sheet === null ? 0 : sheet.offset + sheet.rows.length;

  return (
    <div className="space-y-6">
      <div>
        <ReportNav />
        <PageHeader
          title={sheet === null ? "Kontenblatt" : `Kontenblatt ${sheet.account.number}`}
          subtitle={sheet === null ? "Alle Buchungen eines Kontos mit laufendem Saldo." : `${sheet.account.name}, ${sheet.periodLabel}`}
          actions={sheet === null ? undefined : <ReportActions file={{ kind: "kontenblatt", year: sheet.year, period: sheet.period, account: sheet.account.number }} />}
        />
        {sheet === null ? null : (
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3 print:hidden">
            <AccountSelect accounts={accounts.map(({ number, name }) => ({ number, name }))} account={sheet.account} year={ctx.year} period={ctx.period} />
            <PeriodPicker base={BASE} years={ctx.years} year={ctx.year} period={ctx.period} extra={{ account: String(sheet.account.number) }} />
          </div>
        )}
      </div>
      {ctx.enabled ? null : <GateNotice setUp={ctx.setUp} what="Das Kontenblatt" />}
      {error === null ? null : <ReportError text={error} year={ctx.year} />}
      {ctx.enabled && sheet === null ? <AccountList accounts={accounts.map(({ number, name }) => ({ number, name }))} year={ctx.year} /> : null}
      {sheet === null ? null : (
        <>
          <Card>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-closing={sheet.closingCents}>
              <Kpi label="Stand am Anfang" value={side(sheet.openingCents)} />
              <Kpi label="Soll" value={formatCents(sheet.debitCents)} />
              <Kpi label="Haben" value={formatCents(sheet.creditCents)} />
              <Kpi label="Stand am Ende" value={side(sheet.closingCents)} />
            </div>
            <p className="mt-3 text-[0.8125rem] text-ink-muted">S heißt Soll, H heißt Haben. Der Stand am Ende des Jahres ist der Saldo aus „Summen und Salden“.</p>
          </Card>
          <Card title={sheet.total === 1 ? "1 Buchung" : `${sheet.total} Buchungen`}>
            <DataTable rows={sheet.rows} columns={COLUMNS} rowKey={(r) => `${r.entryId}:${r.balanceCents}:${r.debitCents}`} empty={{ text: "In diesem Zeitraum gibt es keine Buchung auf diesem Konto." }} caption={`Buchungen auf Konto ${sheet.account.number}`} />
            {sheet.total > sheet.rows.length ? (
              <nav aria-label="Seiten" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm print:hidden">
                <span className="text-ink-muted">{sheet.rows.length === 0 ? "Keine weiteren" : `${sheet.offset + 1} bis ${last}`} von {sheet.total}</span>
                <span className="flex gap-2">
                  {sheet.offset > 0 ? <AllowedLink hide href={pageHref(Math.max(0, sheet.offset - ACCOUNT_SHEET_PAGE))} className={buttonClass("secondary", "sm")}>Frühere</AllowedLink> : null}
                  {last < sheet.total ? <AllowedLink hide href={pageHref(last)} className={buttonClass("secondary", "sm")}>Spätere</AllowedLink> : null}
                </span>
              </nav>
            ) : null}
          </Card>
        </>
      )}
    </div>
  );
}
