"use client";

/** Eingabe einer Zeit von Hand oder zum Aendern. */
import { useState, type FormEvent } from "react";
import { saveTimeAction } from "@/app/actions/time";
import type { ActionResult } from "@/app/actions/result";
import { CustomerSelect, fieldCls, Labeled } from "@/components/travel/fields";
import { Button } from "@/components/ui/Button";
import type { ActionNote } from "@/components/ui/use-action";
import { timeCents } from "@/domain/time/calc";
import { toCents } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";

export interface TimeDraft {
  id?: string;
  customerId: string | null;
  day: string;
  hours: string;
  minutes: string;
  activity: string;
  rate: string;
  billable: boolean;
}

const whole = (v: string): number | null => (v.trim() === "" ? 0 : /^\d{1,4}$/.test(v.trim()) ? Number(v) : null);

export function TimeForm({
  initial,
  rateFor,
  run,
  pending,
  onClose,
}: {
  initial: TimeDraft;
  /** Zuletzt verwendeter Stundensatz des Kunden als Vorschlag. */
  rateFor: (customerId: string | null) => string;
  run: (call: () => Promise<ActionResult>, done: (res: ActionResult) => ActionNote | null | void) => void;
  pending: boolean;
  onClose: () => void;
}) {
  const [d, setD] = useState(initial);
  const [rateTouched, setRateTouched] = useState(initial.id !== undefined);
  const set = (patch: Partial<TimeDraft>) => setD((old) => ({ ...old, ...patch }));
  const h = whole(d.hours);
  const m = whole(d.minutes);
  const total = h === null || m === null ? 0 : h * 60 + m;
  const rate = d.rate.trim() === "" ? 0 : toCents(d.rate);

  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      async () => {
        if (h === null || m === null) return { ok: false, error: "Bitte Stunden und Minuten als ganze Zahlen eingeben." };
        if (rate === null) return { ok: false, error: "Bitte den Stundensatz so eingeben: 90 oder 90,50." };
        return saveTimeAction({ customerId: d.customerId ?? "", day: d.day, minutes: total, activity: d.activity, rateCents: rate, billable: d.billable }, d.id);
      },
      (res) => {
        if (res.ok) onClose();
      },
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-[var(--radius-card)] bg-well p-4">
      <h2 className="text-[0.9375rem] font-semibold text-ink">{d.id ? "Zeit ändern" : "Zeit eintragen"}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <CustomerSelect value={d.customerId} onChange={(customerId) => set({ customerId, ...(rateTouched ? {} : { rate: rateFor(customerId) }) })} />
        <Labeled label="Was hast du gemacht?">
          <input className={fieldCls} maxLength={500} value={d.activity} onChange={(e) => set({ activity: e.target.value })} />
        </Labeled>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Labeled label="Tag" className="col-span-2 sm:col-span-1">
          <input type="date" required className={fieldCls} value={d.day} onChange={(e) => set({ day: e.target.value })} />
        </Labeled>
        <Labeled label="Stunden">
          <input className={fieldCls} inputMode="numeric" autoComplete="off" placeholder="0" value={d.hours} onChange={(e) => set({ hours: e.target.value })} />
        </Labeled>
        <Labeled label="Minuten">
          <input className={fieldCls} inputMode="numeric" autoComplete="off" placeholder="0" value={d.minutes} onChange={(e) => set({ minutes: e.target.value })} />
        </Labeled>
        <Labeled label="Stundensatz in €" className="col-span-2 sm:col-span-1">
          <input
            className={fieldCls}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            value={d.rate}
            onChange={(e) => {
              setRateTouched(true);
              set({ rate: e.target.value });
            }}
          />
        </Labeled>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink">
        <input type="checkbox" className="h-5 w-5" checked={d.billable} onChange={(e) => set({ billable: e.target.checked })} />
        Dem Kunden berechnen
        {d.billable && total > 0 && rate !== null && rate > 0 && <span className="ml-auto text-base font-semibold tabular-nums">{formatCents(timeCents(total, rate))}</span>}
      </label>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending} className="min-h-12 flex-1 text-base sm:flex-none sm:px-8">
          {pending ? "Speichert…" : "Speichern"}
        </Button>
        <Button variant="quiet" className="min-h-12" onClick={onClose}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
