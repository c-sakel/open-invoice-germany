"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

/** Blendet den Inhalt beim Seitenwechsel weich ein. Ohne Neuaufbau der Seite; beim ersten Laden und bei „Bewegung reduzieren“ ohne Wirkung. */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (typeof ref.current?.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    ref.current.animate([{ opacity: 0, transform: "translateY(0.5rem)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: "cubic-bezier(.23,1,.32,1)" });
  }, [pathname]);
  return <div ref={ref}>{children}</div>;
}
