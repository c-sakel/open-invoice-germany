import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/list/Pagination";
import { BREAKDOWN_BASE, BY_LABEL, BY_PARAM, PERIOD_LABEL, PERIOD_PARAM, changePercent, readBreakdownParams } from "@/components/reporting/breakdown-ui";
import { filterInputCls, type SearchParams } from "@/components/reporting/open-items-ui";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { BREAKDOWNS, BREAKDOWN_PAGE_SIZE, breakdown, type BreakdownBy, type BreakdownRow } from "@/domain/reporting/breakdown";
import { PERIOD_KINDS } from "@/domain/reporting/period";
import { listHref } from "@/lib/list-query";
import { formatCents, formatQuantity } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const LINK = "font-medium text-pen hover:underline";
const HEADER: Readonly<Record<BreakdownBy, string>> = { customers: "Kunde", products: "Artikel", suppliers: "Lieferant", categories: "Kategorie" };
const COUNT: Readonly<Record<BreakdownBy, [string, string, string]>> = {
  customers: ["Rechnung", "Rechnungen", "Rechnungen"],
  products: ["", "", "Menge"],
  suppliers: ["Beleg", "Belege", "Belege"],
  categories: ["Posten", "Posten", "Posten"],
};

function change(cents: number, previousCents: number, currency: string): string {
  const diff = cents - previousCents;
  if (diff === 0) return "gleich";
  const pct = changePercent(cents, previousCents);
  return `${diff > 0 ? "+" : "−"}${formatCents(Math.abs(diff), currency)}${pct === null || Math.abs(pct) > 999 ? "" : ` (${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)} %)`}`;
}

