import { dayLabel } from "../accounting-ui";
import { RULE_OUTCOME_LABEL, ruleHitReasonText } from "../bank-cash-ui";

export interface RuleHitRowDto {
  id: string;
  ruleId: string;
  outcome: string;
  /** Fester Code; die Oberflaeche zeigt nur den Klartext. */
  reasonCode: string | null;
  /** Berliner Tag des Treffers. */
  day: string;
}

/** Trefferprotokoll der Regeln: Tag, Regel, Ausgang und der Grund einer nicht automatisch gebuchten Zuordnung als Klartext. */
export function BankRuleHits({ rules, hits }: { rules: readonly { id: string; name: string }[]; hits: readonly RuleHitRowDto[] }) {
  if (hits.length === 0) return <p className="text-sm text-ink-muted">Noch keine Treffer.</p>;
  const names = new Map(rules.map((r) => [r.id, r.name]));
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <caption className="sr-only">Trefferprotokoll</caption>
        <thead className="border-b border-rule text-xs text-ink-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Tag</th>
            <th className="px-3 py-2 font-medium">Regel</th>
            <th className="px-3 py-2 font-medium">Ergebnis</th>
            <th className="px-3 py-2 font-medium">Grund</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {hits.map((h) => (
            <tr key={h.id} className="align-top">
              <td className="px-3 py-2 whitespace-nowrap">{dayLabel(h.day)}</td>
              <td className="px-3 py-2">{names.get(h.ruleId) ?? "Regel"}</td>
              <td className="px-3 py-2">{RULE_OUTCOME_LABEL[h.outcome] ?? "Treffer"}</td>
              <td className="px-3 py-2 text-ink-soft">{h.outcome === "AUTO_SKIPPED" ? (ruleHitReasonText(h.reasonCode) ?? "") : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
