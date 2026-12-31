import Link from "next/link";
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { EmptyState } from "@/components/ui/EmptyState";
import type { JournalEntryView } from "@/domain/accounting/journal/read";
import { ReverseEntryButton } from "./ReverseEntryButton";
import { canReverseEntry, dayLabel, entryNumber, originHref, originLabel } from "./accounting-ui";

interface Props {
  entries: JournalEntryView[];
  /** Kontonummer -> Bezeichnung für die Zeilenansicht. */
  accountNames: ReadonlyMap<number, string>;
  /** Zahlungs-Id -> Rechnungs-Id für den Herkunftslink. */
  paymentInvoiceIds: ReadonlyMap<string, string>;
  /** Ids der Buchungen, deren Buchungsaufgabe von Hand gelöst oder bestätigt wurde. Fehlt die Angabe, ist die Ansicht rein lesend; mit Angabe erscheint "Gegenbuchen" bei erlaubter Herkunft. */
  reversibleIds?: ReadonlySet<string>;
  /** Einnahme ohne eigene Rechnung je Herkunfts-Id (Einnahme oder Zahlung). */
  incomeIds?: ReadonlyMap<string, string>;
}

/** Nur lesende Journalansicht: Zeile je Buchung, aufklappbar mit Konto, Soll/Haben, Betrag, Steuerschlüssel. Keine Bearbeitung; Gegenbuchen nur bei erlaubter Herkunft. */
export function JournalTable({ entries, accountNames, paymentInvoiceIds, incomeIds, reversibleIds }: Props) {
  if (entries.length === 0) return <EmptyState text="Keine Buchungen für diesen Filter." />;
  return (
    <div className="rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
      <div className="hidden grid-cols-[6rem_6.5rem_1fr_10rem_8rem] gap-3 border-b border-rule px-4 py-2 text-xs font-medium text-ink-muted sm:grid" aria-hidden="true">
        <span>Nr.</span>
        <span>Buchungsdatum</span>
        <span>Text</span>
        <span>Herkunft</span>
        <span className="text-right">Betrag</span>
      </div>
      <ul className="divide-y divide-rule">
        {entries.map((e) => {
          const href = originHref(e.origin, e.originId, paymentInvoiceIds, incomeIds);
          return (
            <li key={e.id}>
              <details className="group">
                <summary className="grid cursor-pointer grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm hover:bg-well sm:grid-cols-[6rem_6.5rem_1fr_10rem_8rem] sm:gap-y-0">
                  <span className="font-medium">{entryNumber(e.seq, e.fiscalYear)}</span>
                  <span className="order-3 text-ink-muted sm:order-none">{dayLabel(berlinDateKey(e.bookingDate))}</span>
                  <span className="order-4 col-span-2 sm:order-none sm:col-span-1">
                    {e.text}
                    {e.reversesEntryId && <span className="ml-1 rounded bg-well px-1.5 text-xs">Storno</span>}
                    {e.reversedById && <span className="ml-1 rounded bg-well px-1.5 text-xs">storniert</span>}
                  </span>
                  <span className="order-5 col-span-2 text-ink-soft sm:order-none sm:col-span-1">{originLabel(e.origin)}</span>
                  <span className="order-2 text-right tabular-nums sm:order-none">{formatCents(e.totalCents)}</span>
                </summary>
                <div className="space-y-2 bg-well px-4 py-3 text-sm">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[32rem] text-left">
                      <caption className="sr-only">Zeilen der Buchung {entryNumber(e.seq, e.fiscalYear)}</caption>
                      <thead className="text-xs text-ink-muted">
                        <tr>
                          <th className="py-1 pr-3 font-medium">Konto</th>
                          <th className="py-1 pr-3 font-medium">Soll/Haben</th>
                          <th className="py-1 pr-3 text-right font-medium">Betrag</th>
                          <th className="py-1 font-medium">Steuerschlüssel</th>
                        </tr>
                      </thead>
                      <tbody>
                        {e.lines.map((l) => (
                          <tr key={l.lineNo} className="border-t border-rule">
                            <td className="py-1 pr-3">
                              {l.accountNumber}
                              {accountNames.get(l.accountNumber) && <span className="ml-2 text-ink-soft">{accountNames.get(l.accountNumber)}</span>}
                            </td>
                            <td className="py-1 pr-3">{l.side === "D" ? "Soll" : "Haben"}</td>
                            <td className="py-1 pr-3 text-right tabular-nums">{formatCents(l.amountCents)}</td>
                            <td className="py-1">{l.taxCode ?? "–"}{l.vatKz ? ` (Kz ${l.vatKz})` : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="flex flex-wrap gap-x-4 text-xs text-ink-muted">
                    <span>Erfasst von {e.actor}</span>
                    {e.reason && <span>Grund: {e.reason}</span>}
                    {href && (
                      <Link href={href} className="font-medium text-pen hover:underline">
                        {href.startsWith("/einnahmen/") ? "Zur Einnahme" : e.origin === "INVOICE" ? "Zur Rechnung" : "Zur Rechnung der Zahlung"}
                      </Link>
                    )}
                  </p>
                  {reversibleIds !== undefined && canReverseEntry(e, reversibleIds.has(e.id)) && <ReverseEntryButton entryId={e.id} label={entryNumber(e.seq, e.fiscalYear)} />}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Warnkopf je unvollständigem Jahr (Buchführung begann im Jahr oder Vollständigkeit nicht bestätigt). */
export function PartialYearWarnings({ years }: { years: readonly number[] }) {
  return (
    <>
      {years.map((y) => (
        <div key={y} role="alert" className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">
          Das Jahr {y} ist unvollständig: Die Buchführung begann im Lauf des Jahres oder die Vollständigkeit ist nicht bestätigt. Summen können abweichen.
        </div>
      ))}
    </>
  );
}
