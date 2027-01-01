import type { FinanceOverview } from "@/domain/reporting/finance-overview";

// Ohne Import aus der Finanzübersicht: diese Datei läuft auch im Browser.
const monthFmt = new Intl.DateTimeFormat("de-DE", { month: "long", timeZone: "UTC" });

export interface HeroMonth {
  /** "2026-12" */
  key: string;
  label: string;
  incomeNetCents: number;
  expenseNetCents: number;
  resultCents: number;
}

/** Die dreizehn Monate bis einschließlich `month`, aus dem Vorjahr und dem laufenden Jahr. */
export function heroMonths(previous: FinanceOverview, current: FinanceOverview, month: number): HeroMonth[] {
  const rows = (o: FinanceOverview) =>
    o.months.map((m) => ({
      key: `${o.year}-${String(m.month).padStart(2, "0")}`,
      label: `${monthFmt.format(Date.UTC(o.year, m.month - 1, 1))} ${o.year}`,
      incomeNetCents: m.incomeNetCents,
      expenseNetCents: m.expenseNetCents,
      resultCents: m.resultCents,
    }));
  return [...rows(previous).slice(Math.max(0, month - 1)), ...rows(current).slice(0, month)];
}

/** Die letzten `count` Monate, ohne die leeren Monate vor dem ersten Betrag (mindestens drei bleiben stehen). */
export function lastMonths(months: readonly HeroMonth[], count: number): HeroMonth[] {
  // Der laufende Monat zählt erst mit, sobald es dort etwas gibt: sonst fällt die Linie am Monatsanfang auf null.
  const current = months.at(-1);
  const filled = current && current.incomeNetCents === 0 && current.expenseNetCents === 0 ? months.slice(0, -1) : months;
  const cut = filled.slice(-count);
  const first = cut.findIndex((m) => m.incomeNetCents !== 0 || m.expenseNetCents !== 0);
  return cut.slice(Math.min(first < 0 ? 0 : first, Math.max(0, cut.length - 3)));
}

export function sumMonths(months: readonly HeroMonth[]): { incomeCents: number; expenseCents: number; resultCents: number } {
  return months.reduce(
    (s, m) => ({ incomeCents: s.incomeCents + m.incomeNetCents, expenseCents: s.expenseCents + m.expenseNetCents, resultCents: s.resultCents + m.resultCents }),
    { incomeCents: 0, expenseCents: 0, resultCents: 0 },
  );
}

const n = (v: number) => Number(v.toFixed(1));

/** Weiche Linie durch die Punkte ohne Überschwingen, waagerecht bis an beide Ränder verlängert. */
export function smoothPath(points: readonly { x: number; y: number }[], width: number): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return "";
  let d = `M0 ${n(first.y)}L${n(first.x)} ${n(first.y)}`;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const mid = n((a.x + b.x) / 2);
    d += `C${mid} ${n(a.y)} ${mid} ${n(b.y)} ${n(b.x)} ${n(b.y)}`;
  }
  return `${d}L${n(width)} ${n(last.y)}`;
}
