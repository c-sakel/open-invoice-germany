"use client";

import { useEffect, useState } from "react";

const two = (n: number): string => String(n).padStart(2, "0");

/** Laufzeit als „1:05:09“. `elapsedMs`: beim Laden schon vergangen (Uhr des Servers); die Anzeige zählt nur mit. */
export function useElapsed(elapsedMs: number): string {
  const [ms, setMs] = useState(elapsedMs);
  useEffect(() => {
    const base = Date.now() - elapsedMs;
    const tick = () => setMs(Date.now() - base);
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [elapsedMs]);
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
