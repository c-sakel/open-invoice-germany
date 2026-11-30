import type { ReportDeviation } from "@/domain/accounting/report/snapshot";
import { eur, euroWhole } from "./report-ui";

const COLUMN_TEXT: Readonly<Record<string, string>> = { ABZ: "abziehbar", NICHT_ABZ: "nicht abziehbar", Steuer: "Steuer", Bemessung: "Bemessungsgrundlage" };

/** Beschreibung eines Werteschlüssels für die Anzeige (Zeile, Kennzahl, Spalte, USt-IdNr., Klärposten). */
export function keyText(d: ReportDeviation["differences"][number]): string {
  const parts: string[] = [];
  if (d.line !== null) parts.push(`Zeile ${d.line}`);
  if (d.kz !== null) parts.push(`Kz ${d.kz}`);
  if (d.column !== null) parts.push(COLUMN_TEXT[d.column] ?? d.column);
  if (d.vatId !== null) parts.push(`${d.vatId} (${d.zmKind === "L" ? "Lieferung" : "sonstige Leistung"})`);
  if (d.euerKey !== null) parts.push(`Schlüssel ${d.euerKey}`);
  if (d.clarification !== null) parts.push(`Klärposten ${d.clarification}`);
  return parts.length > 0 ? parts.join(", ") : d.key;
}

function formValue(unit: "EURO" | "CENT", cents: number | null): string {
  if (cents === null) return "–";
  return unit === "EURO" ? euroWhole(Math.trunc(cents / 100)) : eur(cents);
}

/** Abweichung der letzten Meldung von der Neuberechnung je Wert; „berichtigte Meldung nötig“ nur bei geändertem Vordruckwert. */
export function DeviationTable({ deviation }: { deviation: ReportDeviation }) {
  if (deviation.snapshot === null) return null;
  const { notice } = deviation;
  return (
    <div className="space-y-2" data-deviation>
      {deviation.correctionNeeded && (
        <p role="alert" className="rounded border border-stamp px-3 py-2 text-sm font-semibold text-stamp" data-correction-needed>
          {notice?.text ?? "berichtigte Meldung nötig"}
        </p>
      )}
      {!deviation.correctionNeeded && notice !== null && (
        <p role="status" className="rounded bg-well px-3 py-2 text-sm text-ink-soft" data-cent-only>
          {notice.text}
        </p>
      )}
      {!deviation.correctionNeeded && notice === null && deviation.sourceChanged && (
        <p role="status" className="rounded bg-well px-3 py-2 text-sm text-ink-soft">
          Buchungen oder Einstellungen wurden geändert; die Werte sind gleich geblieben.
        </p>
      )}
      {deviation.stateChanged && (
        <p className="text-sm text-stamp" data-state-changed>
          Formularstand oder Vollständigkeit weichen von der Meldung ab.
        </p>
      )}
      {deviation.current.blocked && deviation.current.blockReason === "CLARIFY" && <p className="text-sm text-stamp">Die Neuberechnung hat offene Klärposten.</p>}
      {deviation.differences.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <caption className="sr-only">Abweichungen zur letzten Meldung</caption>
            <thead className="border-b border-rule text-xs text-ink-muted">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Wert</th>
                <th className="py-1.5 pr-3 text-right font-medium">Gemeldet</th>
                <th className="py-1.5 pr-3 text-right font-medium">Jetzt</th>
                <th className="py-1.5 pr-3 text-right font-medium">Differenz im Vordruck</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {deviation.differences.map((d) => (
                <tr key={d.key} data-key={d.key} data-affects-form={d.affectsForm ? "1" : "0"}>
                  <td className="py-1.5 pr-3">{keyText(d)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{formValue(d.unit, d.snapshotCents)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{formValue(d.unit, d.currentCents)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">
                    {d.affectsForm ? (d.unit === "EURO" ? euroWhole(d.formDiff) : eur(d.formDiff)) : <span className="text-ink-muted">ohne Wirkung</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
