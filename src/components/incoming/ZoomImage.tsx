"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";

const STEPS = [1, 2, 3] as const;

/** Belegbild; Antippen oeffnet es bildschirmfuellend und vergroessert an der angetippten Stelle. */
export function ZoomImage({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0);

  /** Stufe setzen und die Stelle (Anteil 0 bis 1) in der Mitte halten. */
  function show(step: number, x: number, y: number) {
    setZoom(step);
    requestAnimationFrame(() => {
      const el = pane.current;
      if (el) el.scrollTo({ left: x * el.scrollWidth - el.clientWidth / 2, top: y * el.scrollHeight - el.clientHeight / 2 });
    });
  }
  function change(by: number) {
    const el = pane.current;
    if (el) show(zoom + by, (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth, (el.scrollTop + el.clientHeight / 2) / el.scrollHeight);
  }

  return (
    <>
      <button
        type="button"
        aria-label={`${alt} vergrößern`}
        className="mx-auto block w-full cursor-zoom-in"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const keyboard = e.detail === 0;
          dialog.current?.showModal();
          show(window.innerWidth < 1024 ? 1 : 0, keyboard || box.width === 0 ? 0.5 : (e.clientX - box.left) / box.width, keyboard || box.height === 0 ? 0 : (e.clientY - box.top) / box.height);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          // Der Fehler kann vor dem Anbinden von onError eintreten: beim Einhaengen nachsehen.
          ref={(el) => {
            if (el?.complete && el.naturalWidth === 0 && el.src !== "") onError?.();
          }}
          onError={onError}
          className="mx-auto h-auto max-w-full"
        />
      </button>
      <dialog ref={dialog} aria-label={alt} className="h-dvh max-h-none w-full max-w-none bg-sheet p-0 backdrop:bg-ink/60">
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-2 border-b border-rule p-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <Button variant="secondary" className="min-h-11 min-w-11" aria-label="Kleiner" disabled={zoom === 0} onClick={() => change(-1)}>
              −
            </Button>
            <Button variant="secondary" className="min-h-11 min-w-11" aria-label="Größer" disabled={zoom === STEPS.length - 1} onClick={() => change(1)}>
              +
            </Button>
            <Button variant="secondary" className="ml-auto min-h-11" onClick={() => dialog.current?.close()}>
              Schließen
            </Button>
          </div>
          <div ref={pane} className="min-h-0 flex-1 overflow-auto bg-well">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="" className="h-auto max-w-none" style={{ width: `${STEPS[zoom]! * 100}%` }} />
          </div>
        </div>
      </dialog>
    </>
  );
}
