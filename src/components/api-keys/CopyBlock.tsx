"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";

/** Befehl oder Text zum Kopieren. Laengere Zeilen laufen im Feld, nie ueber den Rand der Seite. */
export function CopyBlock({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="rounded-md bg-well">
      <div className="flex items-center justify-between gap-3 py-1 pl-3 pr-1">
        <span className="text-xs font-medium text-ink-muted">{label}</span>
        <Button size="sm" variant="quiet" aria-label={`${label} kopieren`} onClick={() => void copy()}>
          {state === "copied" ? "Kopiert" : state === "failed" ? "Bitte von Hand markieren" : "Kopieren"}
        </Button>
      </div>
      <pre tabIndex={0} aria-label={label} className="max-h-96 overflow-auto px-3 pb-3 text-xs leading-relaxed text-ink">
        {text}
      </pre>
    </div>
  );
}
