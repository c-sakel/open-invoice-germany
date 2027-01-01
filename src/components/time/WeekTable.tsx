"use client";

/**
 * Woche zum Eintippen: Zeilen sind Projekt und Tätigkeit, Spalten die Tage. Gespeichert wird beim Verlassen der Zelle. Am Handy
 * ist immer ein Tag gewählt, darunter steht je Zeile ein Feld.
 */
import Link from "next/link";
import { useRef, useState, type KeyboardEvent } from "react";
import { saveWeekCellAction } from "@/app/actions/time";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ProjectDot } from "@/components/project/ProjectDot";
import { Button } from "@/components/ui/Button";
import { loadCustomerById } from "@/components/ui/customer-lookup";
import { fieldCls, Labeled } from "@/components/travel/fields";
import { clockDuration, durationLabel, parseDuration } from "@/domain/time/calc";
import type { Week, WeekCell, WeekRowKey } from "@/domain/time/week";
import { toCents } from "@/lib/editor/parse";
import { germanDay } from "@/domain/travel/calc";
import { formatCents } from "@/lib/money";
import { TargetFields } from "./TargetFields";
import { useTimes } from "./TimesProvider";

interface Row extends WeekRowKey {
  key: string;
  cells: WeekCell[];
}
const DAY = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const EMPTY: WeekCell = { minutes: 0, entryId: null, locked: null };
const keyOf = (r: WeekRowKey): string => [r.customerId, r.projectId ?? "", r.activity.toLocaleLowerCase("de"), r.rateCents, r.billable].join("|");

function Cell({ row, cell, day, person, listHref }: { row: Row; cell: WeekCell; day: string; person: string; listHref: string }) {
  const { run, pending } = useTimes();
  const mayEdit = useMayEdit();
  const shown = cell.minutes === 0 ? "" : clockDuration(cell.minutes);
  const [text, setText] = useState(shown);
  const [seen, setSeen] = useState(shown);
  const saving = useRef(false);
  // Gespeicherter Stand hat sich geändert (neu geladen, andere Zelle): übernehmen.
  if (seen !== shown) {
    setSeen(shown);
    setText(shown);
  }
  const minutes = parseDuration(text);
  const label = `${row.projectName ?? row.customerName}, ${row.activity}, ${germanDay(day)}`;
  if (cell.locked || !mayEdit) {
    return cell.minutes === 0 ? (
      <span className="block min-h-10 content-center text-center text-ink-muted">–</span>
    ) : (
      <Link href={listHref} title={cell.locked === "many" ? "Mehrere Einträge: in der Liste ändern" : cell.locked === "billed" ? "Steht schon auf einer Rechnung" : undefined} className="block min-h-10 content-center rounded-md bg-well text-center font-medium text-ink-soft tabular-nums hover:text-ink">
        {shown}
        <span className="sr-only">{cell.locked === "many" ? ", mehrere Einträge" : cell.locked === "billed" ? ", auf einer Rechnung" : ""}</span>
      </Link>
    );
  }
  function save() {
    if (saving.current || minutes === cell.minutes) {
      if (minutes === cell.minutes) setText(shown);
      return;
    }
    if (minutes === null) return;
    saving.current = true;
    run(
      () => saveWeekCellAction({ entryId: cell.entryId, customerId: row.customerId, projectId: row.projectId, activity: row.activity, rateCents: row.rateCents, billable: row.billable, day, minutes, person }),
      (res) => {
        saving.current = false;
        if (!res.ok) setText(shown);
      },
    );
  }
  return (
    <input
      aria-label={label}
      aria-invalid={minutes === null}
      title={minutes === null ? "Bitte so eingeben: 1:30 oder 1,5" : undefined}
      className={`${fieldCls} px-1! text-center font-medium tabular-nums max-sm:text-base ${minutes === null ? "text-stamp" : ""}`}
      inputMode="text"
      autoComplete="off"
      placeholder="0:00"
      value={text}
      readOnly={pending && saving.current}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(shown);
      }}
    />
  );
}

