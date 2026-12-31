"use client";

import { useActionState, useState } from "react";
import { savePlanAction } from "@/app/actions/plan";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import { ErrorBanner, SubmitButton, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { planCents } from "@/domain/planning/input";
import { formatCents } from "@/lib/money";

const START: ActionResult = { ok: false };

export interface PlanFormLine {
  groupKey: string;
  direction: "INCOME" | "EXPENSE";
  label: string;
  mode: "YEARLY" | "MONTHLY";
  year: string;
  months: string[];
}

const totalOf = (l: PlanFormLine): number => (l.mode === "YEARLY" ? (planCents(l.year) ?? 0) : l.months.reduce((s, m) => s + (planCents(m) ?? 0), 0));
/** Cent als Eingabetext: ganze Euro ohne Nachkommastellen. */
const text = (cents: number): string => (cents === 0 ? "" : cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(".", ","));

/** Umschalten behält die Summe: Jahr wird auf zwölf Monate verteilt, Monate werden addiert. */
function toggled(l: PlanFormLine): PlanFormLine {
  const total = totalOf(l);
  if (l.mode === "MONTHLY") return { ...l, mode: "YEARLY", year: text(total) };
  const base = Math.floor(total / 12);
  return { ...l, mode: "MONTHLY", months: l.months.map((_, i) => text(i === 11 ? total - base * 11 : base)) };
}

export function PlanForm({ year, initial, monthNames }: { year: number; initial: PlanFormLine[]; monthNames: readonly string[] }) {
  const [state, action] = useActionState(savePlanAction, START);
  const [lines, setLines] = useState(initial);
  const change = (key: string, next: (l: PlanFormLine) => PlanFormLine) => setLines((all) => all.map((l) => (l.groupKey === key ? next(l) : l)));
  const sumOf = (direction: PlanFormLine["direction"]): number => lines.filter((l) => l.direction === direction).reduce((s, l) => s + totalOf(l), 0);
  const [income, expense] = [sumOf("INCOME"), sumOf("EXPENSE")];

  const field = (value: string, label: string, set: (v: string) => void) => (
    <input
      type="text" inputMode="decimal" value={value} aria-label={label} maxLength={20} autoComplete="off" placeholder="0"
      aria-invalid={planCents(value) === null || undefined}
      onChange={(e) => set(e.target.value)}
      className={`tabular w-full min-w-0 text-right ${inputCls} ${planCents(value) === null ? "border-stamp" : ""}`}
    />
  );

  return (
    <ActionForm action={action} state={state} className="space-y-6">
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="lines" value={JSON.stringify(lines.map(({ groupKey, mode, year: y, months }) => ({ groupKey, mode, year: y, months })))} />
      <ErrorBanner message={state.error} />
      {(["INCOME", "EXPENSE"] as const).map((direction) => (
        <Card key={direction} title={direction === "INCOME" ? "Geplante Einnahmen" : "Geplante Ausgaben"} action={<span className="tabular text-sm font-medium text-ink">{formatCents(direction === "INCOME" ? income : expense)}</span>}>
          <ul className="divide-y divide-rule">
            {lines.filter((l) => l.direction === direction).map((l) => (
              <li key={l.groupKey} className="py-3">
                <div className="grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto_11rem]">
                  <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{l.label}</span>
                  <Button variant="quiet" size="sm" className="order-3 col-span-2 -ml-2.5 justify-self-start sm:order-none sm:col-span-1 sm:ml-0" onClick={() => change(l.groupKey, toggled)} aria-label={`${l.label}: ${l.mode === "YEARLY" ? "je Monat eingeben" : "als Jahresbetrag eingeben"}`}>
                    {l.mode === "YEARLY" ? "Je Monat eingeben" : "Als Jahresbetrag eingeben"}
                  </Button>
                  {l.mode === "YEARLY" ? (
                    field(l.year, `${l.label}, ganzes Jahr`, (v) => change(l.groupKey, (x) => ({ ...x, year: v })))
                  ) : (
                    <span className="tabular text-right text-sm font-medium text-ink">{formatCents(totalOf(l))}</span>
                  )}
                </div>
                {l.mode === "MONTHLY" ? (
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                    {monthNames.map((name, i) => (
                      <div key={name}>
                        <span aria-hidden="true" className="text-xs text-ink-muted">{name}</span>
                        {field(l.months[i], `${l.label}, ${name}`, (v) => change(l.groupKey, (x) => ({ ...x, months: x.months.map((m, n) => (n === i ? v : m)) })))}
                      </div>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ))}
      <p className="text-sm text-ink-soft">
        Geplantes Ergebnis: <span className={`tabular font-medium ${income < expense ? "text-stamp" : "text-ink"}`}>{formatCents(income - expense)}</span>
      </p>
      <SubmitButton>Plan speichern</SubmitButton>
    </ActionForm>
  );
}
