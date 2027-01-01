import Link from "next/link";
import { REPORTS_BASE } from "./result-ui";

/** Zurück zur Übersicht aller Auswertungen; steht über jeder einzelnen. */
export function ReportNav() {
  return (
    <Link href={REPORTS_BASE} className="-my-2 inline-flex min-h-9 items-center text-sm text-ink-muted hover:text-ink print:hidden">
      ← Alle Auswertungen
    </Link>
  );
}
