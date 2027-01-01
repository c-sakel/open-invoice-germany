import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed, IfDenied } from "@/components/auth/RoleProvider";
import { CreateYearButton } from "@/components/accounting/CreateYearButton";
import { buttonClass } from "@/components/ui/Button";
import { ACCOUNTING_ERROR_MESSAGES } from "@/domain/accounting/errors";
import { berlinYear } from "@/lib/berlin-time";

const SETUP = "/einstellungen/buchhaltung";

/**
 * Statt einer Auswertung, solange die Buchhaltung nicht eingerichtet oder nicht eingeschaltet ist (es wird nichts
 * berechnet): warum hier nichts steht, ein Knopf zur Einrichtung und was ohne Buchhaltung schon geht.
 */
export function GateNotice({ setUp, what = "Diese Auswertung" }: { setUp: boolean; what?: string }) {
  return (
    <section role="status" className="card max-w-3xl space-y-3 p-4 sm:p-5.5" data-gate={setUp ? "disabled" : "not-set-up"}>
      <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">{setUp ? "Die Buchhaltung ist ausgeschaltet" : "Die Buchhaltung ist noch nicht eingerichtet"}</h2>
      <p className="text-sm text-ink-soft">
        {what} braucht gebuchte Rechnungen und Belege. Mit eingeschalteter Buchhaltung bucht das Programm sie für dich.{" "}
        {setUp ? "Deine Einstellungen sind noch da, du musst sie nur wieder einschalten." : "Die Einrichtung stellt dir ein paar Fragen und dauert wenige Minuten."}
      </p>
      <div className="flex flex-wrap gap-2">
        <IfAllowed href={SETUP}>
          <AllowedLink hide href={SETUP} className={buttonClass("primary")}>{setUp ? "Buchhaltung einschalten" : "Buchhaltung einrichten"}</AllowedLink>
        </IfAllowed>
        <AllowedLink hide href="/buchhaltung/uebersicht" className={buttonClass("secondary")}>Finanzübersicht ansehen</AllowedLink>
      </div>
      <IfDenied href={SETUP}>
        <p className="text-sm text-ink-soft">Einrichten kann das nur, wer den Inhaber-Zugang hat.</p>
      </IfDenied>
      <p className="text-sm text-ink-muted">Einnahmen, Ausgaben und offene Posten siehst du auch ohne Buchhaltung.</p>
    </section>
  );
}

/** Feste Meldung, wenn eine Auswertung nicht berechnet werden kann. Fehlt nur das neue Geschäftsjahr, steht gleich der Knopf dabei. */
export function ReportError({ text, year }: { text: string; year?: number }) {
  const thisYear = berlinYear(new Date());
  if (year !== undefined && (year === thisYear || year === thisYear + 1) && text === ACCOUNTING_ERROR_MESSAGES.FISCAL_YEAR_MISSING)
    return (
      <div role="status" className="max-w-3xl space-y-3 rounded-[var(--radius-card)] bg-seal-tint/12 p-5 text-sm" data-report-error>
        <p className="font-semibold text-seal">Das Geschäftsjahr {year} ist noch nicht angelegt</p>
        <p className="text-ink-soft">Danach siehst du hier deine Zahlen für {year}.</p>
        <CreateYearButton year={year} />
      </div>
    );
  return (
    <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] border border-stamp px-4 py-3 text-sm text-stamp" data-report-error>
      {text}
    </p>
  );
}
