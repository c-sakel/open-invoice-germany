"use client";

/** Start/Stopp-Uhr. Sie läuft auf dem Server; die Anzeige zählt nur mit. */
import { useId, useState, type FormEvent } from "react";
import { discardTimerAction, startTimerAction, stopTimerAction } from "@/app/actions/time";
import { ProjectDot } from "@/components/project/ProjectDot";
import { fieldCls, Labeled } from "@/components/travel/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { toCents } from "@/lib/editor/parse";
import { TargetFields } from "./TargetFields";
import { useTimes } from "./TimesProvider";
import { useElapsed } from "./use-elapsed";

export interface TimerView {
  projectName: string | null;
  projectColor: string | null;
  customerName: string;
  activity: string;
  projectId: string | null;
  /** Bereits vergangen beim Laden der Seite (Uhr des Servers). */
  elapsedMs: number;
  startedLabel: string;
}

function Running({ timer }: { timer: TimerView }) {
  const { run, pending, ask } = useTimes();
  const time = useElapsed(timer.elapsedMs);
  return (
    <Card>
      <div className="flex flex-col items-center gap-4 sm:flex-row">
        <p className="text-5xl font-semibold text-ink tabular-nums sm:text-4xl" role="timer">
          {time}
        </p>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <p className="flex items-center justify-center gap-2 font-medium break-words text-ink sm:justify-start">
            {timer.projectColor && <ProjectDot color={timer.projectColor} />}
            {timer.projectName ?? timer.customerName}
          </p>
          <p className="text-sm break-words text-ink-soft">
            {timer.activity}
            {timer.projectName && <span className="text-ink-muted"> · {timer.customerName}</span>}
          </p>
          <p className="text-xs text-ink-muted">Gestartet {timer.startedLabel}. Du kannst das Handy ruhig weglegen.</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row-reverse">
          <Button variant="primary" disabled={pending} className="min-h-14 text-lg sm:min-h-12 sm:px-6 sm:text-base" onClick={() => run(() => stopTimerAction())}>
            Stopp und eintragen
          </Button>
          <Button variant="danger-quiet" disabled={pending} className="min-h-11" onClick={() => ask("Die laufende Zeit verwerfen? Es wird nichts eingetragen.", "Verwerfen", () => run(() => discardTimerAction()))}>
            Verwerfen
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Start() {
  const { run, pending, projects, rateFor, activities, projectId: fixed, open } = useTimes();
  const preset = projects.find((p) => p.id === fixed);
  const [target, setTarget] = useState({ projectId: preset?.id ?? "", customerId: preset?.customerId ?? null });
  const [activity, setActivity] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const listId = useId();
  const shownRate = rate ?? rateFor(target.projectId, target.customerId);
  const wide = projects.some((p) => p.status === "ACTIVE") && !preset;

  function start(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const rateCents = shownRate.trim() === "" ? 0 : toCents(shownRate);
      if (rateCents === null) return { ok: false, error: "Bitte den Stundensatz so eingeben: 90 oder 90,50." };
      const res = await startTimerAction({ projectId: target.projectId || null, customerId: target.customerId, activity, rateCents });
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
        <div className={`grid gap-3 sm:grid-cols-2 ${wide ? "lg:grid-cols-[1.2fr_1.2fr_1.6fr_0.7fr]" : "lg:grid-cols-[1.2fr_1.6fr_0.7fr]"}`}>
          <TargetFields {...target} locked={preset !== undefined} onChange={setTarget} />
          <Labeled label="Was machst du?">
            <input className={fieldCls} maxLength={500} required list={listId} autoComplete="off" value={activity} onChange={(e) => setActivity(e.target.value)} />
          </Labeled>
          <datalist id={listId}>
            {activities.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
          <Labeled label="Stundensatz in €">
            <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="0,00" value={shownRate} onChange={(e) => setRate(e.target.value)} />
          </Labeled>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" variant="primary" disabled={pending} className="min-h-14 text-lg sm:min-h-12 sm:px-10 sm:text-base">
            Start
          </Button>
          <Button variant="quiet" className="min-h-11" onClick={() => open({ ...target, activity, ...(rate === null ? { rate: shownRate } : { rate }) })}>
            Zeit von Hand eintragen
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function TimerCard({ timer }: { timer: TimerView | null }) {
  return timer ? <Running key={timer.startedLabel} timer={timer} /> : <Start />;
}
