"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { AmountText } from "./AmountText";

export interface BankToastState {
  text: string;
  /** Rueckweg per Gegenbuchung. */
  onUndo?: () => void;
  /** Ohne Rueckweg an dieser Stelle: wo die Buchung steht. */
  link?: { label: string; href: string };
}

/** Meldung unten auf dem Bildschirm. Sie bleibt stehen, bis sie geschlossen wird oder eine neue kommt: „Rückgängig“ soll nicht weglaufen. */
export function BankToast({ toast, busy, onClose }: { toast: BankToastState | null; busy: boolean; onClose: () => void }) {
  const action = "shrink-0 font-medium underline underline-offset-2 disabled:opacity-60";
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--bottom-nav)+0.75rem)] z-40 flex justify-center px-4 lg:bottom-6">
      {toast ? (
        <div className="pointer-events-auto flex max-w-xl items-center gap-4 rounded-[var(--radius-control)] bg-ink px-4 py-3 text-sm text-paper">
          <p className="min-w-0 [overflow-wrap:anywhere]">
            <AmountText text={toast.text} />
          </p>
          {toast.onUndo ? (
            <button type="button" disabled={busy} onClick={toast.onUndo} className={action}>
              {busy ? "Moment …" : "Rückgängig"}
            </button>
          ) : null}
          {toast.link ? (
            <AllowedLink href={toast.link.href} className={action}>
              {toast.link.label}
            </AllowedLink>
          ) : null}
          <button type="button" onClick={onClose} aria-label="Meldung schließen" className="-mr-2 grid size-8 shrink-0 place-items-center text-lg leading-none">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
