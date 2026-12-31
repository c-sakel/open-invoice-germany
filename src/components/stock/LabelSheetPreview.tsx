"use client";

/**
 * Eine Druckseite in der Vorschau: dieselben Elemente wie im PDF, als SVG in Millimetern. Beim Bogen liegt ueber jedem
 * Etikett ein Knopf, mit dem man das erste freie Etikett antippt.
 */
import type { LabelPage } from "@/lib/label/label-pdf";
import type { LabelMark } from "@/lib/label/label-layout";
import { slotPosition, type LabelTemplate } from "@/lib/label/templates";

function areaPath(rects: readonly number[]): string {
  let d = "";
  for (let i = 0; i < rects.length; i += 4) d += `M${rects[i]} ${rects[i + 1]}h${rects[i + 2]}v${rects[i + 3]}h${-rects[i + 2]}z`;
  return d;
}

function Mark({ mark }: { mark: LabelMark }) {
  if (mark.kind === "area") return <path d={areaPath(mark.rects)} fill="#000" />;
  if (mark.kind === "frame") return <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} fill="none" stroke="#999" strokeWidth={0.15} />;
  return (
    <text x={mark.x} y={mark.y} fontSize={mark.size} fontWeight={mark.bold ? 700 : 400} textLength={mark.width} lengthAdjust="spacingAndGlyphs" fill="#000" fontFamily="'Liberation Sans', Arial, Helvetica, sans-serif">
      {mark.text}
    </text>
  );
}

export function LabelSheetPreview({ page, template, start, onStart }: { page: LabelPage; template: LabelTemplate; start: number; onStart?: (slot: number) => void }) {
  const slots = template.roll ? [] : Array.from({ length: template.cols * template.rows }, (_, i) => ({ i, ...slotPosition(template, i) }));
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <div className="relative w-full overflow-hidden rounded-sm bg-white shadow-[var(--shadow-card)] ring-1 ring-rule" style={{ aspectRatio: `${page.w} / ${page.h}` }}>
      <svg viewBox={`0 0 ${page.w} ${page.h}`} className="absolute inset-0 h-full w-full" role="img" aria-label="Vorschau der Druckseite">
        {slots.map((s) => (
          <rect key={s.i} x={s.x} y={s.y} width={template.w} height={template.h} rx={1} fill={onStart && s.i < start ? "#e6e6e6" : "none"} stroke="#c9d3e0" strokeWidth={0.3} strokeDasharray="1 1" />
        ))}
        {page.marks.map((m, i) => (
          <Mark key={i} mark={m} />
        ))}
      </svg>
      {onStart &&
        slots.map((s) => (
          <button
            key={s.i}
            type="button"
            tabIndex={-1}
            aria-label={`Ab Etikett ${s.i + 1} drucken`}
            aria-pressed={s.i === start}
            onClick={() => onStart(s.i)}
            className="absolute hover:bg-pen/10"
            style={{ left: pct(s.x, page.w), top: pct(s.y, page.h), width: pct(template.w, page.w), height: pct(template.h, page.h) }}
          />
        ))}
    </div>
  );
}
