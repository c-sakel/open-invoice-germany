"use client";

/**
 * Formular „Fahrt“ oder „Reise“ mit Betrag schon beim Tippen (dieselbe Rechnung wie auf dem Server, der beim Speichern noch
 * einmal rechnet).
 */
import { useState, type FormEvent } from "react";
import { saveTravelAction } from "@/app/actions/travel";
import { Button } from "@/components/ui/Button";
import type { ActionNote } from "@/components/ui/use-action";
import { dayNumber, dayPlus, driveCents, germanDay, MEAL_LABELS, MEALS, tripCents, type Meal, type MealMap, type TripInput } from "@/domain/travel/calc";
import { driveSteps, tripSteps } from "@/domain/travel/describe";
import { FOREIGN_RATES_HINT, travelRates } from "@/domain/travel/rates";
import { fromCents, toCents } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";
import { MAX_TRIP_DAYS, type TravelEntryInput } from "@/schemas/travel";
import type { ActionResult } from "@/app/actions/result";
import { ProjectSelect } from "@/components/project/ProjectSelect";
import { fittingProjects, selectableProjects, type ProjectOption } from "@/domain/project/label";
import { CustomerSelect, fieldCls, Labeled } from "./fields";

export interface TravelDraft {
  kind: "DRIVE" | "TRIP";
  id?: string;
  day: string;
  startTime: string;
  endDay: string;
  endTime: string;
  fromPlace: string;
  toPlace: string;
  purpose: string;
  customerId: string | null;
  projectId: string;
  km: string;
  roundTrip: boolean;
  vehicle: "CAR" | "OTHER" | "COMPANY";
  abroad: boolean;
  country: string;
  fullDay: string;
  partialDay: string;
  meals: MealMap;
}

export type RunSave = (call: () => Promise<ActionResult>, done: (res: ActionResult) => ActionNote | null | void) => void;

const checkCls = "h-5 w-5 shrink-0";

/** Betrag und Rechenweg zum aktuellen Stand; null, solange etwas fehlt. */
function preview(d: TravelDraft): { cents: number; steps: string[] } | null {
  const rates = travelRates(Number(d.day.slice(0, 4)));
  if (!rates) return null;
  if (d.kind === "DRIVE") {
    const km = /^\d{1,4}$/.test(d.km.trim()) ? Number(d.km) : 0;
    if (km === 0 || d.vehicle === "COMPANY") return null;
    const cents = driveCents({ km, roundTrip: d.roundTrip, vehicle: d.vehicle }, rates);
    return { cents, steps: [driveSteps(km, d.roundTrip, d.vehicle, cents)] };
  }
  const span = dayNumber(d.endDay) - dayNumber(d.day);
  if (!d.startTime || !d.endTime || !(span >= 0 && span < MAX_TRIP_DAYS)) return null;
  const full = d.abroad ? toCents(d.fullDay) : rates.fullDayCents;
  const partial = d.abroad ? toCents(d.partialDay) : rates.partialDayCents;
  if (full === null || partial === null) return null;
  const t: TripInput = { day: d.day, startTime: d.startTime, endDay: d.endDay, endTime: d.endTime, fullDayCents: full, partialDayCents: partial, meals: d.meals };
  return { cents: tripCents(t), steps: tripSteps(t) };
}

function toInput(d: TravelDraft): TravelEntryInput {
  const common = { day: d.day, toPlace: d.toPlace, purpose: d.purpose, customerId: d.customerId, projectId: d.projectId || null };
  if (d.kind === "DRIVE") {
    return { ...common, kind: "DRIVE", fromPlace: d.fromPlace, km: d.km.trim() === "" ? 0 : Number(d.km.replace(",", ".")), roundTrip: d.roundTrip, vehicle: d.vehicle === "OTHER" ? "OTHER" : "CAR" };
  }
  return {
    ...common,
    kind: "TRIP",
    startTime: d.startTime,
    endDay: d.endDay,
    endTime: d.endTime,
    meals: d.meals,
    foreign: d.abroad ? { country: d.country, fullDayCents: toCents(d.fullDay) ?? 0, partialDayCents: toCents(d.partialDay) ?? 0 } : null,
  };
}

