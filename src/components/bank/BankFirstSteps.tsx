import Link from "next/link";
import type { ReactNode } from "react";
import { BankUploadForm } from "./BankUploadForm";

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-well font-medium text-ink tabular-nums">
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h2 className="pt-0.5 font-medium text-ink">{title}</h2>
        {children}
      </div>
    </li>
  );
}

/** Noch kein einziger Umsatz: Anleitung in drei Schritten statt einer leeren Liste. */
export function BankFirstSteps({ accountingEnabled, fetchReady }: { accountingEnabled: boolean; fetchReady: boolean }) {
  return (
    <section aria-label="So fängst du an" className="max-w-3xl space-y-5 rounded-[var(--radius-card)] border border-rule bg-sheet p-4 text-sm sm:p-6">
      <ol className="space-y-6">
        <Step n={1} title="Hol die Datei aus dem Onlinebanking">
          <p className="text-ink-soft">Öffne bei deiner Bank die Umsätze und wähle „Exportieren“ oder „Herunterladen“. Nimm CAMT (XML), wenn es das gibt, sonst CSV.</p>
        </Step>
        <Step n={2} title="Leg sie hier ab">
          <BankUploadForm first accountingEnabled={accountingEnabled} />
        </Step>
        <Step n={3} title="Nimm die Vorschläge an">
          <p className="text-ink-soft">Zu jeder Zahlung suchen wir die passende Rechnung{accountingEnabled ? ", den Beleg oder die Kategorie" : ""}. Du prüfst und nimmst an. Vorher wird nichts gebucht.</p>
        </Step>
      </ol>
      <p className="border-t border-rule pt-4 text-ink-soft">
        Lieber automatisch?{" "}
        {fetchReady ? "Oben unter „Konten abrufen“ holst du die Umsätze direkt von der Bank." : (
          <>
            Du kannst die Umsätze auch direkt von der Bank holen lassen:{" "}
            <Link href="/einstellungen/kontoabruf" className="font-medium text-pen underline">
              Kontoabruf einrichten
            </Link>
          </>
        )}
      </p>
    </section>
  );
}
