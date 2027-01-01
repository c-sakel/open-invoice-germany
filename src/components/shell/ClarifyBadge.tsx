// src/components/shell/ClarifyBadge.tsx
"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { loadClarifyCountAction } from "@/app/actions/accounting";
import { loadMissingReceiptsCountAction } from "@/app/actions/accounting-cash";

const POLL_MS = 120_000;
const DEBOUNCE_MS = 1_000;

/** Zaehler der blockierten Buchungsaufgaben an "Buchungen klaeren". Fragt nur bei sichtbarem Tab ab, entprellt
 *  (Seitenwechsel/Fokus/Sichtbarkeit innerhalb einer Sekunde ergeben eine Abfrage) und hoert auf, sobald der Server
 *  meldet, dass die Buchhaltung nicht eingeschaltet ist. Fehler werden verschluckt (letzter Stand bleibt). */
export function ClarifyBadge({ collapsed, kind = "clarify" }: { collapsed: boolean; kind?: "clarify" | "receipts" }) {
  const label = kind === "receipts" ? "Belege fehlen" : "zu klären";
  const [count, setCount] = useState(0);
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function refresh() {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const r = kind === "receipts" ? await loadMissingReceiptsCountAction() : await loadClarifyCountAction();
        if (cancelled) return;
        if (!r.enabled) {
          stopped = true;
          setCount(0);
        } else if (Number.isSafeInteger(r.count) && r.count >= 0) setCount(r.count);
      } catch {
        // Netzfehler o. ae.: letzter Stand bleibt stehen.
      }
    }
    function schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
    }

    schedule();
    const interval = setInterval(schedule, POLL_MS);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      clearInterval(interval);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [pathname, kind]);

  if (count <= 0) return null;
  if (collapsed) return <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-stamp" aria-label={`${count} ${label}`} />;
  return <span className="ml-auto rounded-full bg-stamp-tint/12 px-2 py-px text-xs font-semibold text-stamp" aria-label={`${count} ${label}`}>{count}</span>;
}
