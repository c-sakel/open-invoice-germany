"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Point, Quad } from "@/lib/scan/geometry";

const CORNER_NAMES = ["oben links", "oben rechts", "unten rechts", "unten links"] as const;
const LOUPE = 120;

interface Props {
  /** Verkleinerte Fassung des Fotos. */
  preview: HTMLCanvasElement;
  /** Groesse des Fotos; darauf beziehen sich die Ecken. */
  width: number;
  height: number;
  quad: Quad;
  onChange: (quad: Quad) => void;
}

const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));

/** Foto mit vier ziehbaren Ecken. Beim Ziehen zeigt eine Lupe die Stelle unter dem Finger; am Rechner gehen die Pfeiltasten. */
export function CornerEditor({ preview, width, height, quad, onChange }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const grab = useRef<Point>({ x: 0, y: 0 });
  const [active, setActive] = useState<number | null>(null);
  const hint = useId();

  useEffect(() => {
    const c = photo.current;
    if (!c) return;
    c.width = preview.width;
    c.height = preview.height;
    c.getContext("2d")?.drawImage(preview, 0, 0);
  }, [preview]);

  useEffect(() => {
    const ctx = active === null ? null : loupe.current?.getContext("2d");
    if (active === null || !ctx) return;
    const scale = preview.width / width;
    const at = quad[active]!;
    const span = Math.max(preview.width, preview.height) * 0.09;
    const zoom = LOUPE / span;
    const toLoupe = (p: Point) => ({ x: (p.x * scale - at.x * scale) * zoom + LOUPE / 2, y: (p.y * scale - at.y * scale) * zoom + LOUPE / 2 });
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, LOUPE, LOUPE);
    ctx.drawImage(preview, at.x * scale - span / 2, at.y * scale - span / 2, span, span, 0, 0, LOUPE, LOUPE);
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 2;
    for (const other of [quad[(active + 1) % 4]!, quad[(active + 3) % 4]!]) {
      const to = toLoupe(other);
      ctx.beginPath();
      ctx.moveTo(LOUPE / 2, LOUPE / 2);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
  }, [active, quad, preview, width]);

  function move(index: number, to: Point) {
    onChange(quad.map((p, i) => (i === index ? { x: clamp(to.x, width), y: clamp(to.y, height) } : p)) as Quad);
  }

  /** Zeigerposition in Pixeln des Fotos. */
  function locate(e: PointerEvent): Point {
    const r = box.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / Math.max(1, r.width)) * width, y: ((e.clientY - r.top) / Math.max(1, r.height)) * height };
  }

  function onPointerDown(e: PointerEvent<HTMLButtonElement>, index: number) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = locate(e);
    // Der Griff springt nicht unter den Finger, sondern behaelt seinen Abstand.
    grab.current = { x: quad[index]!.x - p.x, y: quad[index]!.y - p.y };
    setActive(index);
  }

  function onKeyDown(e: KeyboardEvent, index: number) {
    const step = Math.max(1, Math.max(width, height) * (e.shiftKey ? 0.02 : 0.0025));
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!by) return;
    e.preventDefault();
    setActive(index);
    move(index, { x: quad[index]!.x + by[0]!, y: quad[index]!.y + by[1]! });
  }

  const points = quad.map((p) => `${p.x},${p.y}`);
  const corner = active === null ? null : quad[active]!;
  return (
    <div className="p-6">
      <div ref={box} className="relative mx-auto touch-none select-none" style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, calc(56dvh * ${width / height}))` }}>
        <canvas ref={photo} role="img" aria-label="Foto des Belegs" className="absolute inset-0 h-full w-full" />
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 h-full w-full">
          <path d={`M0,0H${width}V${height}H0Z M${points.join("L")}Z`} fillRule="evenodd" fill="#000" fillOpacity={0.5} />
          <polygon points={points.join(" ")} fill="none" stroke="#3b82f6" strokeWidth={3} vectorEffect="non-scaling-stroke" />
        </svg>
        {quad.map((p, i) => (
          <button
            key={CORNER_NAMES[i]}
            type="button"
            aria-label={`Ecke ${CORNER_NAMES[i]}`}
            aria-describedby={hint}
            onPointerDown={(e) => onPointerDown(e, i)}
            onPointerMove={(e) => {
              if (active !== i || !e.currentTarget.hasPointerCapture?.(e.pointerId)) return;
              const at = locate(e);
              move(i, { x: at.x + grab.current.x, y: at.y + grab.current.y });
            }}
            onPointerUp={() => setActive(null)}
            onPointerCancel={() => setActive(null)}
            onKeyDown={(e) => onKeyDown(e, i)}
            onBlur={() => setActive((cur) => (cur === i ? null : cur))}
            className="group absolute grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none place-items-center rounded-full outline-none"
            style={{ left: `${(p.x / width) * 100}%`, top: `${(p.y / height) * 100}%` }}
          >
            <span className={`h-7 w-7 rounded-full border-[3px] border-[#3b82f6] bg-white/40 shadow-[0_0_0_2px_#fff] group-focus-visible:ring-4 group-focus-visible:ring-[#3b82f6] ${active === i ? "opacity-30" : ""}`} />
          </button>
        ))}
        {corner ? (
          <canvas
            ref={loupe}
            width={LOUPE}
            height={LOUPE}
            aria-hidden="true"
            data-testid="lupe"
            className={`pointer-events-none absolute top-1 h-[120px] w-[120px] rounded-full border-4 border-white shadow-lg ${corner.x < width / 2 ? "right-1" : "left-1"}`}
          />
        ) : null}
      </div>
      <p id={hint} className="sr-only">
        Mit den Pfeiltasten verschieben, mit Umschalttaste in größeren Schritten.
      </p>
    </div>
  );
}