export default async function UmsaetzePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const { params, query } = readBreakdownParams(await searchParams);
  const b = await breakdown(org.id, query);
  const p = b.period;
  const revenue = b.by === "customers" || b.by === "products";
  const hrefWith = (over: Record<string, string | undefined>): string => listHref(BREAKDOWN_BASE, { ...params, ...over });
  const [single, many, countHeader] = COUNT[b.by];
  const countOf = (r: BreakdownRow): string => (r.quantityMilli !== null ? formatQuantity(r.quantityMilli) : r.count === null ? "" : String(r.count));

  const columns: DataColumn<BreakdownRow>[] = [
    {
      key: "name", header: HEADER[b.by], mobile: "title",
      cell: (r) => (r.href === null ? <span className={nameCellCls}>{r.name}</span> : <AllowedLink prefetch={false} href={r.href} className={`${nameCellCls} ${LINK}`}>{r.name}</AllowedLink>),
    },
    {
      key: "count", header: countHeader, align: "right", mobile: "meta", cell: countOf,
      mobileCell: (r) => (r.quantityMilli !== null ? `Menge ${countOf(r)}` : r.count === null ? "" : `${r.count} ${r.count === 1 ? single : many}`),
    },
    { key: "cents", header: "Netto", mobile: "amount", cell: (r) => <span className="tabular font-medium">{formatCents(r.cents, r.currency)}</span> },
    { key: "previous", header: "Vorjahr", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{formatCents(r.previousCents, r.currency)}</span>, mobileCell: (r) => `Vorjahr ${formatCents(r.previousCents, r.currency)}` },
    { key: "change", header: "Unterschied", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{change(r.cents, r.previousCents, r.currency)}</span> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Umsätze und Ausgaben"
        subtitle="Womit du Geld verdienst und wofür du es ausgibst, im Vergleich zum Vorjahr."
        actions={<a href={listHref(`${BREAKDOWN_BASE}/csv`, params)} className={buttonClass("secondary", "sm")}>CSV herunterladen</a>}
      />
      <nav aria-label="Auswertung" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {BREAKDOWNS.map((by) => (
          <AllowedLink hide key={by} href={hrefWith({ nach: BY_PARAM[by], q: undefined })} aria-current={by === b.by ? "page" : undefined} className={`text-center ${buttonClass(by === b.by ? "primary" : "secondary")}`}>
            {BY_LABEL[by]}
          </AllowedLink>
        ))}
      </nav>
      <div className="space-y-3">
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
        {p.kind === "custom" ? null : (
          <div className="flex items-center gap-2">
            {p.prevStart ? <AllowedLink hide href={hrefWith({ von: p.prevStart })} aria-label="Zeitraum davor" className={buttonClass("secondary", "sm")}>←</AllowedLink> : null}
            <span className="min-w-24 text-center text-sm font-medium text-ink">{p.label}</span>
            {p.nextStart ? <AllowedLink hide href={hrefWith({ von: p.nextStart })} aria-label="Zeitraum danach" className={buttonClass("secondary", "sm")}>→</AllowedLink> : null}
          </div>
        )}
        </div>
        <form method="get" action={BREAKDOWN_BASE} className="grid grid-cols-2 items-end gap-3 text-sm sm:flex sm:flex-wrap">
          {params.nach ? <input type="hidden" name="nach" value={params.nach} /> : null}
          {params.zeitraum ? <input type="hidden" name="zeitraum" value={params.zeitraum} /> : null}
          {p.kind === "custom" ? (
            <>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-ink-soft">Von</span>
                <input key={p.fromDay} type="date" name="von" defaultValue={p.fromDay} className={`w-full min-w-0 ${filterInputCls}`} />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-ink-soft">Bis</span>
                <input key={p.toDay} type="date" name="bis" defaultValue={p.toDay} className={`w-full min-w-0 ${filterInputCls}`} />
              </label>
            </>
          ) : params.von ? <input type="hidden" name="von" value={params.von} /> : null}
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Suche</span>
            <input key={params.q} type="search" name="q" defaultValue={params.q} maxLength={100} placeholder={HEADER[b.by]} className={`w-full min-w-0 ${filterInputCls}`} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Sortieren</span>
            <select key={params.sort} name="sort" defaultValue={params.sort ?? "amount"} className={`w-full min-w-0 ${filterInputCls}`}>
              <option value="amount">Höchster Betrag</option>
              <option value="change">Größter Unterschied</option>
              <option value="name">Name</option>
            </select>
          </label>
          <button type="submit" className={`col-span-2 ${buttonClass("secondary")}`}>Anzeigen</button>
        </form>
      </div>

      <Card title={`${BY_LABEL[b.by]}, ${p.label}`}>
        {b.totals.map((t) => (
          <div key={t.currency} className="mb-4 grid gap-4 border-b border-rule pb-4 sm:grid-cols-3">
            <Kpi label={`${revenue ? "Umsatz" : "Ausgaben"} netto${b.totals.length > 1 ? ` in ${t.currency}` : ""}`} value={formatCents(t.cents, t.currency)} />
            <Kpi label="Vorjahr" value={formatCents(t.previousCents, t.currency)} hint={p.previousLabel} />
            <Kpi label="Unterschied" value={<span className="text-base">{change(t.cents, t.previousCents, t.currency)}</span>} />
          </div>
        ))}
        <DataTable
          rows={b.rows}
          columns={columns}
          rowKey={(r) => `${r.currency}|${r.key}`}
          empty={{ text: params.q ? "Nichts gefunden." : "In diesem Zeitraum und im Vorjahr gibt es dazu nichts." }}
          caption={`${BY_LABEL[b.by]}, ${p.label}`}
        />
        <Pagination basePath={BREAKDOWN_BASE} searchParams={params} total={b.rowCount} limit={BREAKDOWN_PAGE_SIZE} offset={query.offset ?? 0} />
      </Card>

      <Card title="So wird gerechnet">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {p.running ? <li>Der Zeitraum läuft noch. Das Vorjahr zählt deshalb auch nur bis zum gleichen Tag.</li> : null}
          {revenue ? (
            <li>Festgeschriebene Rechnungen nach Rechnungsdatum, ohne Umsatzsteuer. Gutschriften und Stornos sind abgezogen.</li>
          ) : b.by === "suppliers" ? (
            <li>Belege nach Belegdatum, ohne Vorsteuer. Ausgaben ohne Beleg, zum Beispiel Bankgebühren, stehen nur unter „Ausgaben je Kategorie“.</li>
          ) : (
            <li>{b.fromLedger ? "Aus der Buchhaltung. Noch nicht gebuchte Belege kommen dazu." : "Aus deinen Belegen, weil in diesem Zeitraum noch nichts gebucht ist."} Der Klick auf eine Kategorie zeigt die Belege dazu. Buchungen ohne Beleg findest du im Journal.</li>
          )}
          {b.withoutData > 0 ? <li>{b.withoutData === 1 ? "1 Beleg hat" : `${b.withoutData} Belege haben`} noch kein Datum oder keinen Betrag und {b.withoutData === 1 ? "fehlt" : "fehlen"} hier.</li> : null}
        </ul>
      </Card>
    </div>
  );
}
