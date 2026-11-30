import Link from "next/link";

/** Hinweis statt Auswertung, solange die Buchhaltung nicht eingerichtet oder nicht eingeschaltet ist (es wird nichts berechnet). */
export function GateNotice({ setUp }: { setUp: boolean }) {
  return setUp ? (
    <p role="status" className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm" data-gate="disabled">
      Die Buchhaltung ist nicht eingeschaltet. Die Auswertungen sind erst nach dem Einschalten verfügbar.
    </p>
  ) : (
    <p role="status" className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm" data-gate="not-set-up">
      Die Buchhaltung ist noch nicht eingerichtet.{" "}
      <Link href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
        Zur Einrichtung
      </Link>
    </p>
  );
}

/** Feste Meldung, wenn eine Auswertung nicht berechnet werden kann. */
export function ReportError({ text }: { text: string }) {
  return (
    <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] border border-stamp px-4 py-3 text-sm text-stamp" data-report-error>
      {text}
    </p>
  );
}
