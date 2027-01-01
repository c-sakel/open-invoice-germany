"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { forgetSupplierAction, pinSupplierAction } from "@/app/actions/incoming-learning";
import { Button } from "@/components/ui/Button";
import type { SupplierLearningView } from "@/domain/accounting/incoming/supplier-rule";
import { taxCodeLabel } from "./incoming-accounting-ui";

export const KEY_KIND_LABEL: Readonly<Record<string, string>> = { CONTACT: "Kontakt", VAT: "USt-IdNr.", IBAN: "IBAN", NAME: "Name" };

export function postingLabel(p: { categoryName: string; taxCode: string | null }): string {
  return `${p.categoryName}, ${p.taxCode === null ? "Steuer aus dem Beleg" : taxCodeLabel(p.taxCode)}`;
}

/** „Immer so vorschlagen“ und „Gelerntes vergessen“ zum Lieferanten eines Belegs. Ändert nur Vorschläge, nie Buchungen. */
export function IncomingLearning({ id, learning }: { id: string; learning: SupplierLearningView }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState<{ text: string; failed: boolean } | null>(null);
  const { kind, pinned, pinnable, bookings } = learning;
  const same = pinned !== null && pinnable !== null && pinned.categoryKey === pinnable.categoryKey && (kind === "NAME" || pinned.taxCode === pinnable.taxCode);

  function run(action: () => ReturnType<typeof pinSupplierAction>, done: string) {
    setMsg(null);
    start(async () => {
      try {
        const r = await action();
        setMsg(r.ok ? { text: done, failed: false } : { text: r.error, failed: true });
        if (r.ok) {
          setAsking(false);
          router.refresh();
        }
      } catch {
        setMsg({ text: "Die Aktion ist fehlgeschlagen.", failed: true });
      }
    });
  }

  return (
    <section aria-label="Vorschläge für diesen Lieferanten" className="space-y-2 card p-5 text-sm">
      <h2 className="text-sm font-medium text-ink">Vorschläge für diesen Lieferanten</h2>
      {kind === null ? (
        <p className="text-ink-muted">Der Lieferant ist nicht erkennbar. Mit einem zugeordneten Kontakt oder erfassten Kopfdaten lernt die App aus den Buchungen.</p>
      ) : (
        <>
          <p className="text-ink-soft">
            {pinned !== null ? `Immer so: ${postingLabel(pinned)}.` : bookings > 0 ? `Gelernt aus ${bookings === 1 ? "der letzten Buchung" : `den letzten ${bookings} Buchungen`}.` : "Noch nichts gelernt."}{" "}
            <span className="text-ink-muted">(erkannt an: {KEY_KIND_LABEL[kind]}) Gebucht wird nie von selbst.</span>
          </p>
          {kind === "NAME" ? <p className="text-xs text-ink-muted">Bei gleichem Namen wird nur die Kategorie vorgeschlagen, der Steuerschlüssel kommt aus dem Beleg.</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            {pinnable !== null && !same ? (
              <Button variant="secondary" size="sm" className="max-w-full whitespace-normal! text-left" disabled={busy} onClick={() => run(() => pinSupplierAction(id), "Vorgabe gespeichert.")}>
                Immer so vorschlagen: {postingLabel(kind === "NAME" ? { ...pinnable, taxCode: null } : pinnable)}
              </Button>
            ) : null}
            {pinned !== null || bookings > 0 ? (
              asking ? (
                <>
                  <span>Vorgabe und bisherige Buchungen nicht mehr für Vorschläge verwenden?</span>
                  <Button variant="danger-quiet" size="sm" disabled={busy} onClick={() => run(() => forgetSupplierAction({ incomingInvoiceId: id }), "Vergessen. Die Buchungen selbst sind unverändert.")}>
                    Ja, vergessen
                  </Button>
                  <Button variant="quiet" size="sm" disabled={busy} onClick={() => setAsking(false)}>
                    Abbrechen
                  </Button>
                </>
              ) : (
                <Button variant="quiet" size="sm" disabled={busy} onClick={() => setAsking(true)}>
                  Gelerntes vergessen
                </Button>
              )
            ) : null}
          </div>
          {learning.pinHint !== null ? <p className="text-xs text-ink-muted">„Immer so vorschlagen“: {learning.pinHint}</p> : null}
        </>
      )}
      {msg !== null ? (
        <p role={msg.failed ? "alert" : "status"} className={msg.failed ? "text-red-900" : "text-ink-muted"}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
