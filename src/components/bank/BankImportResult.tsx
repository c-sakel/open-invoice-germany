import type { serializeBankImportResult } from "@/api/serializers/bank";
import { doubtfulText, type DoubtfulTransaction } from "@/domain/bank/doubtful";
import { IMPORT_WARNING_LABELS, skippedReasonLabel } from "./bank-view";

export type BankImportResultView = ReturnType<typeof serializeBankImportResult>;

/** Zweifelhafte Umsätze einzeln: nichts verschwindet und nichts entsteht doppelt, ohne genannt zu werden. */
export function DoubtfulList({ items, total }: { items: readonly DoubtfulTransaction[]; total: number }) {
  if (total === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">Bitte prüfen: {total} zweifelhafte Umsätze</p>
      <ul className="mt-1 text-ink-soft">
        {items.map((d, i) => (
          <li key={i}>{doubtfulText(d)}</li>
        ))}
        {total > items.length && <li>und {total - items.length} weitere</li>}
      </ul>
    </div>
  );
}

/** Ergebnis bzw. Vorschau eines Kontoauszug-Imports: neu, Duplikate, verworfen, Warnungen und Verwerfungsgruende. */
export function BankImportResult({ result, origin = "UPLOAD" }: { result: BankImportResultView; origin?: "UPLOAD" | "FINTS" }) {
  const imported = result.status === "imported";
  return (
    <section aria-label="Importergebnis" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <p className="font-medium text-ink">
        {imported ? "Importiert" : "Vorschau"} · {result.format} {result.schemaVersion} · Konto {result.accountIban}
        {origin === "FINTS" ? " · Herkunft: Kontoabruf" : ""}
      </p>
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-ink-soft">
        <li>
          <span className="font-medium text-ink">{result.importedCount}</span> neu
        </li>
        <li>
          <span className="font-medium text-ink">{result.duplicateCount}</span> Duplikate (bereits bekannt, übersprungen)
        </li>
        <li>
          <span className="font-medium text-ink">{result.skippedCount}</span> verworfen
        </li>
        {result.returnCount > 0 && (
          <li>
            <span className="font-medium text-ink">{result.returnCount}</span> Rückbuchungen
          </li>
        )}
      </ul>
      {result.supplement && (
        <p className="rounded-md border border-rule bg-surface px-3 py-2 text-ink-soft" aria-label="Nachlese">
          Nachlese: <span className="font-medium text-ink">{result.supplement.debits}</span> Belastungen (Ausgänge),{" "}
          <span className="font-medium text-ink">{result.supplement.credits}</span> Gutschriften (Eingänge)
          {result.supplement.ownReturns > 0 ? <>, davon <span className="font-medium text-ink">{result.supplement.ownReturns}</span> Rückgaben eigener Zahlungen</> : null} werden ergänzt. Bereits vorhandene Umsätze bleiben unverändert.
        </p>
      )}
      {result.duplicateOf && (
        <p className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-seal">
          Diese Datei wurde bereits importiert{result.duplicateOf.importedAt ? ` (${new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" }).format(new Date(result.duplicateOf.importedAt))})` : ""}.
          {result.duplicateOf.supplementPossible ? " Sie wurde ohne Belastungen importiert; die Option „Nachlese“ trägt sie nach." : ""}
        </p>
      )}
      {result.warnings.length > 0 && (
        <ul className="space-y-1" aria-label="Warnungen">
          {result.warnings.map((w) => (
            <li key={w} className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-seal">
              {IMPORT_WARNING_LABELS[w] ?? w}
            </li>
          ))}
        </ul>
      )}
      <DoubtfulList items={result.doubtful} total={result.doubtfulCount} />
      {Object.keys(result.skippedReasons).length > 0 && (
        <div>
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">Verworfen nach Grund</p>
          <ul className="mt-1 text-ink-soft">
            {Object.entries(result.skippedReasons).map(([code, n]) => (
              <li key={code}>
                {n} × {skippedReasonLabel(code)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