function NewRow({ onAdd, onCancel }: { onAdd: (row: WeekRowKey) => void; onCancel: () => void }) {
  const { projects, rateFor, activities } = useTimes();
  const [target, setTarget] = useState<{ projectId: string; customerId: string | null }>({ projectId: "", customerId: null });
  const [activity, setActivity] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const project = projects.find((p) => p.id === target.projectId);
  const shownRate = rate ?? rateFor(target.projectId, target.customerId);

  async function add() {
    const customerId = project?.customerId ?? target.customerId;
    const cents = shownRate.trim() === "" ? 0 : toCents(shownRate);
    if (customerId === null) return setError("Bitte ein Projekt oder einen Kunden wählen.");
    if (activity.trim() === "") return setError("Bitte eingeben, was du machst.");
    if (cents === null) return setError("Bitte den Stundensatz so eingeben: 90 oder 90,50.");
    const customerName = project?.customerName ?? (await loadCustomerById(customerId).catch(() => null))?.label ?? "";
    onAdd({ customerId, customerName, projectId: project?.id ?? null, projectName: project?.label ?? null, projectColor: project?.color ?? null, activity: activity.trim(), rateCents: cents, billable: cents > 0 });
  }
  return (
    <div className="space-y-3 rounded-[var(--radius-card)] bg-well p-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TargetFields {...target} onChange={setTarget} />
        <Labeled label="Tätigkeit">
          <input
            className={fieldCls} maxLength={500} list="wochen-taetigkeiten" autoComplete="off" value={activity}
            onChange={(e) => setActivity(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void add();
              }
            }}
          />
        </Labeled>
        <datalist id="wochen-taetigkeiten">
          {activities.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <Labeled label="Stundensatz in €, leer = nicht berechnen">
          <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="0,00" value={shownRate} onChange={(e) => setRate(e.target.value)} />
        </Labeled>
      </div>
      {error && (
        <p role="alert" className="text-sm text-stamp">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void add()}>
          Zeile hinzufügen
        </Button>
        <Button variant="quiet" onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

export function WeekTable({ week, recent, person, listBase }: { week: Week; /** Zeilen der letzten Wochen zum Übernehmen. */ recent: WeekRowKey[]; person: string; /** Adresse der Liste mit der Person, ohne Zeitraum. */ listBase: string }) {
  const { today } = useTimes();
  const mayEdit = useMayEdit();
  const [extra, setExtra] = useState<Row[]>([]);
  const [adding, setAdding] = useState(false);
  const inWeek = week.days.indexOf(today);
  const [dayIndex, setDayIndex] = useState(inWeek === -1 ? 0 : inWeek);

  const saved = new Set(week.rows.map((r) => keyOf(r)));
  const rows: Row[] = [...week.rows, ...extra.filter((r) => !saved.has(r.key))];
  const add = (list: readonly WeekRowKey[]) => {
    setExtra((old) => [...old, ...list.map((r) => ({ ...r, key: keyOf(r), cells: week.days.map(() => EMPTY) })).filter((r) => !old.some((o) => o.key === r.key))]);
    setAdding(false);
  };
  const offer = recent.filter((r) => !rows.some((x) => x.key === keyOf(r)));
  const href = (day: string): string => `${listBase}&von=${day}&bis=${day}`;
  const head = (r: Row) => (
    <div className="min-w-0">
      <p className="flex items-center gap-2 font-medium break-words text-ink">
        {r.projectColor && <ProjectDot color={r.projectColor} />}
        {r.activity}
      </p>
      <p className="text-[0.8125rem] break-words text-ink-muted">
        {r.projectName ?? r.customerName}
        {r.billable ? ` · ${formatCents(r.rateCents)}` : " · wird nicht berechnet"}
      </p>
    </div>
  );

  return (
    <div className="space-y-4">
      {rows.length > 0 && (
        <>
          <table className="hidden w-full table-fixed text-sm sm:table">
            <caption className="sr-only">Zeiten der Woche</caption>
            <thead>
              <tr className="text-[0.8125rem] text-ink-muted">
                <th scope="col" className="w-[30%] py-2 text-left font-medium">
                  Projekt und Tätigkeit
                </th>
                {week.days.map((d, i) => (
                  <th key={d} scope="col" className={`px-1 py-2 text-center font-medium ${d === today ? "text-pen" : ""}`}>
                    {DAY[i]} <span className="tabular-nums">{d.slice(8)}.</span>
                  </th>
                ))}
                <th scope="col" className="w-[9%] py-2 text-right font-medium">
                  Summe
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row" className="py-2 pr-3 text-left font-normal">
                    {head(r)}
                  </th>
                  {r.cells.map((c, i) => (
                    <td key={week.days[i]} className={`px-1 py-2 ${i > 4 ? "opacity-90" : ""}`}>
                      <Cell row={r} cell={c} day={week.days[i]!} person={person} listHref={href(week.days[i]!)} />
                    </td>
                  ))}
                  <td className="py-2 text-right font-semibold text-ink tabular-nums">{clockDuration(r.cells.reduce((s, c) => s + c.minutes, 0))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-rule-strong font-semibold text-ink tabular-nums">
                <th scope="row" className="py-2.5 text-left">
                  Summe
                </th>
                {week.dayMinutes.map((m, i) => (
                  <td key={week.days[i]} className="px-1 py-2.5 text-center">
                    {m === 0 ? <span className="font-normal text-ink-muted">–</span> : clockDuration(m)}
                  </td>
                ))}
                <td className="py-2.5 text-right">{clockDuration(week.minutes)}</td>
              </tr>
            </tfoot>
          </table>

          <div className="space-y-3 sm:hidden">
            <div role="group" aria-label="Tag" className="grid grid-cols-7 gap-1">
              {week.days.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={i === dayIndex}
                  aria-label={`${DAY[i]}, ${germanDay(d)}, ${durationLabel(week.dayMinutes[i]!)}`}
                  onClick={() => setDayIndex(i)}
                  className={`flex min-h-14 flex-col items-center justify-center rounded-md text-xs transition-colors ${i === dayIndex ? "bg-pen-fill text-on-accent" : d === today ? "bg-pen-wash text-pen" : "bg-well text-ink-soft"}`}
                >
                  <span className="font-medium">{DAY[i]}</span>
                  <span className="text-sm font-semibold tabular-nums">{d.slice(8)}</span>
                  <span className="text-[0.6875rem] tabular-nums">{week.dayMinutes[i] === 0 ? "–" : clockDuration(week.dayMinutes[i]!)}</span>
                </button>
              ))}
            </div>
            <ul className="divide-y divide-rule text-sm">
              {rows.map((r) => (
                <li key={r.key} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">{head(r)}</div>
                  <div className="w-24 shrink-0">
                    <Cell key={dayIndex} row={r} cell={r.cells[dayIndex]!} day={week.days[dayIndex]!} person={person} listHref={href(week.days[dayIndex]!)} />
                  </div>
                </li>
              ))}
            </ul>
            <p className="flex justify-between border-t border-rule-strong pt-2.5 text-sm font-semibold text-ink tabular-nums">
              <span>Ganze Woche</span>
              <span>{durationLabel(week.minutes)}</span>
            </p>
          </div>
        </>
      )}
      {rows.length === 0 && !adding && <p className="py-4 text-center text-sm text-ink-soft">In dieser Woche ist noch nichts eingetragen.</p>}
      {mayEdit &&
        (adding ? (
          <NewRow onAdd={(r) => add([r])} onCancel={() => setAdding(false)} />
        ) : (
          <div className={`flex flex-wrap gap-2 ${rows.length === 0 ? "justify-center" : ""}`}>
            <Button variant={rows.length === 0 && offer.length === 0 ? "primary" : "secondary"} onClick={() => setAdding(true)}>
              Zeile hinzufügen
            </Button>
            {offer.length > 0 && (
              <Button variant="quiet" onClick={() => add(offer)}>
                Zeilen der letzten Wochen übernehmen
              </Button>
            )}
          </div>
        ))}
      {mayEdit && rows.length > 0 && <p className="text-xs text-ink-muted">Einfach in die Felder tippen, zum Beispiel 1:30 oder 1,5. Gespeichert wird sofort. Leer löscht den Eintrag.</p>}
    </div>
  );
}
