import { berlinDateKey } from "@/lib/berlin-time";
import { ZM_NOTICE_TEXT } from "@/domain/accounting/report/csv";
import type { ZmReport } from "@/domain/accounting/report/zm/report";
import { dayLabel } from "../accounting-ui";
import { ReportNotices } from "./ReportHeader";
import { ZM_CLARIFY_REASON_TEXT, ZM_ROUNDING_UNVERIFIED_TEXT, ZM_WARNING_TEXT, eur, euroWhole } from "./report-ui";

const KIND_TEXT: Readonly<Record<"L" | "S", string>> = { L: "Lieferung (innergemeinschaftlich)", S: "sonstige Leistung (§ 3a Abs. 2 UStG)" };

/** Zusammenfassende Meldung je USt-IdNr. und Art mit Klärposten, Warnungen und Hinweisen. Der CSV-Knopf ist bei Klärposten gesperrt. */
export function ZmTable({ report, csvHref, csvBlockedText }: { report: ZmReport; csvHref: string; csvBlockedText: string | null }) {
  const rows = report.rows.filter((r) => r.euro !== 0 || r.cents !== 0);
  return (
    <div className="space-y-6">
      <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none">
        <dt>Zeitraum</dt>
        <dd className="text-right tabular-nums">{`${dayLabel(berlinDateKey(report.from))} bis ${dayLabel(berlinDateKey(new Date(report.to.getTime() - 1)))}`}</dd>
        <dt>Abgabe bis</dt>
        <dd className="text-right tabular-nums" data-due={berlinDateKey(report.due)}>
          {dayLabel(berlinDateKey(report.due))}
        </dd>
      </dl>

      {!report.rounding.verified && (
        <p role="note" className="max-w-3xl rounded bg-well px-3 py-1.5 text-sm text-ink-soft" data-notice="ROUNDING_UNVERIFIED">
          {ZM_ROUNDING_UNVERIFIED_TEXT}
        </p>
      )}

      {report.warnings.length > 0 && (
        <ul className="max-w-3xl space-y-1 text-sm">
          {report.warnings.map((w, i) => (
            <li key={`${w.reason}-${i}`} role="alert" className="rounded border border-stamp px-3 py-1.5 text-stamp" data-warning={w.reason}>
              {ZM_WARNING_TEXT[w.reason]}
              {w.due !== null && ` Fälligkeit der Monatsmeldung: ${dayLabel(berlinDateKey(w.due))}.`}
            </li>
          ))}
        </ul>
      )}

      <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <caption className="sr-only">{`Zusammenfassende Meldung ${report.year} ${report.period}`}</caption>
          <thead className="border-b border-rule text-xs text-ink-muted">
            <tr>
              <th className="px-3 py-2 font-medium">USt-IdNr.</th>
              <th className="px-3 py-2 font-medium">Art</th>
              <th className="px-3 py-2 text-right font-medium">Betrag (volle Euro)</th>
              <th className="px-3 py-2 text-right font-medium">Betrag (Cent)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-3 text-ink-muted">
                  Keine meldepflichtigen Umsätze im Zeitraum.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={`${r.vatId}.${r.kind}`}>
                <td className="px-3 py-2 tabular-nums">{r.vatId}</td>
                <td className="px-3 py-2">{`${r.kind} – ${KIND_TEXT[r.kind]}`}</td>
                <td className="px-3 py-2 text-right tabular-nums">{euroWhole(r.euro)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-ink-muted">{eur(r.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3 print:hidden">
        {csvBlockedText === null ? (
          <a href={csvHref} className="inline-flex items-center rounded-[var(--radius-control)] bg-pen px-3.5 py-2 text-sm font-medium text-on-accent hover:bg-pen-strong/90">
            CSV für das BZSt-Portal herunterladen
          </a>
        ) : (
          <>
            <button type="button" disabled className="inline-flex cursor-not-allowed items-center rounded-[var(--radius-control)] bg-pen px-3.5 py-2 text-sm font-medium text-on-accent opacity-50">
              CSV für das BZSt-Portal herunterladen
            </button>
            <span role="status" className="text-sm text-stamp" data-csv-blocked>
              {csvBlockedText}
            </span>
          </>
        )}
        <a href={`${csvHref}&ansicht=pruef`} className="text-sm font-medium text-pen hover:underline">
          Prüfansicht als CSV
        </a>
      </div>

      {report.clarify.length > 0 && (
        <section aria-labelledby="zm-clarify" className="rounded-[var(--radius-card)] border border-stamp px-4 py-3">
          <h2 id="zm-clarify" className="mb-2 text-base font-semibold text-stamp">
            Klärposten
          </h2>
          <ul className="space-y-1 text-sm">
            {report.clarify.map((c, i) => (
              <li key={`${c.reason}-${c.kind}-${c.invoiceNumber ?? ""}-${i}`} data-clarify={c.reason}>
                {`${ZM_CLARIFY_REASON_TEXT[c.reason]} (${c.kind})`}
                {c.invoiceNumber !== null && `, Rechnung ${c.invoiceNumber}`}
                <span className="ml-2 tabular-nums text-ink-soft">{eur(c.cents)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ReportNotices notices={report.notices.map((n) => ({ code: n.code, text: n.invoiceNumber === null ? ZM_NOTICE_TEXT[n.code] : `${ZM_NOTICE_TEXT[n.code]} (Rechnung ${n.invoiceNumber})` }))} />
    </div>
  );
}
