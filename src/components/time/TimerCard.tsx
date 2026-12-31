"use client";

/** Start/Stopp-Uhr. Sie laeuft auf dem Server; die Anzeige zaehlt nur mit. */
import { useEffect, useState, type FormEvent } from "react";
import { startTimerAction, stopTimerAction } from "@/app/actions/time";
import type { ActionResult } from "@/app/actions/result";
import { CustomerSelect, fieldCls, Labeled } from "@/components/travel/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { toCents } from "@/lib/editor/parse";

export interface TimerView {
  customerName: string;
  activity: string;
  /** Bereits vergangen beim Laden der Seite (Uhr des Servers). */
  elapsedMs: number;
  startedLabel: string;
}
type Run = (call: () => Promise<ActionResult>) => void;

const two = (n: number): string => String(n).padStart(2, "0");

function Elapsed({ elapsedMs }: { elapsedMs: number }) {
  const [ms, setMs] = useState(elapsedMs);
  useEffect(() => {
    const base = Date.now() - elapsedMs;
    const t = setInterval(() => setMs(Date.now() - base), 1000);
    return () => clearInterval(t);
  }, [elapsedMs]);
  const s = Math.max(0, Math.floor(ms / 1000));
  return (
    <p className="text-center text-5xl font-semibold text-ink tabular-nums" role="timer">
      {Math.floor(s / 3600)}:{two(Math.floor(s / 60) % 60)}:{two(s % 60)}
    </p>
  );
}

export function TimerCard({ timer, rateFor, run, pending, onManual, onDiscard }: { timer: TimerView | null; rateFor: (customerId: string | null) => string; run: Run; pending: boolean; onManual: () => void; onDiscard: () => void }) {
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [activity, setActivity] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const shownRate = rate ?? rateFor(customerId);

  if (timer) {
    return (
      <Card>
        <div className="space-y-4">
          <div className="text-center">
            <p className="font-medium break-words text-ink">{timer.customerName}</p>
            <p className="text-sm break-words text-ink-soft">{timer.activity}</p>
          </div>
          <Elapsed elapsedMs={timer.elapsedMs} />
          <p className="text-center text-xs text-ink-muted">Gestartet {timer.startedLabel}. Du kannst das Handy ruhig weglegen.</p>
          <Button variant="primary" disabled={pending} className="min-h-14 w-full text-lg" onClick={() => run(() => stopTimerAction())}>
            Stopp und eintragen
          </Button>
          <Button variant="danger-quiet" disabled={pending} className="min-h-11 w-full" onClick={onDiscard}>
            Verwerfen
          </Button>
        </div>
      </Card>
    );
  }

  function start(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const rateCents = shownRate.trim() === "" ? 0 : toCents(shownRate);
      if (rateCents === null) return { ok: false, error: "Bitte den Stundensatz so eingeben: 90 oder 90,50." };
      const res = await startTimerAction({ customerId: customerId ?? "", activity, rateCents });
      if (res.ok) {
        setActivity("");
        setRate(null);
      }
      return res;
    });
  }

  return (
    <Card title="Uhr starten">
      <form onSubmit={start} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[2fr_2fr_1fr]">
          <CustomerSelect value={customerId} onChange={setCustomerId} />
          <Labeled label="Was machst du?">
            <input className={fieldCls} maxLength={500} value={activity} onChange={(e) => setActivity(e.target.value)} />
          </Labeled>
          <Labeled label="Stundensatz in €">
            <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="0,00" value={shownRate} onChange={(e) => setRate(e.target.value)} />
          </Labeled>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" variant="primary" disabled={pending} className="min-h-14 text-lg sm:min-h-12 sm:px-10 sm:text-base">
            Start
          </Button>
          <Button variant="quiet" className="min-h-11" onClick={onManual}>
            Zeit von Hand eintragen
          </Button>
        </div>
      </form>
    </Card>
  );
}
