"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { countCashAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import {
  ConfirmDialog,
  type ConfirmDialogHandle,
} from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { parseEuroInput } from "../accounting-ui";
import { cashFlowsFor, type CategoryOption } from "../bank-cash-ui";

interface Props {
  cashBookId: string;
  categories: readonly CategoryOption[];
  today: string;
  initialKey: string;
  /** Buchbestand (Journalsaldo) zur Anzeige; die Differenz rechnet der Server am gewaehlten Tag. */
  bookBalanceCents: number;
  enabled: boolean;
}

/** Kassensturz: gezaehlter Bestand am Tag; bei Differenz ist die Differenz-Kategorie Pflicht. Die Differenz wird immer ohne Steuer gebucht. */
export function CashCountDialog({
  cashBookId,
  categories,
  today,
  initialKey,
  bookBalanceCents,
  enabled,
}: Props) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [date, setDate] = useState(today);
  const [counted, setCounted] = useState("");
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const options = categories.filter((c) => cashFlowsFor(c).length > 0);

  function confirm() {
    setError(null);
    const cents = parseEuroInput(counted);
    if (cents === null)
      return setError("Gezählter Bestand: Betrag wie 123,45.");
    start(async () => {
      let r;
      try {
        r = await countCashAction({
          cashBookId,
          date,
          countedCents: cents,
          idempotencyKey: key,
          ...(category !== "" ? { differenceCategoryKey: category } : {}),
          ...(note.trim() !== "" ? { note: note.trim() } : {}),
        });
      } catch {
        return setError(
          "Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.",
        );
      }
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      setInfo(
        r.data.differenceCents === 0
          ? `Kassensturz erfasst: keine Differenz (Buchbestand ${formatCents(r.data.bookBalanceCents)}).`
          : `Kassensturz erfasst: Buchbestand ${formatCents(r.data.bookBalanceCents)}, gezählt ${formatCents(r.data.countedCents)}, Differenz ${formatCents(r.data.differenceCents)} gebucht.`,
      );
      setCounted("");
      setNote("");
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      <input type="hidden" name="idempotencyKey" value={key} />
      <Button
        variant="secondary"
        disabled={!enabled || busy}
        onClick={() => dialog.current?.open()}
      >
        Kassensturz
      </Button>
      {info && (
        <p role="status" className="text-sm text-seal">
          {info}
        </p>
      )}
      <ConfirmDialog
        ref={dialog}
        size="md"
        title="Kassensturz"
        message={
          <div className="space-y-3 text-sm">
            <p>{`Aktueller Buchbestand: ${formatCents(bookBalanceCents)}. Gezählt wird der Bestand am Tagesende des gewählten Tages.`}</p>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Tag
              <input
                type="date"
                value={date}
                max={today}
                onChange={(e) => setDate(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Gezählter Bestand
              <input
                inputMode="decimal"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                placeholder="0,00"
                className={`${inputCls} text-right`}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Kategorie für eine Differenz (Pflicht, wenn der gezählte Bestand
              vom Buchbestand abweicht)
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputCls}
              >
                <option value="">Keine Differenz erwartet</option>
                {options.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-ink-muted">
              Die Differenz wird ohne Steuer gebucht.
            </p>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Bemerkung (optional)
              <input
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                className={inputCls}
              />
            </label>
            <ErrorBanner message={error ?? undefined} />
          </div>
        }
        confirmLabel="Kassensturz erfassen"
        confirmDisabled={counted.trim() === ""}
        busy={busy}
        onConfirm={confirm}
      />
    </div>
  );
}