export function TravelForm({ initial, projects, run, pending, onClose }: { initial: TravelDraft; /** Leer = kein Feld. */ projects: readonly ProjectOption[]; run: RunSave; pending: boolean; onClose: () => void }) {
  const [d, setD] = useState(initial);
  const set = (patch: Partial<TravelDraft>) => setD((old) => ({ ...old, ...patch }));
  const result = preview(d);
  const fitting = fittingProjects(selectableProjects(projects, initial.projectId || null), d.customerId, d.projectId || null);
  const project = fitting.length > 0 && (
    <Labeled label="Projekt (freiwillig)" className="sm:max-w-sm">
      <ProjectSelect value={d.projectId} onChange={(id) => set({ projectId: id, customerId: d.customerId ?? projects.find((p) => p.id === id)?.customerId ?? null })} options={fitting} />
    </Labeled>
  );
  const year = Number(d.day.slice(0, 4));
  const rates = travelRates(year);
  const span = dayNumber(d.endDay) - dayNumber(d.day);
  const days = d.kind === "TRIP" && span >= 0 && span < MAX_TRIP_DAYS ? Array.from({ length: span + 1 }, (_, i) => dayPlus(d.day, i)) : [];

  function toggleMeal(day: string, meal: Meal, on: boolean) {
    const rest = (d.meals[day] ?? []).filter((m) => m !== meal);
    set({ meals: { ...d.meals, [day]: on ? [...rest, meal] : rest } });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      () => saveTravelAction(toInput(d), d.id),
      (res) => {
        if (res.ok) onClose();
      },
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 card p-5">
      <h2 className="text-[0.9375rem] font-semibold text-ink">{d.id ? "Ändern" : d.kind === "DRIVE" ? "Neue Fahrt" : "Neue Reise"}</h2>
      {d.kind === "DRIVE" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Labeled label="Tag">
              <input type="date" required className={fieldCls} value={d.day} onChange={(e) => set({ day: e.target.value })} />
            </Labeled>
            <Labeled label="Von">
              <input className={fieldCls} maxLength={120} value={d.fromPlace} onChange={(e) => set({ fromPlace: e.target.value })} />
            </Labeled>
            <Labeled label="Nach">
              <input className={fieldCls} maxLength={120} value={d.toPlace} onChange={(e) => set({ toPlace: e.target.value })} />
            </Labeled>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Zweck">
              <input className={fieldCls} maxLength={200} placeholder="z. B. Besprechung vor Ort" value={d.purpose} onChange={(e) => set({ purpose: e.target.value })} />
            </Labeled>
            <CustomerSelect optional value={d.customerId} onChange={(customerId) => set({ customerId })} />
          </div>
          {project}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Labeled label="Kilometer einfach">
              <input className={`${fieldCls} text-lg font-semibold`} inputMode="numeric" autoComplete="off" placeholder="0" value={d.km} onChange={(e) => set({ km: e.target.value })} />
            </Labeled>
            <label className="flex min-h-11 items-center gap-2 self-end text-sm font-medium text-ink">
              <input type="checkbox" className={checkCls} checked={d.roundTrip} onChange={(e) => set({ roundTrip: e.target.checked })} />
              hin und zurück
            </label>
            <Labeled label="Fahrzeug" className="col-span-2 sm:col-span-1">
              <select className={fieldCls} value={d.vehicle} onChange={(e) => set({ vehicle: e.target.value as TravelDraft["vehicle"] })}>
                <option value="CAR">Mein privates Auto</option>
                <option value="OTHER">Motorrad, Roller</option>
                <option value="COMPANY">Firmenwagen</option>
              </select>
            </Labeled>
          </div>
          {d.vehicle === "COMPANY" && (
            <p role="status" className="rounded-md bg-well p-3 text-sm text-ink">
              Für den Firmenwagen gibt es kein Kilometergeld. Tanken, Versicherung und Werkstatt buchst du als normale Belege.
            </p>
          )}
        </>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid grid-cols-[3fr_2fr] gap-3">
              <Labeled label="Beginn">
                <input type="date" required className={fieldCls} value={d.day} onChange={(e) => set({ day: e.target.value, ...(d.endDay === d.day || d.endDay < e.target.value ? { endDay: e.target.value } : {}) })} />
              </Labeled>
              <Labeled label="Uhrzeit">
                <input type="time" required className={fieldCls} value={d.startTime} onChange={(e) => set({ startTime: e.target.value })} />
              </Labeled>
            </div>
            <div className="grid grid-cols-[3fr_2fr] gap-3">
              <Labeled label="Ende">
                <input type="date" required className={fieldCls} value={d.endDay} onChange={(e) => set({ endDay: e.target.value })} />
              </Labeled>
              <Labeled label="Uhrzeit">
                <input type="time" required className={fieldCls} value={d.endTime} onChange={(e) => set({ endTime: e.target.value })} />
              </Labeled>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Labeled label="Ort">
              <input className={fieldCls} maxLength={120} value={d.toPlace} onChange={(e) => set({ toPlace: e.target.value })} />
            </Labeled>
            <Labeled label="Zweck">
              <input className={fieldCls} maxLength={200} placeholder="z. B. Messe" value={d.purpose} onChange={(e) => set({ purpose: e.target.value })} />
            </Labeled>
            <CustomerSelect optional value={d.customerId} onChange={(customerId) => set({ customerId })} />
          </div>
          {project}
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink">
            <input type="checkbox" className={checkCls} checked={d.abroad} onChange={(e) => set({ abroad: e.target.checked })} />
            Im Ausland
          </label>
          {d.abroad && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Labeled label="Land" className="col-span-2 sm:col-span-1">
                  <input className={fieldCls} maxLength={80} value={d.country} onChange={(e) => set({ country: e.target.value })} />
                </Labeled>
                <Labeled label="Voller Tag in €">
                  <input className={fieldCls} inputMode="decimal" placeholder="0,00" value={d.fullDay} onChange={(e) => set({ fullDay: e.target.value })} />
                </Labeled>
                <Labeled label="An-/Abreise in €">
                  <input className={fieldCls} inputMode="decimal" placeholder="0,00" value={d.partialDay} onChange={(e) => set({ partialDay: e.target.value })} />
                </Labeled>
              </div>
              <p className="text-xs text-ink-muted">{FOREIGN_RATES_HINT}</p>
            </div>
          )}
          {days.length > 0 && (
            <details className="text-sm" open={Object.values(d.meals).some((m) => m.length > 0) || undefined}>
              <summary className="min-h-11 cursor-pointer content-center font-medium text-pen">War Essen im Hotel- oder Tagungspreis enthalten?</summary>
              <p className="pb-2 text-xs text-ink-muted">Nur ankreuzen, wenn du es mitbezahlt hast. Eine Einladung zählt nicht.</p>
              <ul className="space-y-2">
                {days.map((day) => (
                  <li key={day} className="flex flex-wrap items-center gap-x-4">
                    <span className="w-full text-ink-soft sm:w-24">{germanDay(day)}</span>
                    {MEALS.map((m) => (
                      <label key={m} className="flex min-h-10 items-center gap-1.5">
                        <input type="checkbox" className={checkCls} checked={(d.meals[day] ?? []).includes(m)} onChange={(e) => toggleMeal(day, m, e.target.checked)} />
                        {MEAL_LABELS[m]}
                      </label>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {!rates && Number.isInteger(year) && year > 1999 && <p className="text-sm text-stamp">Für {year} sind noch keine Pauschalen hinterlegt.</p>}
      {result && (
        <div className="rounded-md bg-well p-3" aria-live="polite">
          <p className="text-xl font-semibold text-ink tabular-nums">{formatCents(result.cents)}</p>
          <p className="text-sm text-ink-muted">{result.cents === 0 && result.steps.length === 0 ? "Unter 8 Stunden gibt es keine Verpflegungspauschale." : result.steps.join(" + ").replace(/ \+ −/g, " −")}</p>
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending || d.vehicle === "COMPANY"} className="min-h-12 flex-1 text-base sm:flex-none sm:px-8">
          {pending ? "Speichert…" : "Speichern"}
        </Button>
        <Button variant="quiet" className="min-h-12" onClick={onClose}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}

export const centsInput = (cents: number | null): string => (cents === null ? "" : fromCents(cents));
