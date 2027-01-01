"use client";

import { useLayoutEffect, useRef } from "react";

const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;

/** Lässt die Markierung des gewählten Bereichs (`[data-nav-mark]`) von der alten an die neue Stelle gleiten. */
export function useSlidingMark() {
  const nav = useRef<HTMLElement>(null);
  const last = useRef<{ top: number; label: string } | null>(null);
  useLayoutEffect(() => {
    const mark = nav.current?.querySelector<HTMLElement>("[data-nav-mark]");
    const link = mark?.parentElement;
    if (!nav.current || !mark || !link) {
      last.current = null;
      return;
    }
    const next = { top: link.offsetTop, label: link.getAttribute("href") ?? "" };
    const before = last.current;
    last.current = next;
    if (before && before.label !== next.label && typeof mark.animate === "function" && !reduced()) {
      mark.animate([{ transform: `translateY(${before.top - next.top}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.23,1,.32,1)" });
    }
  });
  return nav;
}
