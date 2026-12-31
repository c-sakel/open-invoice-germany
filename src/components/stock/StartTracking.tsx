"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { startTrackingAction } from "@/app/actions/stock";
import { Button } from "@/components/ui/Button";

/** Artikel ohne Bestandsfuehrung: ein Satz, ein Knopf. */
export function StartTracking({ productId }: { productId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-soft">Für diesen Artikel wird noch kein Lagerbestand geführt. Eingeschaltet zieht jede fertige Rechnung die verkaufte Menge ab.</p>
      <Button
        variant="primary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await startTrackingAction(productId);
            setError(res.error);
            if (res.ok) router.refresh();
          })
        }
      >
        Lagerbestand führen
      </Button>
      {error && <p role="alert" className="text-sm text-stamp">{error}</p>}
    </div>
  );
}
