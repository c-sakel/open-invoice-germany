"use client";

import { fetchFeedsAction } from "@/app/bankabgleich/verbinden/actions";
import { Button, type ButtonVariant } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

/** Umsaetze sofort holen (Verbindungen ohne PIN). Ohne `connectionId` alle auf einmal. */
export function FetchNowButton({ connectionId = null, variant = "primary" }: { connectionId?: string | null; variant?: ButtonVariant }) {
  const { run, pending, note } = useAction();
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Button
        variant={variant}
        disabled={pending}
        onClick={() => run(() => fetchFeedsAction(connectionId), (r) => (r.ok ? { ok: r.data.problems.length === 0, text: [r.data.text, ...r.data.problems].join(" ") } : undefined))}
      >
        {pending ? "Wird abgerufen …" : "Jetzt abrufen"}
      </Button>
      {note ? (
        <p role="status" className={`max-w-prose rounded-md px-3 py-2 text-sm ${note.ok ? "bg-ledger-tint/12 text-ledger" : "bg-seal-tint/12 text-seal"}`}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
