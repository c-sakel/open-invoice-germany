import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { reportFileHref } from "@/components/accounting/report/result-ui";
import { PrintButton } from "@/components/accounting/report/PrintButton";
import { Pagination } from "@/components/list/Pagination";
import { OPEN_BASE, filterInputCls, readOpenParams, type SearchParams } from "@/components/reporting/open-items-ui";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { AGE_BUCKETS, AGE_LABEL, OPEN_PAGE_SIZE, openItems, type OpenGroup, type OpenSide } from "@/domain/reporting/open-items";
import { formatIsoDayDe } from "@/lib/iso-day";
import { listHref } from "@/lib/list-query";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const LINK = "font-medium text-pen hover:underline";
/** Mehr Zeilen je Kontakt nur in der Druckansicht und der CSV-Datei. */
const ITEMS_SHOWN = 100;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function Group({ g, side }: { g: OpenGroup; side: OpenSide }) {
  const receivable = side === "RECEIVABLE";
  const items = g.items.slice(0, ITEMS_SHOWN);
  const oldest = Math.max(...g.items.map((i) => i.overdueDays));
  const href = (id: string): string => (receivable ? `/rechnungen/${id}` : `/eingang/${id}`);
  return (
    <details className="group border-b border-rule text-sm">
      <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 py-2 hover:bg-well [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-ink-muted transition-transform group-open:rotate-90">›</span>
        <span className="min-w-0">
          <span className="block font-medium text-ink [overflow-wrap:anywhere]">{g.name}</span>
          <span className="block text-ink-muted">
            {plural(g.items.length, "Rechnung", "Rechnungen")}
            {oldest > 0 ? `, ${g.items.length > 1 ? "älteste " : ""}${plural(oldest, "Tag", "Tage")} überfällig` : ""}
          </span>
        </span>
        <span className="tabular text-right">
          {g.totals.map((t) => (
            <span key={t.currency} className="block">
              <span className="font-medium text-ink">{formatCents(t.openCents, t.currency)}</span>
              {t.overdueCents > 0 ? <span className="block text-stamp">überfällig {formatCents(t.overdueCents, t.currency)}</span> : null}
            </span>
          ))}
        </span>
      </summary>
      <div className="pb-3 pl-6">
        {g.contactId !== null ? (
          <p className="mb-1">
            <AllowedLink href={`/kunden/${g.contactId}`} className={LINK}>Kontakt öffnen</AllowedLink>
          </p>
        ) : null}
        <ul className="divide-y divide-rule">
          {items.map((i) => (
            <li key={i.id} className="flex items-start justify-between gap-3 py-2">
              <span className="min-w-0">
                <AllowedLink prefetch={false} href={href(i.id)} className={`${LINK} [overflow-wrap:anywhere]`}>{i.number ?? "Ohne Nummer"}</AllowedLink>
                <span className="block text-ink-muted">
                  {i.issueDay === null ? "" : `vom ${formatIsoDayDe(i.issueDay)}, `}
                  {i.dueDay === null ? "ohne Fälligkeit" : `fällig ${formatIsoDayDe(i.dueDay)}`}
                  {i.overdueDays > 0 ? `, seit ${plural(i.overdueDays, "Tag", "Tagen")}` : ""}
                </span>
              </span>
              <span className="tabular shrink-0 text-right">
                <span className={i.overdueDays > 0 ? "text-stamp" : "text-ink"}>{formatCents(i.openCents, i.currency)}</span>
                {i.openCents !== i.totalCents ? <span className="block text-ink-muted">von {formatCents(i.totalCents, i.currency)}</span> : null}
              </span>
            </li>
          ))}
        </ul>
        {items.length < g.items.length ? <p className="pt-2 text-ink-muted">Und {g.items.length - items.length} weitere. Alle stehen in der CSV-Datei.</p> : null}
        {g.creditItems.length > 0 ? (
          <p className="pt-2 text-ink-soft">
            Gutschriften, nicht abgezogen:{" "}
            {g.creditItems.slice(0, 10).map((c, n) => (
              <span key={c.id}>
                {n > 0 ? ", " : ""}
                <AllowedLink prefetch={false} href={href(c.id)} className={LINK}>{c.number ?? "ohne Nummer"}</AllowedLink> ({formatCents(c.cents, c.currency)})
              </span>
            ))}
            {g.creditItems.length > 10 ? ` und ${g.creditItems.length - 10} weitere` : ""}
          </p>
        ) : null}
      </div>
    </details>
  );
}

/** Alle Posten als eine schlichte Tabelle: auch mit tausenden Zeilen druckbar, der Kopf wiederholt sich auf jeder Seite. */
function PrintTable({ groups, side }: { groups: readonly OpenGroup[]; side: OpenSide }) {
  return (
    <table className="w-full text-[0.8125rem]">
      <caption className="sr-only">Offene Posten je {side === "RECEIVABLE" ? "Kunde" : "Lieferant"}</caption>
      <thead>
        <tr className="border-b border-rule-strong text-left text-ink-muted">
          <th scope="col" className="py-1 pr-2 font-medium">Nummer</th>
          <th scope="col" className="hidden py-1 pr-2 font-medium sm:table-cell print:table-cell">Datum</th>
          <th scope="col" className="py-1 pr-2 font-medium">Fällig</th>
          <th scope="col" className="hidden py-1 pr-2 text-right font-medium sm:table-cell print:table-cell">Tage überfällig</th>
          <th scope="col" className="py-1 text-right font-medium">Offen</th>
        </tr>
      </thead>
      {groups.map((g) => (
        <tbody key={g.key} className="break-inside-avoid border-b border-rule">
          <tr>
            <th scope="rowgroup" colSpan={5} className="pt-2 text-left font-semibold text-ink [overflow-wrap:anywhere]">
              {g.name}: {g.totals.map((t) => formatCents(t.openCents, t.currency)).join(" und ")}
            </th>
          </tr>
          {g.items.map((i) => (
            <tr key={i.id}>
              <td className="py-0.5 pr-2 [overflow-wrap:anywhere]">{i.number ?? "Ohne Nummer"}</td>
              <td className="hidden py-0.5 pr-2 sm:table-cell print:table-cell">{i.issueDay === null ? "" : formatIsoDayDe(i.issueDay)}</td>
              <td className="py-0.5 pr-2">{i.dueDay === null ? "" : formatIsoDayDe(i.dueDay)}</td>
              <td className="tabular hidden py-0.5 pr-2 text-right sm:table-cell print:table-cell">{i.overdueDays > 0 ? i.overdueDays : ""}</td>
              <td className="tabular py-0.5 text-right">{formatCents(i.openCents, i.currency)}</td>
            </tr>
          ))}
          {g.credits.map((c) => (
            <tr key={c.currency} className="text-ink-soft">
              <td colSpan={5} className="pb-1">Gutschriften, nicht abgezogen: {formatCents(c.cents, c.currency)}</td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

export default async function OffenePostenPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const { params, query, print } = readOpenParams(await searchParams);
  const r = await openItems(org.id, query, { all: print });
  const receivable = r.side === "RECEIVABLE";
  const values = { ...params };
  const hrefWith = (over: Record<string, string | undefined>): string => listHref(OPEN_BASE, { ...values, ...over });
  const title = receivable ? "Kunden schulden mir" : "Ich schulde Lieferanten";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Offene Posten"
        subtitle={print ? `${org.legalName}: ${title}, Stand ${formatIsoDayDe(r.asOf)}` : "Wer wem noch wie viel schuldet, und seit wann."}
        backHref={print ? hrefWith({}) : undefined}
        actions={
          <span className="flex flex-wrap gap-2 print:hidden">
            <a href={listHref(`${OPEN_BASE}/csv`, values)} className={buttonClass("secondary", "sm")}>CSV herunterladen</a>
            <a href={reportFileHref("offene-posten", "pdf", { year: Number(r.asOf.slice(0, 4)), asOf: r.asOf })} target="_blank" rel="noopener" className={buttonClass("secondary", "sm")}>PDF öffnen</a>
            {print ? <PrintButton /> : <AllowedLink hide href={hrefWith({ druck: "1" })} className={buttonClass("secondary", "sm")}>Druckansicht</AllowedLink>}
          </span>
        }
      />
      {print ? null : (
        <>
          <nav aria-label="Richtung" className="flex flex-wrap gap-2">
            <AllowedLink hide href={hrefWith({ wer: undefined })} aria-current={receivable ? "page" : undefined} className={buttonClass(receivable ? "primary" : "secondary")}>Kunden schulden mir</AllowedLink>
            <AllowedLink hide href={hrefWith({ wer: "lieferanten" })} aria-current={receivable ? undefined : "page"} className={buttonClass(receivable ? "secondary" : "primary")}>Ich schulde Lieferanten</AllowedLink>
          </nav>
          <form method="get" action={OPEN_BASE} className="grid grid-cols-2 items-end gap-3 text-sm sm:flex sm:flex-wrap">
            {params.wer ? <input type="hidden" name="wer" value={params.wer} /> : null}
            <label className="col-span-2 flex min-w-0 flex-col gap-1">
              <span className="font-medium text-ink-soft">Suche</span>
              <input key={params.q} type="search" name="q" defaultValue={params.q} maxLength={100} placeholder="Name oder Nummer" className={`w-full sm:w-64 ${filterInputCls}`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-medium text-ink-soft">Stichtag</span>
              <input key={r.asOf} type="date" name="stichtag" defaultValue={r.asOf} max={r.today} className={`w-full min-w-0 ${filterInputCls}`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-medium text-ink-soft">Sortieren</span>
              <select key={params.sort} name="sort" defaultValue={params.sort ?? "amount"} className={`w-full min-w-0 ${filterInputCls}`}>
                <option value="amount">Höchster Betrag</option>
                <option value="overdue">Am meisten überfällig</option>
                <option value="name">Name</option>
              </select>
            </label>
            <button type="submit" className={`col-span-2 ${buttonClass("secondary")}`}>Anzeigen</button>
          </form>
        </>
      )}

      {r.totals.map((t) => (
        <Card key={t.currency} title={r.totals.length > 1 ? `${title} in ${t.currency}` : title}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Kpi label="Offen" value={formatCents(t.openCents, t.currency)} hint={plural(t.count, "Rechnung", "Rechnungen")} />
            <Kpi label="Davon überfällig" value={formatCents(t.overdueCents, t.currency)} tone={t.overdueCents > 0 ? "stamp" : "default"} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-rule pt-3 text-sm sm:grid-cols-5">
            {AGE_BUCKETS.map((b) => (
              <div key={b} className={b === "NOT_DUE" ? "col-span-2 sm:col-span-1" : undefined}>
                <dt className="text-[0.8125rem] text-ink-muted">{AGE_LABEL[b]}</dt>
                <dd className={`tabular font-medium ${b === "D90_PLUS" && t.buckets[b] > 0 ? "text-stamp" : "text-ink"}`}>{formatCents(t.buckets[b], t.currency)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ))}

      {r.groupCount === 0 ? (
        <EmptyState text={params.q ? "Nichts gefunden. Versuche einen anderen Namen oder eine andere Nummer." : receivable ? "Am Stichtag schuldet dir kein Kunde etwas." : "Am Stichtag ist keine Lieferantenrechnung offen."} />
      ) : (
        <Card title={plural(r.groupCount, receivable ? "Kunde" : "Lieferant", receivable ? "Kunden" : "Lieferanten")}>
          {print ? <PrintTable groups={r.groups} side={r.side} /> : r.groups.map((g) => <Group key={g.key} g={g} side={r.side} />)}
          {print ? null : <Pagination basePath={OPEN_BASE} searchParams={values} total={r.groupCount} limit={OPEN_PAGE_SIZE} offset={query.offset ?? 0} />}
        </Card>
      )}

      <Card title="Gut zu wissen">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {r.credits.map((c) => (
            <li key={c.currency}>
              {receivable ? "Gutschriften und Erstattungen an Kunden" : "Gutschriften von Lieferanten"}: {formatCents(c.cents, c.currency)} aus {plural(c.count, "Beleg", "Belegen")}. Sie sind oben nicht abgezogen, denn das Programm weiß nicht, ob das Geld schon geflossen ist.
            </li>
          ))}
          {r.asOf < r.today ? <li>Stand am Abend des {formatIsoDayDe(r.asOf)}. Spätere Zahlungen und Stornos zählen noch nicht.</li> : null}
          {receivable ? null : <li>Noch nicht gebuchte Rechnungen zählen voll, bis du sie als bezahlt markierst. Quittungen gelten als bezahlt.</li>}
          {r.withoutData > 0 ? <li>{r.withoutData === 1 ? "1 Beleg hat" : `${r.withoutData} Belege haben`} noch kein Datum oder keinen Betrag und {r.withoutData === 1 ? "fehlt" : "fehlen"} hier. <AllowedLink href="/eingang" className={LINK}>Belege ansehen</AllowedLink></li> : null}
          <li>Beträge in verschiedenen Währungen werden nie zusammengezählt.</li>
        </ul>
      </Card>
    </div>
  );
}
