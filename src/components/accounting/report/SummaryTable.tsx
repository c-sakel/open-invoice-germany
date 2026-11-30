import type { SummaryReport, SummaryRow } from "@/domain/accounting/report/summary";
import { eur } from "./report-ui";

const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"] as const;

function rowLabel(r: SummaryRow): string {
  return r.label ?? (r.categoryKey !== null ? r.categoryKey : r.line !== null ? `Zeile ${r.line}` : `Schlüssel ${r.euerKey ?? ""}`);
}

function Block({ title, rows, report }: { title: string; rows: readonly SummaryRow[]; report: SummaryReport }) {
  const showPrev = report.previous !== null;
  return (
    <section aria-labelledby={`sum-${title}`}>
      <h2 id={`sum-${title}`} className="mb-2 text-base font-semibold">
        {title}
      </h2>
      <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
        <table className="w-full min-w-[64rem] text-left text-xs">
          <caption className="sr-only">{title}</caption>
          <thead className="border-b border-rule text-ink-muted">
            <tr>
              <th className="px-2 py-2 font-medium">Kategorie</th>
              {MONTHS.map((m) => (
                <th key={m} className="px-2 py-2 text-right font-medium">
                  {m}
                </th>
              ))}
              <th className="px-2 py-2 text-right font-medium">Summe</th>
              {showPrev && <th className="px-2 py-2 text-right font-medium">Vorjahr</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {rows.length === 0 && (
              <tr>
                <td colSpan={showPrev ? 15 : 14} className="px-2 py-3 text-ink-muted">
                  Keine Werte.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.rowKey} data-row={r.rowKey}>
                <td className="px-2 py-1.5">{rowLabel(r)}</td>
                {r.monthsCents.map((c, i) => (
                  <td key={i} className="px-2 py-1.5 text-right tabular-nums">
                    {c === 0 ? "" : eur(c)}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-right font-medium tabular-nums">{eur(r.totalCents)}</td>
                {showPrev && <td className="px-2 py-1.5 text-right tabular-nums text-ink-muted">{r.previousTotalCents === null ? "" : eur(r.previousTotalCents)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Kurzauswertung: Einnahmen und Ausgaben je Kategorie und Monat, vorläufiges Ergebnis und Vorjahr (keine BWA). */
export function SummaryTable({ report }: { report: SummaryReport }) {
  const t = report.totals;
  const prev = report.previous;
  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-ink-soft">{report.header.note}</p>
      <Block title="Betriebseinnahmen" rows={report.rows.filter((r) => r.direction === "INCOME")} report={report} />
      <Block title="Betriebsausgaben" rows={report.rows.filter((r) => r.direction === "EXPENSE")} report={report} />
      <section aria-labelledby="sum-result">
        <h2 id="sum-result" className="mb-2 text-base font-semibold">
          Vorläufiges Ergebnis
        </h2>
        <dl className="grid max-w-xl grid-cols-[1fr_auto_auto] gap-x-6 gap-y-1 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none">
          <dt />
          <dd className="text-right text-xs text-ink-muted">{report.year}</dd>
          <dd className="text-right text-xs text-ink-muted">{prev === null ? "" : prev.year}</dd>
          <dt>Betriebseinnahmen</dt>
          <dd className="text-right tabular-nums">{eur(t.incomeCents)}</dd>
          <dd className="text-right tabular-nums text-ink-muted">{prev === null ? "" : eur(prev.incomeCents)}</dd>
          <dt>Betriebsausgaben</dt>
          <dd className="text-right tabular-nums">{eur(t.expensesCents)}</dd>
          <dd className="text-right tabular-nums text-ink-muted">{prev === null ? "" : eur(prev.expensesCents)}</dd>
          <dt className="font-semibold">Ergebnis</dt>
          <dd className="text-right font-semibold tabular-nums" data-total="result">
            {eur(t.resultCents)}
          </dd>
          <dd className="text-right tabular-nums text-ink-muted">{prev === null ? "" : eur(prev.resultCents)}</dd>
        </dl>
        {prev !== null && !prev.complete && <p className="mt-2 text-sm text-stamp">Das Vorjahr hat offene Klärposten oder ist unvollständig geladen.</p>}
        {prev === null && <p className="mt-2 text-sm text-ink-muted">Kein Vorjahr vorhanden.</p>}
      </section>
    </div>
  );
}
