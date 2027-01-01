import Link from "next/link";
import { projectBudget, type ProjectFigures } from "@/domain/project/figures";
import { PROJECT_STATUS_LABEL, projectLabel } from "@/domain/project/label";
import type { ProjectRow } from "@/domain/project/manage";
import { clockDuration, durationLabel } from "@/domain/time/calc";
import { formatCents } from "@/lib/money";
import { BudgetBar } from "./BudgetBar";
import { ProjectDot } from "./ProjectDot";

/** Ein Projekt in der Übersicht und auf der Kundenseite: Name, Kunde, Budget und die drei wichtigsten Zahlen. */
export function ProjectCard({ project: p, figures: f, money }: { project: ProjectRow; figures: ProjectFigures; /** Ergebnis und Euro-Budget zeigen: nur mit Zugriff auf Rechnungen und Belege. */ money: boolean }) {
  const budget = projectBudget(p, f);
  return (
    <li>
      <Link href={`/projekte/${p.id}`} className="card flex h-full flex-col gap-3 p-4 transition-shadow hover:ring-1 hover:ring-pen">
        <div className="flex items-start gap-2.5">
          <ProjectDot color={p.color} className="mt-1.5 size-3" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink [overflow-wrap:anywhere]">{projectLabel(p)}</p>
            <p className="truncate text-sm text-ink-muted">{p.customerName ?? "Ohne Kunden"}</p>
          </div>
          {p.status !== "ACTIVE" && <span className="shrink-0 rounded-full bg-well px-2 py-0.5 text-xs font-medium text-ink-soft">{PROJECT_STATUS_LABEL[p.status]}</span>}
        </div>
        {(budget.hours || (budget.euro && money)) && (
          <div className="space-y-2">
            {budget.hours && <BudgetBar label="Stunden" {...budget.hours} used={clockDuration(budget.hours.used)} budget={durationLabel(budget.hours.budget)} compact />}
            {budget.euro && money && <BudgetBar label="Euro" {...budget.euro} used={formatCents(budget.euro.used)} budget={formatCents(budget.euro.budget)} compact />}
          </div>
        )}
        <dl className="mt-auto grid grid-cols-3 gap-2 text-sm">
          <Figure label="Stunden" value={clockDuration(f.minutes)} />
          <Figure label="Abzurechnen" value={formatCents(f.openCents)} tone={f.openCents > 0 ? "text-seal" : undefined} />
          {money && <Figure label="Ergebnis" value={formatCents(f.resultCents)} tone={f.resultCents < 0 ? "text-stamp" : undefined} right />}
        </dl>
      </Link>
    </li>
  );
}

function Figure({ label, value, tone = "text-ink", right = false }: { label: string; value: string; tone?: string; right?: boolean }) {
  return (
    <div className={`min-w-0 ${right ? "text-right" : ""}`}>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className={`truncate font-semibold tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}
