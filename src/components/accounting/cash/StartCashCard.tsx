"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { startCashAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { parseEuroInput } from "../accounting-ui";
import { AmountField, Field } from "./CashFields";

/** Kasse in einem Schritt einrichten: wie viel Geld liegt darin, woher stammt es, fertig. */
export function StartCashCard({ initialKey, enabled }: { initialKey: string; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState<"BANK" | "PRIVATE">("BANK");
  const [name, setName] = useState("Kasse");
  const [error, setError] = useState<string | null>(null);
  const cents = amount.trim() === "" ? 0 : parseEuroInput(amount);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (cents === null) return setError("Bitte einen Betrag eintragen, zum Beispiel 150,00. Ist die Kasse leer, lass das Feld frei.");
    start(async () => {
      let r;
      try {
        r = await startCashAction({ name, openingCents: cents, source, idempotencyKey: initialKey });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte noch einmal auf den Knopf klicken.");
      }
      if (!r.ok) return setError(r.error);
      router.push(`/buchhaltung/kasse/${r.data.id}${r.data.opening === "DONE" ? "" : r.data.opening === "EXISTS" ? "?start=vorhanden" : "?start=offen"}`);
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="card max-w-2xl space-y-5 p-5 sm:p-7" aria-label="Kassenbuch starten">
      <div className="space-y-1">
        <h2 className="text-xl font-bold text-ink">Kassenbuch starten</h2>
        <p className="text-ink-soft">Zähl das Geld in deiner Kasse und trag den Betrag ein. Danach kannst du sofort loslegen.</p>
      </div>
      <AmountField label="So viel Geld liegt jetzt in der Kasse" value={amount} onChange={setAmount} />
      {cents !== null && cents > 0 ? (
        <fieldset className="space-y-2 text-sm">
          <legend className="font-medium text-ink-soft">Woher stammt das Geld?</legend>
          {(
            [
              ["BANK", "Vom Geschäftskonto abgehoben"],
              ["PRIVATE", "Privat hineingelegt"],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex min-h-9 items-center gap-2.5">
              <input type="radio" name="source" className="size-5 accent-pen" checked={source === value} onChange={() => setSource(value)} />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-ink-soft">Name ändern</summary>
        <Field label="Name des Kassenbuchs" className="mt-3">
          <input value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} className={`${inputCls} w-full min-w-0`} />
        </Field>
      </details>
      <ErrorBanner message={error ?? undefined} />
      <Button type="submit" variant="primary" disabled={busy || !enabled || name.trim() === ""}>
        {busy ? "Wird angelegt …" : "Kassenbuch starten"}
      </Button>
    </form>
  );
}
