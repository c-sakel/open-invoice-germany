import type { BudgetLevel } from "@/domain/project/label";
import { LEVEL_BAR, LEVEL_TEXT, LEVEL_TONE } from "./project-ui";

/** Verbrauch eines Budgets mit Ampelfarbe; der Text nennt den Stand immer auch in Worten. */
export function BudgetBar({ label, used, budget, percent, level, compact = false }: { label: string; used: string; budget: string; percent: number; level: BudgetLevel; compact?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
        <span className="min-w-0 text-ink-soft">
          {!compact && <span className="font-medium text-ink">{label}: </span>}
          <span className="tabular">{used}</span> von <span className="tabular">{budget}</span>
        </span>
        <span className={`tabular shrink-0 font-semibold ${LEVEL_TONE[level]}`}>{percent} %</span>
      </div>
      <div role="progressbar" aria-label={`${label}: ${LEVEL_TEXT[level]}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)} className="mt-1 h-2 overflow-hidden rounded-full bg-well">
        <div className={`h-full rounded-full ${LEVEL_BAR[level]}`} style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
      {!compact && level !== "ok" && <p className={`mt-1 text-xs font-medium ${LEVEL_TONE[level]}`}>{LEVEL_TEXT[level]}</p>}
    </div>
  );
}
