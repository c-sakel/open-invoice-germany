"use client";

/** Macht aus einem Angebot oder einer Auftragsbestätigung mit einem Klick einen Rechnungsentwurf mit allen Positionen. */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";

export function ConvertToInvoiceButton({ quoteId }: { quoteId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function convert() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${quoteId}/convert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ toKind: "INVOICE" }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || body.id === undefined) {
        setError(body.error ?? "Die Rechnung konnte nicht erstellt werden.");
        setBusy(false);
        return;
      }
      router.push(`/rechnungen/${body.id}`);
      router.refresh();
    } catch {
      setError("Keine Verbindung. Bitte noch einmal versuchen.");
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="primary" size="sm" disabled={busy} onClick={convert}>
        {busy ? "Wird erstellt …" : "Rechnung erstellen"}
      </Button>
      {error !== null && (
        <span role="alert" className="text-sm text-stamp">
          {error}
        </span>
      )}
    </>
  );
}
