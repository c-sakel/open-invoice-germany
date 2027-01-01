import Link from "next/link";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { buttonClass } from "@/components/ui/Button";

/** Jahreswechsel: ohne Geschaeftsjahr laesst sich nichts eintragen. Vor dem ersten Formular sagen, nicht erst als Fehler danach. */
export function YearMissing({ year }: { year: number }) {
  return (
    <div role="status" className="max-w-3xl space-y-3 rounded-[var(--radius-card)] bg-seal-tint/12 p-5 text-sm">
      <p className="font-semibold text-seal">Das Jahr {year} ist in der Buchhaltung noch nicht angelegt</p>
      <p className="text-ink-soft">Erst danach kannst du für {year} etwas in die Kasse eintragen. Das macht der Inhaber unter Einstellungen, Buchhaltung, einmal im Jahr.</p>
      <IfAllowed href="/einstellungen">
        <Link href="/einstellungen/buchhaltung" className={buttonClass("primary", "sm")}>
          Jahr {year} anlegen
        </Link>
      </IfAllowed>
    </div>
  );
}
