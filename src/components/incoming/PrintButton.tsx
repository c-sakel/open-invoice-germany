"use client";

import { buttonClass } from "@/components/ui/Button";

/** Öffnet den Druckdialog des Browsers. */
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className={`${buttonClass("secondary")} print:hidden`}>
      Drucken
    </button>
  );
}
