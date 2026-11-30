import type { VatReturnReport } from "@/domain/accounting/report/vat/report";
import { dayLabel } from "../accounting-ui";
import { eur, euroWhole, vatJournalHref } from "./report-ui";
import Link from "next/link";

/**
 * USt-Voranmeldung je Zeile des Vordrucks: Bemessungsgrundlage in vollen Euro (Formularwert, mit dem Cent-Wert darunter),
 * Steuer in Euro und Cent; Fälligkeit, Zeile 49 (Kz 39) und Zeile 50 (Kz 83), Klärposten mit Link ins Journal.
 */
export function VatReturnTable({ report }: { report: VatReturnReport }) {
  // Abschnittsüberschrift nur dort, wo sie wechselt (Zeilen ohne eigene Überschrift gehören zur vorigen).
  const headings = report.lines.map((l) => l.heading);
  const showHeadingAt = headings.map((h, i) => h !== null && h !== (headings.slice(0, i).reverse().find((x) => x !== null) ?? null));
  return (
    <div className="space-y-6">
      <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none">
        <dt>Zeitraum</dt>
        <dd className="text-right tabular-nums">{`${dayLabel(report.from)} bis ${dayLabel(report.to)}`}</dd>
        <dt>Fälligkeit</dt>
        <dd className="text-right tabular-nums" data-due={report.due}>
          {dayLabel(report.due)}
        </dd>
        <dd className="col-span-2 text-xs text-ink-muted">{report.dueNote}</dd>
        {report.kz39Cents !== null && (
          <>
            <dt>Anrechnung Sondervorauszahlung (Zeile 49, Kz 39)</dt>
            <dd className="text-right tabular-nums" data-kz="39">
              {eur(report.kz39Cents)}
            </dd>
          </>
        )}
        {report.kz83Cents !== null && (
          <>
            <dt className="font-semibold">Verbleibende Vorauszahlung (Zeile 50, Kz 83)</dt>
            <dd className="text-right font-semibold tabular-nums" data-kz="83">
              {eur(report.kz83Cents)}
            </dd>
          </>
        )}
      </dl>

      {report.lines.length > 0 ? (
        <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <caption className="sr-only">{`Umsatzsteuer-Voranmeldung ${report.year} ${report.period}`}</caption>
            <thead className="border-b border-rule text-xs text-ink-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Zeile</th>
                <th className="px-3 py-2 font-medium">Kz</th>
                <th className="px-3 py-2 font-medium">Bezeichnung</th>
                <th className="px-3 py-2 text-right font-medium">Bemessungsgrundlage (volle Euro)</th>
                <th className="px-3 py-2 text-right font-medium">Steuer (EUR, Cent)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {report.lines.map((l, i) => {
                return (
                  <FragmentRows key={l.line} showHeading={showHeadingAt[i] === true} heading={l.heading}>
                    <tr className="align-top" data-line={l.line}>
                      <td className="px-3 py-2 tabular-nums">{l.line}</td>
                      <td className="px-3 py-2 tabular-nums">{[l.kz, l.taxKz].filter((k): k is number => k !== null).join(" / ")}</td>
                      <td className="px-3 py-2">
                        {l.text}
                        {!l.verified && <span className="ml-2 rounded bg-well px-1.5 py-0.5 text-xs font-medium text-stamp">ungeprüft</span>}
                        {l.notReported && <span className="block text-xs text-ink-muted">nicht ausgewiesen</span>}
                        {l.note !== null && <span className="block text-xs text-ink-muted">{l.note}</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {l.baseEuro !== null && !l.notReported ? (
                          <>
                            {euroWhole(l.baseEuro)}
                            {l.baseCents !== null && <span className="block text-xs text-ink-muted">{`(${eur(l.baseCents)})`}</span>}
                          </>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.taxCents !== null ? eur(l.taxCents) : ""}</td>
                    </tr>
                  </FragmentRows>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <section aria-labelledby="vat-kz">
          <h2 id="vat-kz" className="mb-2 text-base font-semibold">
            Summen je Kennzahl
          </h2>
          <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
            <table className="w-full min-w-[28rem] text-left text-sm">
              <caption className="sr-only">Summen je Kennzahl</caption>
              <thead className="border-b border-rule text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Kz</th>
                  <th className="px-3 py-2 text-right font-medium">Bemessungsgrundlage</th>
                  <th className="px-3 py-2 text-right font-medium">Steuer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {report.kz.map((k) => (
                  <tr key={k.kz}>
                    <td className="px-3 py-2 tabular-nums">{k.kz}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{eur(k.baseCents)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{eur(k.taxCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {report.notices.some((n) => n.kz !== undefined) && (
        <section aria-labelledby="vat-hints">
          <h2 id="vat-hints" className="mb-2 text-base font-semibold">
            Hinweise zu einzelnen Rechnungen
          </h2>
          <ul className="space-y-1 text-sm">
            {report.notices
              .filter((n) => n.kz !== undefined)
              .map((n, i) => (
                <li key={`${n.code}-${n.invoiceNumber ?? ""}-${i}`} className="rounded bg-well px-3 py-1.5">
                  <span className="font-medium">{`Kz ${n.kz}`}</span>
                  {n.invoiceNumber !== undefined && <span>{`, Rechnung ${n.invoiceNumber}`}</span>}
                  {n.targetPeriod !== undefined && <span>{`, zu melden in ${n.targetPeriod}`}</span>}
                  <span className="block text-xs text-ink-soft">{n.text}</span>
                </li>
              ))}
          </ul>
        </section>
      )}

      {report.clarifications.length > 0 && (
        <section aria-labelledby="vat-clarify" className="rounded-[var(--radius-card)] border border-stamp px-4 py-3">
          <h2 id="vat-clarify" className="mb-2 text-base font-semibold text-stamp">
            Klärposten
          </h2>
          <ul className="space-y-1 text-sm">
            {report.clarifications.map((c, i) => (
              <li key={`${c.journalEntryId}-${c.code}-${i}`} data-clarify={c.code}>
                {`Kz ${c.kz}: ${c.text} `}
                <Link href={vatJournalHref(report.year, report.period)} className="font-medium text-pen hover:underline print:hidden">
                  Zum Journal
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function FragmentRows({ showHeading, heading, children }: { showHeading: boolean; heading: string | null; children: React.ReactNode }) {
  return (
    <>
      {showHeading && (
        <tr className="bg-well">
          <th colSpan={5} scope="colgroup" className="px-3 py-1.5 text-left text-xs font-semibold text-ink-soft">
            {heading}
          </th>
        </tr>
      )}
      {children}
    </>
  );
}
