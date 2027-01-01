"use client";

/** Aufrufe je Tag, Fehler im selben Balken abgesetzt. Werte stehen im Tooltip und in der Tabelle von `ChartFrame`. */
import { ChartFrame } from "@/components/charts/ChartFrame";
import { ResponsiveChart } from "@/components/charts/ResponsiveChart";
import { CHART_COLORS, CHART_FONT_SIZE, CHAR_WIDTH_FACTOR } from "@/components/charts/types";
import { formatIsoDayDe } from "@/lib/iso-day";

export interface CallsDay {
  day: string;
  ok: number;
  errors: number;
}

const HEIGHT = 180;
const PAD = { top: 10, bottom: 26, right: 4 };
const nf = new Intl.NumberFormat("de-DE");

/** Runde Obergrenze (1, 2, 5 mal Zehnerpotenz), damit die Hilfslinien ganze Zahlen tragen. */
function axisMax(max: number): number {
  const pow = 10 ** Math.floor(Math.log10(Math.max(1, max)));
  return Math.max(2, [1, 2, 5, 10].map((f) => f * pow).find((v) => v >= max)!);
}

export function CallsChart({ days }: { days: CallsDay[] }) {
  return <ResponsiveChart>{(width) => <Bars days={days} width={width} />}</ResponsiveChart>;
}

function Bars({ days, width }: { days: CallsDay[]; width: number }) {
  const top = axisMax(Math.max(...days.map((d) => d.ok + d.errors)));
  const left = nf.format(top).length * CHART_FONT_SIZE * CHAR_WIDTH_FACTOR + 12;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const step = (width - left - PAD.right) / days.length;
  const barW = Math.max(2, Math.min(32, step * 0.7));
  const y = (v: number) => PAD.top + (1 - v / top) * plotH;
  const label = (day: string) => formatIsoDayDe(day).slice(0, 6);
  const every = Math.max(1, Math.ceil((6 * CHART_FONT_SIZE * CHAR_WIDTH_FACTOR + 10) / step));
  return (
    <ChartFrame
      title="Aufrufe je Tag"
      ariaLabel="Aufrufe je Tag"
      hideTitle
      data={days.map((d) => ({ label: formatIsoDayDe(d.day), value: d.ok + d.errors, valueLabel: nf.format(d.ok) }))}
      valueHeader="Erfolgreich"
      extraColumns={[{ header: "Fehler", values: days.map((d) => nf.format(d.errors)) }]}
      width={width}
      height={HEIGHT}
      legend={[
        { label: "Erfolgreich", color: CHART_COLORS.primary },
        { label: "Fehler", color: CHART_COLORS.overdue },
      ]}
    >
      {[0, top / 2, top].map((t) => (
        <g key={t}>
          <line x1={left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={CHART_COLORS.grid} />
          <text x={left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={CHART_FONT_SIZE} fill={CHART_COLORS.label}>
            {nf.format(t)}
          </text>
        </g>
      ))}
      {days.map((d, i) => {
        const x = left + i * step + (step - barW) / 2;
        const total = d.ok + d.errors;
        // 2 px Abstand zwischen den beiden Teilen, damit sie ohne Farbe unterscheidbar bleiben.
        const gap = d.ok > 0 && d.errors > 0 ? 2 : 0;
        return (
          <g key={d.day} className="transition-opacity hover:opacity-80">
            <title>{`${formatIsoDayDe(d.day)}: ${nf.format(total)} Aufrufe, davon ${nf.format(d.errors)} mit Fehler`}</title>
            {/* Trefferflaeche ueber die ganze Hoehe, damit auch kleine Werte erreichbar sind. */}
            <rect x={left + i * step} y={PAD.top} width={step} height={plotH} fill="transparent" />
            {d.ok > 0 && <rect x={x} y={y(d.ok)} width={barW} height={y(0) - y(d.ok)} rx={Math.min(4, barW / 2)} fill={CHART_COLORS.primary} />}
            {d.errors > 0 && <rect x={x} y={y(total)} width={barW} height={Math.max(2, y(d.ok) - y(total) - gap)} rx={Math.min(4, barW / 2)} fill={CHART_COLORS.overdue} />}
            {(days.length - 1 - i) % every === 0 && (
              <text x={left + i * step + step / 2} y={HEIGHT - 8} textAnchor={i === days.length - 1 && step < 34 ? "end" : "middle"} fontSize={CHART_FONT_SIZE} fill={CHART_COLORS.label}>
                {label(d.day)}
              </text>
            )}
          </g>
        );
      })}
    </ChartFrame>
  );
}
