"use client";

import { Button } from "@/components/ui/Button";

/** Druckansicht: die Seite selbst ist druckfähig (Navigation und Bedienelemente entfallen per CSS). */
export function PrintButton() {
  return (
    <Button variant="secondary" size="sm" className="print:hidden" onClick={() => window.print()}>
      Drucken
    </Button>
  );
}
