import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import type { BookingQueueDto } from "./incoming-nav";

/** Kopfzeile beim Buchen der Reihe nach: Fortschritt, Ueberspringen (ohne zu buchen) und nach dem Buchen weiter. */
export function IncomingQueueBar({ queue, booked }: { queue: BookingQueueDto; booked: boolean }) {
  const { pos, total, next } = queue;
  const done = booked ? pos : pos - 1;
  return (
    <section aria-label="Belege der Reihe nach buchen" className="space-y-2 rounded-[var(--radius-card)] bg-pen-wash px-4 py-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium whitespace-nowrap text-ink">
          Beleg {pos} von {total}
        </p>
        <div className="flex items-center gap-1 whitespace-nowrap">
          <AllowedLink hide href="/eingang" className={`${buttonClass("quiet", "sm")} min-h-11`}>
            Beenden
          </AllowedLink>
          {next ? (
            <AllowedLink hide href={next.href} className={`${buttonClass(booked ? "primary" : "secondary")} min-h-11`}>
              {booked ? "Nächster Beleg" : "Überspringen"}
            </AllowedLink>
          ) : null}
        </div>
      </div>
      <div role="progressbar" aria-label="Fortschritt" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-1.5 overflow-hidden rounded-full bg-sheet">
        <div className="h-full rounded-full bg-pen-fill" style={{ width: `${Math.round((done / total) * 100)}%` }} />
      </div>
      {next ? null : (
        <p className="text-ink-soft">
          {booked ? "Das war der letzte Beleg dieser Reihe." : "Das ist der letzte Beleg dieser Reihe."} Übersprungene Belege bleiben in der Liste offen.
        </p>
      )}
    </section>
  );
}
