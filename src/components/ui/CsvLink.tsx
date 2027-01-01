import { buttonClass } from "@/components/ui/Button";

/** Download-Link „CSV“ fuer die Aktion einer Karte (Phase 17c, Task 3); Ziel: `/api/reports/<typ>.csv`. */
export function CsvLink({ href, what }: { href: string; what: string }) {
  return (
    <a href={href} download aria-label={`${what} als CSV herunterladen`} className={`${buttonClass("quiet", "sm")} max-sm:order-last`}>
      CSV
    </a>
  );
}
