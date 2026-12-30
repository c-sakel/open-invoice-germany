/** Das Wichtigste zum Beleg auf einen Blick. Fehlende Angaben stehen als „fehlt“ da, nicht als leeres Feld. */
export interface IncomingFactsView {
  supplier: string | null;
  number: string | null;
  /** Bei Quittungen und Eigenbelegen ist keine Nummer noetig: Dann fehlt auch keine. */
  numberRequired: boolean;
  issueDay: string | null;
  dueDay: string | null;
  gross: string | null;
  status: string;
  /** Angaben stammen aus der Erfassung von Hand. */
  manual: boolean;
}

export function IncomingFacts({ facts }: { facts: IncomingFactsView }) {
  const rows: [string, string | null][] = [
    ...(facts.number !== null || facts.numberRequired ? [["Nummer", facts.number] as [string, string | null]] : []),
    ["Datum", facts.issueDay],
    ...(facts.dueDay ? [["Fällig", facts.dueDay] as [string, string]] : []),
    ["Status", facts.status],
  ];
  return (
    // Ziel des Fokus nach dem Speichern der Angaben.
    <section id="beleg-kurz" tabIndex={-1} aria-label="Beleg auf einen Blick" className="rounded-[var(--radius-card)] border border-rule bg-sheet p-4 text-sm outline-none">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{facts.supplier ?? "Lieferant fehlt"}</p>
        <p className="text-lg font-semibold tabular-nums text-ink">
          <span className="sr-only">Brutto </span>
          {facts.gross ?? <span className="text-sm font-normal text-ink-muted">Betrag fehlt</span>}
        </p>
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-ink-muted">{label}</dt>
            <dd className="text-ink [overflow-wrap:anywhere]">{value ?? "fehlt"}</dd>
          </div>
        ))}
      </dl>
      {facts.manual ? <p className="mt-2 text-xs text-ink-muted">Von Hand erfasst, nicht aus der Datei gelesen.</p> : null}
    </section>
  );
}
