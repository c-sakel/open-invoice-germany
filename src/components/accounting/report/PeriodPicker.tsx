"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/Button";
import { NavIcon } from "@/components/shell/NavIcons";
import { MONTH_NAMES } from "./report-ui";
import { neighbourPeriod, reportQuery } from "./result-ui";

const selectCls = "min-h-9 min-w-0 rounded-md border border-rule-strong bg-sheet px-3 text-sm focus:border-pen";

interface Props {
  base: string;
  years: readonly number[];
  year: number;
  /** `01`..`12`, `Q1`..`Q4`, `YEAR`. */
  period: string;
  /** Weitere Angaben der Adresse, die erhalten bleiben (zum Beispiel das Konto). */
  extra?: Record<string, string>;
}

/** Zeitraum wählen: Monat, Quartal oder ganzes Jahr, dazu Pfeile zum Blättern. Wirkt sofort. */
export function PeriodPicker({ base, years, year, period, extra }: Props) {
  const router = useRouter();
  const href = (y: number, p: string): string => `${base}?${reportQuery({ ...extra, year: y, period: p })}`;
  const arrow = (step: -1 | 1, label: string) => {
    const to = neighbourPeriod(year, period, step, years);
    const icon = <NavIcon name={step < 0 ? "chevron-left" : "chevron-right"} className="h-4 w-4" />;
    const cls = `${buttonClass("secondary", "sm")} w-9 shrink-0 px-0`;
    return to === null ? (
      <span aria-hidden="true" className={`${cls} opacity-40`}>{icon}</span>
    ) : (
      <AllowedLink href={href(to.year, to.period)} aria-label={label} className={cls} scroll={false}>{icon}</AllowedLink>
    );
  };
  return (
    <div role="group" aria-label="Zeitraum" className="flex flex-wrap items-end gap-2 print:hidden">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm sm:flex-none">
        <span className="font-medium text-ink-soft">Zeitraum</span>
        <select value={period} onChange={(e) => router.push(href(year, e.target.value), { scroll: false })} className={selectCls}>
          <option value="YEAR">Ganzes Jahr</option>
          <optgroup label="Quartal">
            {[1, 2, 3, 4].map((q) => <option key={q} value={`Q${q}`}>{q}. Quartal</option>)}
          </optgroup>
          <optgroup label="Monat">
            {MONTH_NAMES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, "0")}>{m}</option>)}
          </optgroup>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Jahr</span>
        <select value={year} onChange={(e) => router.push(href(Number(e.target.value), period), { scroll: false })} className={selectCls}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>
      {arrow(-1, "Zeitraum davor")}
      {arrow(1, "Zeitraum danach")}
    </div>
  );
}
