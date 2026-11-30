import Link from "next/link";
import type { EuerBreakdownItem, EuerReport, EuerReportLine } from "@/domain/accounting/report/euer/report";
import { originLabel } from "../accounting-ui";
import { eur, journalHref } from "./report-ui";

const SECTION_TITLE: Readonly<Record<string, string>> = {
  BE: "Betriebseinnahmen",
  BA: "Betriebsausgaben",
  BA_BESCHRAENKT: "Beschränkt abziehbare Betriebsausgaben",
  ENTNAHME_EINLAGE: "Entnahmen und Einlagen",
};

const COLUMN_TEXT: Readonly<Record<string, string>> = { ABZ: "abziehbar", NICHT_ABZ: "nicht abziehbar" };

/** Aufriss einer Zeile: je Buchung die Wirkung (Haben-positiv: Einnahmen +, Ausgaben −) mit Link ins Journal. */
export function Breakdown({ items, label }: { items: readonly EuerBreakdownItem[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <details className="mt-1 print:hidden">
      <summary className="cursor-pointer text-xs text-pen hover:underline">{`Aufriss (${items.length}) – ${label}`}</summary>
      <table className="mt-1 w-full text-xs">
        <caption className="sr-only">{`Aufriss ${label}`}</caption>
        <thead className="text-ink-muted">
          <tr>
            <th className="py-1 pr-3 text-left font-medium">Buchung</th>
            <th className="py-1 pr-3 text-left font-medium">Tag</th>
            <th className="py-1 pr-3 text-left font-medium">Herkunft</th>
            <th className="py-1 pr-3 text-left font-medium">Kategorie</th>
            <th className="py-1 text-right font-medium">Wirkung</th>
          </tr>
        </thead>
        <tbody>
          {items.map((b, i) => (
            <tr key={`${b.entryId}-${b.settledEntryId ?? ""}-${b.categoryKey ?? ""}-${b.euerKey ?? ""}-${b.source}-${i}`} className="border-t border-rule">
              <td className="py-1 pr-3">
                <Link href={journalHref(b.bookingDate)} className="font-medium text-pen hover:underline">
                  {b.journalNumber}
                </Link>
                {b.settled !== null && <span className="block text-ink-muted">{`gleicht ${b.settled.journalNumber} aus`}</span>}
              </td>
              <td className="py-1 pr-3 tabular-nums">{b.bookingDate}</td>
              <td className="py-1 pr-3">
                {originLabel(b.origin)}
                {b.source === "DISTRIBUTED" && <span className="block text-ink-muted">anteilig verteilt</span>}
                {b.redistributed && <span className="block text-ink-muted">neu verteilt</span>}
                {b.yearShifted && <span className="block text-ink-muted">Jahr nach 10-Tage-Regel</span>}
              </td>
              <td className="py-1 pr-3">{b.categoryKey ?? b.euerKey ?? ""}</td>
              <td className="py-1 text-right tabular-nums">{eur(b.amountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function lineLabel(l: EuerReportLine): string {
  if (l.kind === "KEY") return `Schlüssel ${l.euerKey ?? ""}`;
  return l.text ?? (l.kind === "PRIVATE" ? (l.lineKey === "P:WITHDRAWAL" ? "Entnahmen" : "Einlagen") : "");
}

function Row({ l }: { l: EuerReportLine }) {
  const amount = l.formCents ?? l.amountCents;
  return (
    <tr className="align-top" data-line={l.lineKey}>
      <td className="px-3 py-2 tabular-nums">{l.line ?? ""}</td>
      <td className="px-3 py-2 tabular-nums">{l.kz ?? ""}</td>
      <td className="px-3 py-2">
        <span>{lineLabel(l)}</span>
        {l.column !== null && l.kind === "LINE" && <span className="ml-2 text-xs text-ink-muted">{COLUMN_TEXT[l.column]}</span>}
        {l.verified === false && <span className="ml-2 rounded bg-well px-1.5 py-0.5 text-xs font-medium text-stamp">ungeprüft</span>}
        {l.basis !== null && <span className="block text-xs text-ink-muted">{l.basis}</span>}
        <Breakdown items={l.breakdown} label={lineLabel(l)} />
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{eur(amount)}</td>
    </tr>
  );
}

/** EÜR je Zeile der Anlage (Werte wie im Vordruck: Euro und Cent) mit Aufriss, Summen und Klärposten. */
export function EuerTable({ report }: { report: EuerReport }) {
  const sections = ["BE", "BA", "BA_BESCHRAENKT", "ENTNAHME_EINLAGE"] as const;
  const keyLines = report.lines.filter((l) => l.kind === "KEY");
  const t = report.totals;
  return (
    <div className="space-y-6">
      {sections.map((s) => {
        const rows = report.lines.filter((l) => (l.kind === "LINE" || l.kind === "PRIVATE") && (l.section ?? "ENTNAHME_EINLAGE") === s);
        if (rows.length === 0) return null;
        return (
          <section key={s} aria-labelledby={`euer-${s}`}>
            <h2 id={`euer-${s}`} className="mb-2 text-base font-semibold">
              {SECTION_TITLE[s]}
            </h2>
            <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <caption className="sr-only">{SECTION_TITLE[s]}</caption>
                <thead className="border-b border-rule text-xs text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Zeile</th>
                    <th className="px-3 py-2 font-medium">Kz</th>
                    <th className="px-3 py-2 font-medium">Bezeichnung</th>
                    <th className="px-3 py-2 text-right font-medium">Betrag (EUR)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {rows.map((l) => (
                    <Row key={l.lineKey} l={l} />
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      {keyLines.length > 0 && (
        <section aria-labelledby="euer-keys">
          <h2 id="euer-keys" className="mb-2 text-base font-semibold">
            Werte je EÜR-Schlüssel
          </h2>
          <p className="mb-2 text-sm text-ink-soft">Ohne Formulartabelle des Jahres ist keine Zuordnung zu den Zeilen der Anlage möglich; Haben-positiv (Einnahmen +, Ausgaben −).</p>
          <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)] print:shadow-none">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <caption className="sr-only">Werte je EÜR-Schlüssel</caption>
              <tbody className="divide-y divide-rule">
                {keyLines.map((l) => (
                  <Row key={l.lineKey} l={l} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {report.formAvailable && (
        <section aria-labelledby="euer-sum">
          <h2 id="euer-sum" className="mb-2 text-base font-semibold">
            Ergebnis
          </h2>
          <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none">
            <dt>Betriebseinnahmen</dt>
            <dd className="text-right tabular-nums">{eur(t.incomeCents)}</dd>
            <dt>abziehbare Betriebsausgaben</dt>
            <dd className="text-right tabular-nums">{eur(t.expensesCents)}</dd>
            <dt className="font-semibold">Überschuss</dt>
            <dd className="text-right font-semibold tabular-nums" data-total="surplus">
              {t.surplusCents === null ? "" : eur(t.surplusCents)}
            </dd>
            <dt className="text-ink-muted">nicht abziehbare Beträge (nicht im Überschuss)</dt>
            <dd className="text-right tabular-nums text-ink-muted">{eur(t.notDeductibleCents)}</dd>
            <dt className="text-ink-muted">Entnahmen</dt>
            <dd className="text-right tabular-nums text-ink-muted">{eur(t.withdrawalsCents)}</dd>
            <dt className="text-ink-muted">Einlagen</dt>
            <dd className="text-right tabular-nums text-ink-muted">{eur(t.depositsCents)}</dd>
          </dl>
        </section>
      )}

      {report.neutral.breakdown.length > 0 && (
        <section aria-labelledby="euer-neutral">
          <h2 id="euer-neutral" className="mb-1 text-base font-semibold">
            Neutrale Vorgänge
          </h2>
          <p className="text-sm text-ink-soft">Umbuchungen, Anlagenkäufe und Steuerschuld des Empfängers (§ 13b) wirken nicht auf das Ergebnis; sie stehen nur zur Abstimmung hier.</p>
          <Breakdown items={report.neutral.breakdown} label="neutrale Vorgänge" />
        </section>
      )}

      {report.clarifications.length > 0 && (
        <section aria-labelledby="euer-clarify" className="rounded-[var(--radius-card)] border border-stamp px-4 py-3">
          <h2 id="euer-clarify" className="mb-2 text-base font-semibold text-stamp">
            Klärposten
          </h2>
          <ul className="space-y-3 text-sm">
            {report.clarifications.map((c) => (
              <li key={c.code} data-clarify={c.code}>
                <span className="font-medium">{c.text}</span>
                <span className="ml-2 tabular-nums text-ink-soft">{`${eur(c.amountCents)} (${c.count} ${c.count === 1 ? "Wirkung" : "Wirkungen"})`}</span>
                <Breakdown items={c.breakdown} label={c.text} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
