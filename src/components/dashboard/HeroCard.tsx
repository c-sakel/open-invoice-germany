"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useEffect, useRef, useState } from "react";
import { ResponsiveChart } from "@/components/charts/ResponsiveChart";
import { formatCents } from "@/lib/money";
import { lastMonths, smoothPath, sumMonths, type HeroMonth } from "./hero-data";

const SPANS = [
  { months: 3, label: "3 Monate" },
  { months: 6, label: "6 Monate" },
  { months: 12, label: "12 Monate" },
] as const;
const HEIGHT = 180;

/** Zaehlt beim ersten Erscheinen und beim Wechsel weich zum neuen Wert; ohne JavaScript und bei „Bewegung reduzieren“ steht er sofort da. */
function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    from.current = target;
    if (start === target || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const t = setTimeout(() => setShown(target), 0);
      return () => clearTimeout(t);
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const k = Math.min(1, Math.max(0, (now - began) / 600));
      setShown(Math.round(start + (target - start) * (1 - (1 - k) ** 4)));
      if (k < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

/** Kopf der Startseite: was uebrig bleibt, mit Verlauf der Einnahmen und Ausgaben. */
export function HeroCard({ months }: { months: HeroMonth[] }) {
  const [span, setSpan] = useState<number>(12);
  const shown = lastMonths(months, span);
  const total = sumMonths(shown);
  // Reicht der Bestand nicht so weit zurück, zeigt ein längerer Zeitraum dasselbe: nur anbieten, was mehr zeigt.
  const spans = SPANS.filter((s, i) => i === 0 || lastMonths(months, s.months).length > lastMonths(months, SPANS[i - 1]!.months).length);
  const active = spans.findLast((s) => s.months <= span) ?? spans[0]!;
  const big = useCountUp(total.resultCents);
  return (
    <section
      aria-label="Einnahmen und Ausgaben"
      className="relative overflow-hidden rounded-[1.75rem] bg-[radial-gradient(60%_120%_at_88%_0,rgb(150_200_255/0.12),transparent_70%),linear-gradient(115deg,#1747d8,#2560e0)] text-white shadow-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-5 sm:px-7 sm:pt-6">
        <div className="min-w-0">
          <p className="text-white/90">Das bleibt dir aus {shown.length === 1 ? "einem Monat" : `${shown.length} Monaten`} (geschätzt)</p>
          <p className="tabular mt-0.5 text-[clamp(2.25rem,5vw,3.25rem)] font-semibold leading-[1.1] tracking-[-0.03em]">{formatCents(big)}</p>
          <dl className="mt-2.5 flex flex-wrap gap-x-7 gap-y-1 text-[0.9375rem]">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2.5 rounded-[0.1875rem] bg-white" />
              <dt className="text-white/90">Einnahmen</dt>
              <dd className="tabular font-semibold">{formatCents(total.incomeCents)}</dd>
            </div>
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2.5 rounded-[0.1875rem] bg-[#a9c6ff]" />
              <dt className="text-white/90">Ausgaben</dt>
              <dd className="tabular font-semibold">{formatCents(total.expenseCents)}</dd>
            </div>
          </dl>
        </div>
        <div className="flex items-center gap-3 max-sm:w-full max-sm:flex-wrap max-sm:justify-between sm:flex-col sm:items-end sm:gap-2">
          {spans.length > 1 && (
          <div role="group" aria-label="Zeitraum" className="inline-flex gap-0.5 rounded-md bg-[#0b2a8a]/25 p-1">
            {spans.map((s) => (
              <button
                key={s.months}
                type="button"
                aria-pressed={s === active}
                onClick={() => setSpan(s.months)}
                className={`min-h-9 rounded-[0.625rem] px-2.5 sm:px-3 text-sm font-semibold transition-colors duration-200 focus-visible:outline-white ${s === active ? "bg-white text-[#1747d8]" : "text-white hover:bg-white/10"}`}
              >
                {s.label}
              </button>
            ))}
          </div>
          )}
          <AllowedLink href="/buchhaltung/uebersicht" className="rounded px-1 text-sm font-medium text-white/90 hover:text-white hover:underline focus-visible:outline-white">
            Finanzübersicht
          </AllowedLink>
        </div>
      </div>
      <ResponsiveChart initialWidth={1100}>{(width) => <HeroChart key={span} months={shown} width={width} />}</ResponsiveChart>
    </section>
  );
}

function HeroChart({ months, width }: { months: HeroMonth[]; width: number }) {
  const income = months.map((m) => m.incomeNetCents);
  const expense = months.map((m) => m.expenseNetCents);
  const top = Math.max(1, ...income, ...expense);
  const low = Math.min(0, ...income, ...expense);
  const pad = Math.min(40, width * 0.08);
  const x = (i: number) => (months.length === 1 ? width / 2 : pad + ((width - 2 * pad) * i) / (months.length - 1));
  const y = (v: number) => 24 + (HEIGHT - 62) * (1 - (v - low) / (top - low));
  const line = (values: number[]) => smoothPath(values.map((v, i) => ({ x: x(i), y: y(v) })), width);
  const every = Math.max(1, Math.ceil((months.length * 44) / width));
  const last = months.length - 1;
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} width="100%" height={HEIGHT} role="img" aria-label="Verlauf der Einnahmen und Ausgaben je Monat" className="block">
        <defs>
          <linearGradient id="hero-area" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="#fff" stopOpacity="0.34" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="animate-[draw-in_0.9s_var(--ease-smooth)]">
          <path d={`${line(income)}L${width} ${HEIGHT}L0 ${HEIGHT}Z`} fill="url(#hero-area)" />
          <path d={line(expense)} fill="none" stroke="#a9c6ff" strokeWidth="2.5" />
          <path d={line(income)} fill="none" stroke="#fff" strokeWidth="3" />
          {months.map((m, i) => (
            <circle key={m.key} cx={x(i)} cy={y(m.incomeNetCents)} r={i === last ? 5.5 : 12} fill="#fff" fillOpacity={i === last ? 1 : 0}>
              <title>{`${m.label}: Einnahmen ${formatCents(m.incomeNetCents)}, Ausgaben ${formatCents(m.expenseNetCents)}`}</title>
            </circle>
          ))}
        </g>
        {months.map((m, i) =>
          (last - i) % every === 0 ? (
            <text key={m.key} x={x(i)} y={HEIGHT - 12} textAnchor="middle" fontSize="13" fontWeight="500" fill="#fff" fillOpacity="0.9" style={{ filter: "none" }}>
              {m.label.slice(0, 3)}
            </text>
          ) : null,
        )}
      </svg>
      <table className="sr-only">
        <caption>Einnahmen und Ausgaben je Monat, netto</caption>
        <thead>
          <tr>
            <th scope="col">Monat</th>
            <th scope="col">Einnahmen</th>
            <th scope="col">Ausgaben</th>
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.key}>
              <th scope="row">{m.label}</th>
              <td>{formatCents(m.incomeNetCents)}</td>
              <td>{formatCents(m.expenseNetCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
