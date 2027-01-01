import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { CHART_COLORS } from "@/components/charts/types";
import { ResponsiveBarChart } from "@/components/dashboard/ResponsiveBarChart";
import { BalanceForm } from "@/components/forecast/BalanceForm";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { Kpi } from "@/components/ui/Kpi";
import { cashForecast } from "@/domain/forecast/forecast";
import type { ForecastItem } from "@/domain/forecast/weeks";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const short = (day: string) => formatIsoDayDe(day).slice(0, 6);
const signed = (cents: number) => `${cents > 0 ? "+" : "−"}${formatCents(Math.abs(cents))}`;
const LINK = "font-medium text-pen hover:underline [overflow-wrap:anywhere]";

function Items({ rows, late = false }: { rows: ForecastItem[]; late?: boolean }) {
  return (
    <ul className="divide-y divide-rule text-sm">
      {rows.map((i, n) => (
        <li key={`${i.href}|${i.day}|${n}`} className="flex items-start justify-between gap-3 py-2">
          <span className="min-w-0">
            <AllowedLink href={i.href} className={LINK}>{i.label}</AllowedLink>
            <span className="block text-ink-muted">
              {late ? "fällig seit " : ""}{formatIsoDayDe(i.day)}
              {i.note ? ` · ${i.note}` : ""}
            </span>
          </span>
          <span className={`tabular shrink-0 ${i.cents > 0 && !late ? "text-ledger" : "text-ink"}`}>{late ? formatCents(i.cents) : signed(i.cents)}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function GeldvorschauPage() {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const f = await cashForecast(org.id);
  const header = <PageHeader title="Geldvorschau" subtitle="Schätzung für die nächsten drei Monate aus dem, was hier schon eingetragen ist." />;
  if (f.balance === null) {
    return (
      <div className="space-y-6">
        {header}
        <Card title="Wie viel Geld ist gerade auf deinen Bankkonten?">
          <p className="mb-4 max-w-prose text-sm text-ink-soft">
            Ohne den heutigen Stand gibt es keine Vorschau. Liest du Kontoauszüge unter <Link href="/bankabgleich" className={LINK}>Zahlungen</Link> ein, kommt er von dort.
          </p>
          <BalanceForm />
        </Card>
      </div>
    );
  }
  const lowest = f.weeks.reduce((low, w) => (w.endCents < low.endCents ? w : low));
  const last = f.weeks.at(-1)!;
  const overdue = f.overdueInvoices.reduce((sum, i) => sum + i.cents, 0);

  return (
    <div className="space-y-6">
      {header}
      {lowest.endCents < 0 ? (
        <p role="alert" className="rounded-md bg-stamp-tint/12 px-4 py-3 text-sm text-ink">
          <span className="font-medium">Das Geld könnte knapp werden.</span> In der Woche ab {formatIsoDayDe(f.weeks.find((w) => w.endCents < 0)!.from)} läge der Kontostand erstmals unter null.
        </p>
      ) : null}
      <Card>
        <div className="grid gap-5 sm:grid-cols-3">
          <Kpi label="Heute" value={formatCents(f.balance.totalCents)} hint={f.balance.asOf === f.today ? null : `Bankstand vom ${formatIsoDayDe(f.balance.asOf)}`} />
          <Kpi label="Tiefster Stand (geschätzt)" value={formatCents(lowest.endCents)} tone={lowest.endCents < 0 ? "stamp" : "default"} hint={`Ende der Woche bis ${formatIsoDayDe(lowest.to)}`} />
          <Kpi label={`Am ${formatIsoDayDe(last.to)} (geschätzt)`} value={formatCents(last.endCents)} tone={last.endCents < 0 ? "stamp" : "default"} />
        </div>
      </Card>
      <Card title="Geschätzter Kontostand je Woche">
        <ResponsiveBarChart
          title="Geschätzter Kontostand am Ende jeder Woche"
          seriesLabel="Kontostand (geschätzt)"
          hideTitle
          data={f.weeks.map((w) => ({ label: short(w.to), value: w.endCents, valueLabel: formatCents(w.endCents), ...(w.endCents < 0 ? { color: CHART_COLORS.overdue } : {}) }))}
        />
        <div className="mt-4">
          <div aria-hidden="true" className="hidden grid-cols-[1fr_8rem_8rem_8rem] gap-3 border-b border-rule pb-2 pl-5 text-xs text-ink-muted sm:grid">
            <span>Woche</span>
            <span className="text-right">Eingänge</span>
            <span className="text-right">Ausgänge</span>
            <span className="text-right">Stand danach</span>
          </div>
          {f.weeks.map((w) => (
            <details key={w.from} className="group border-b border-rule text-sm">
              <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[1rem_1fr_auto] items-center gap-x-1 gap-y-0.5 py-2 hover:bg-well sm:grid-cols-[1rem_1fr_8rem_8rem_8rem] sm:gap-x-3 [&::-webkit-details-marker]:hidden">
                <span aria-hidden="true" className="text-ink-muted transition-transform group-open:rotate-90">›</span>
                <span className="font-medium text-ink">{short(w.from)} bis {short(w.to)}</span>
                <span className="tabular col-start-2 row-start-2 text-ink-muted sm:hidden">
                  {w.items.length === 0 ? "nichts erwartet" : null}
                  {w.inCents > 0 ? <span className="text-ledger">+{formatCents(w.inCents)}</span> : null}
                  {w.inCents > 0 && w.outCents > 0 ? " · " : null}
                  {w.outCents > 0 ? `−${formatCents(w.outCents)}` : null}
                </span>
                <span className={`tabular hidden text-right sm:block ${w.inCents > 0 ? "text-ledger" : "text-ink-muted"}`}>{w.inCents > 0 ? `+${formatCents(w.inCents)}` : "–"}</span>
                <span className="tabular hidden text-right text-ink-muted sm:block">{w.outCents > 0 ? `−${formatCents(w.outCents)}` : "–"}</span>
                <span className={`tabular col-start-3 row-span-2 row-start-1 text-right font-medium sm:col-start-auto sm:row-span-1 sm:row-start-auto ${w.endCents < 0 ? "text-stamp" : "text-ink"}`}><span className="sr-only">Stand danach </span>{formatCents(w.endCents)}</span>
              </summary>
              <div className="pb-3 pl-5">{w.items.length === 0 ? <p className="text-ink-muted">Nichts erwartet.</p> : <Items rows={w.items} />}</div>
            </details>
          ))}
        </div>
      </Card>
      {f.overdueInvoices.length > 0 ? (
        <Card title={`Nicht eingerechnet: ${formatCents(overdue)} überfällige Rechnungen`}>
          <p className="mb-2 text-sm text-ink-soft">Wann dieses Geld kommt, ist offen. Deshalb zählt es oben nicht mit.</p>
          <details>
            <summary className="cursor-pointer text-sm font-medium text-ink">{f.overdueInvoices.length === 1 ? "1 Rechnung" : `${f.overdueInvoices.length} Rechnungen`} ansehen</summary>
            <Items rows={f.overdueInvoices} late />
          </details>
        </Card>
      ) : null}
      <Card title="So wird gerechnet">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {f.balance.parts.map((p) => (
            <li key={`${p.kind}|${p.label}`}>
              {p.kind === "CASH" ? "Kasse" : "Bankkonto"} {p.label}: {formatCents(p.cents)}{p.kind === "CASH" ? "" : `, Stand ${formatIsoDayDe(p.asOf)}`}
            </li>
          ))}
          {f.hints.map((h) => <li key={h}>{h}</li>)}
          <li>
            Löhne, Einkommensteuer, Kredite und Privatentnahmen fehlen, solange du sie nicht als <Link href="/buchhaltung/regelmaessig" className={LINK}>regelmäßige Ausgabe</Link> anlegst.
          </li>
        </ul>
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-ink">Kontostand selbst eintragen</summary>
          <div className="mt-3"><BalanceForm /></div>
        </details>
      </Card>
    </div>
  );
}
