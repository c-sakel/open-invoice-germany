// src/components/shell/ClarifyBadge.tsx
"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { loadClarifyCountAction } from "@/app/actions/accounting";

const POLL_MS = 120_000;

/** Zaehler der blockierten Buchungsaufgaben an "Buchungen klaeren": laedt beim Seitenwechsel, bei Fokus und alle 2 Minuten.
 *  Fehler werden verschluckt (der letzte Stand bleibt); ohne eingeschaltete Buchhaltung bleibt die Anzeige leer. */
export function ClarifyBadge({ collapsed }: { collapsed: boolean }) {
  const [count, setCount] = useState(0);
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const n = await loadClarifyCountAction();
        if (!cancelled && Number.isSafeInteger(n) && n >= 0) setCount(n);
      } catch {
        // Netzfehler o. ae.: letzter Stand bleibt stehen.
      }
    }
    void refresh();
    const interval = setInterval(() => void refresh(), POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [pathname]);

  if (count <= 0) return null;
  if (collapsed) return <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-stamp" aria-label={`${count} zu klären`} />;
  return <span className="ml-auto rounded-full bg-stamp px-1.5 text-[10px] font-semibold text-on-accent" aria-label={`${count} zu klären`}>{count}</span>;
}
