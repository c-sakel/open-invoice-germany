"use client";

/** Eingabe einer Zeit von Hand oder zum Ändern. Start und Ende sind freiwillig; aus beiden ergibt sich die Dauer. */
import { useId, useState, type FormEvent } from "react";
import { saveTimeAction } from "@/app/actions/time";
import { fieldCls, Labeled } from "@/components/travel/fields";
import { Button } from "@/components/ui/Button";
import { clockDuration, durationLabel, minutesBetween, parseDuration, timeCents } from "@/domain/time/calc";
import { toCents } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";
import { TargetFields } from "./TargetFields";
import { useTimes, type TimeDraft } from "./TimesProvider";

export function TimeForm({ initial }: { initial: TimeDraft }) {
  const { run, pending, close, rateFor, projects, people, me, activities, projectId: fixed } = useTimes();
  const [d, setD] = useState(initial);
  const [rateTouched, setRateTouched] = useState(initial.id !== undefined);
  const listId = useId();
  const set = (patch: Partial<TimeDraft>) => setD((old) => ({ ...old, ...patch }));
  const minutes = parseDuration(d.duration);
  const rate = d.rate.trim() === "" ? 0 : toCents(d.rate);
  const locked = fixed !== undefined && d.projectId === fixed;

  function setClock(patch: { startTime?: string; endTime?: string }) {
    setD((old) => {
      const next = { ...old, ...patch };
      return next.startTime && next.endTime ? { ...next, duration: clockDuration(minutesBetween(next.startTime, next.endTime)) } : next;
    });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      async () => {
        if (minutes === null) return { ok: false, error: "Die Dauer bitte so eingeben: 1:30 oder 1,5." };
        if (rate === null) return { ok: false, error: "Bitte den Stundensatz so eingeben: 90 oder 90,50." };
        return saveTimeAction(
          {
            projectId: d.projectId || null, customerId: d.customerId, day: d.day, minutes, startTime: d.startTime || null, endTime: d.endTime || null, activity: d.activity, rateCents: rate,
            billable: d.billable, ...(people.length > 1 ? { person: d.person } : {}),
          },
          d.id,
        );
      },
      (res) => {
        if (res.ok) close();
      },
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 card p-5" aria-label={d.id ? "Zeit ändern" : "Zeit eintragen"}>
      <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">{d.id ? "Zeit ändern" : "Zeit eintragen"}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.4fr]">
        <TargetFields
          projectId={d.projectId}
          customerId={d.customerId}
          locked={locked}
          onChange={(t) => set({ ...t, ...(rateTouched ? {} : { rate: rateFor(t.projectId, t.customerId), billable: projects.find((p) => p.id === t.projectId)?.rateCents !== 0 }) })}
        />
        <Labeled label="Was hast du gemacht?" className={projects.some((p) => p.status === "ACTIVE") && !locked ? "sm:col-span-2 lg:col-span-1" : ""}>
          <input className={fieldCls} maxLength={500} required list={listId} autoComplete="off" value={d.activity} onChange={(e) => set({ activity: e.target.value })} />
        </Labeled>
        <datalist id={listId}>
          {activities.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Labeled label="Tag" className="col-span-2 sm:col-span-1">
          <input type="date" required className={fieldCls} value={d.day} onChange={(e) => set({ day: e.target.value })} />
        </Labeled>
        <Labeled label="Start (freiwillig)">
          <input type="time" className={fieldCls} value={d.startTime} onChange={(e) => setClock({ startTime: e.target.value })} />
        </Labeled>
        <Labeled label="Ende (freiwillig)">
          <input type="time" className={fieldCls} value={d.endTime} onChange={(e) => setClock({ endTime: e.target.value })} />
        </Labeled>
        <Labeled label="Dauer, z. B. 1:30 oder 1,5">
          <input className={`${fieldCls} font-semibold`} inputMode="text" autoComplete="off" required placeholder="1:30" value={d.duration} aria-invalid={minutes === null} onChange={(e) => set({ duration: e.target.value })} />
        </Labeled>
        <Labeled label="Stundensatz in €">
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
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink">
          <input type="checkbox" className="h-5 w-5" checked={d.billable} onChange={(e) => set({ billable: e.target.checked })} />
          Dem Kunden berechnen
        </label>
        {people.length > 1 && (
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink-soft">
            Person
            <select className={fieldCls} value={d.person} onChange={(e) => set({ person: e.target.value })}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === me ? `${p.name} (du)` : p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {minutes !== null && minutes > 0 && (
          <span className="ml-auto text-sm text-ink-soft tabular-nums">
            {durationLabel(minutes)}
            {d.billable && rate !== null && rate > 0 && <span className="ml-2 text-base font-semibold text-ink">{formatCents(timeCents(minutes, rate))}</span>}
          </span>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending} className="min-h-12 flex-1 text-base sm:flex-none sm:px-8">
          {pending ? "Speichert…" : "Speichern"}
        </Button>
        <Button variant="quiet" className="min-h-12" onClick={close}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
