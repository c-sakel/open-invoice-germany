"use client";

import { fetchFeedsAction } from "@/app/bankabgleich/verbinden/actions";
import { Button, type ButtonVariant } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

/** Umsaetze sofort holen (Verbindungen ohne PIN). Ohne `connectionId` alle auf einmal. */
export function FetchNowButton({ connectionId = null, variant = "primary" }: { connectionId?: string | null; variant?: ButtonVariant }) {
  const { run, pending, note } = useAction();
  return (
    // Der Hinweis steht unter der ganzen Knopfreihe, damit die Nachbarknoepfe nicht springen.
    <div className="contents">
      <Button
        variant={variant}
        disabled={pending}
        onClick={() => run(() => fetchFeedsAction(connectionId), (r) => (r.ok ? { ok: r.data.problems.length === 0, text: [r.data.text, ...r.data.problems].join(" ") } : undefined))}
      >
        {pending ? "Wird abgerufen …" : "Jetzt abrufen"}
      </Button>
      {note ? (
        <p role="status" className={`order-last basis-full rounded-md px-3 py-2 text-sm ${note.ok ? "bg-ledger-tint/12 text-ledger" : "bg-seal-tint/12 text-seal"}`}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
