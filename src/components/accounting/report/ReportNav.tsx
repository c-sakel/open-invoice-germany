import { AllowedLink } from "@/components/auth/AllowedLink";
import { REPORTS_BASE } from "./result-ui";

/** Zurück zur Übersicht aller Auswertungen; steht über jeder einzelnen. */
export function ReportNav() {
  return (
    <AllowedLink href={REPORTS_BASE} className="-mt-2 inline-flex min-h-9 items-center text-sm text-ink-muted hover:text-ink print:hidden">
      ← Alle Auswertungen
    </AllowedLink>
  );
}
