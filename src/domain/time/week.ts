/**
 * Wochentabelle: je Zeile Projekt oder Kunde und Tätigkeit, je Spalte ein Tag. Eine Zelle mit genau einem offenen Eintrag ist
 * direkt änderbar; mehrere Einträge oder berechnete Zeiten zeigt die Tabelle nur an, geändert wird dort in der Liste.
 */
import { dbInternal } from "@/lib/db";
import { addIsoDays } from "@/lib/iso-day";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { weekCellSchema } from "@/schemas/time";
import { minutesBetween } from "./calc";
import { deleteTimeEntry, listTimes, saveTimeEntry, type TimeRow } from "./entries";

export interface WeekRowKey {
  customerId: string;
  customerName: string;
  projectId: string | null;
  projectName: string | null;
  projectColor: string | null;
  activity: string;
  rateCents: number;
  billable: boolean;
}
export interface WeekCell {
  minutes: number;
  entryId: string | null;
  /** Nur anzeigen: mehrere Einträge an dem Tag oder schon auf einer Rechnung. */
  locked: "many" | "billed" | null;
}
export interface WeekRow extends WeekRowKey {
  key: string;
  cells: WeekCell[];
  minutes: number;
}
export interface Week {
  monday: string;
  days: string[];
  rows: WeekRow[];
  dayMinutes: number[];
  minutes: number;
}

export const weekRowKey = (r: Pick<WeekRowKey, "customerId" | "projectId" | "activity" | "rateCents" | "billable">): string => [r.customerId, r.projectId ?? "", r.activity.toLocaleLowerCase("de"), r.rateCents, r.billable].join("|");
const keyOf = (r: TimeRow): WeekRowKey => ({ customerId: r.customerId, customerName: r.customerName, projectId: r.projectId, projectName: r.projectName, projectColor: r.projectColor, activity: r.activity, rateCents: r.rateCents, billable: r.billable });
const title = (r: WeekRowKey): string => `${r.projectName ?? r.customerName} ${r.activity}`;
const byTitle = (a: WeekRowKey, b: WeekRowKey): number => title(a).localeCompare(title(b), "de", { numeric: true });

export async function loadWeek(orgId: string, person: string, monday: string): Promise<Week> {
  const days = Array.from({ length: 7 }, (_, i) => addIsoDays(monday, i));
  const { rows: times } = await listTimes(orgId, { person, from: days[0], to: days[6] }, { order: "asc" });
  const rows = new Map<string, WeekRow & { found: TimeRow[][] }>();
  for (const t of times) {
    const key = weekRowKey(t);
    const row = rows.get(key) ?? { ...keyOf(t), key, cells: [], minutes: 0, found: days.map(() => []) };
    row.found[days.indexOf(t.day)]!.push(t);
    rows.set(key, row);
  }
  const out = [...rows.values()].sort(byTitle).map(({ found, ...r }): WeekRow => {
    const cells = found.map((list): WeekCell => ({
      minutes: list.reduce((s, t) => s + t.minutes, 0),
      entryId: list.length === 1 ? list[0]!.id : null,
      locked: list.some((t) => t.invoiceId !== null) ? "billed" : list.length > 1 ? "many" : null,
    }));
    return { ...r, cells, minutes: cells.reduce((s, c) => s + c.minutes, 0) };
  });
  const dayMinutes = days.map((_, i) => out.reduce((s, r) => s + r.cells[i]!.minutes, 0));
  return { monday, days, rows: out, dayMinutes, minutes: dayMinutes.reduce((s, m) => s + m, 0) };
}

/** Zeilen der vorigen vier Wochen, die in dieser fehlen: damit niemand jede Woche neu wählt. */
export async function recentRows(orgId: string, person: string, monday: string, present: readonly WeekRow[]): Promise<WeekRowKey[]> {
  const { rows } = await listTimes(orgId, { person, from: addIsoDays(monday, -28), to: addIsoDays(monday, -1) });
  const have = new Set(present.map((r) => r.key));
  const projects = new Set((await dbInternal.project.findMany({ where: { orgId, status: "DONE" }, select: { id: true } })).map((p) => p.id));
  const out = new Map<string, WeekRowKey>();
  for (const r of rows) {
    const key = weekRowKey(r);
    if (!have.has(key) && !out.has(key) && (r.projectId === null || !projects.has(r.projectId))) out.set(key, keyOf(r));
    if (out.size === 12) break;
  }
  return [...out.values()].sort(byTitle);
}

/** Speichert eine Zelle; 0 löscht den Eintrag. Liefert den Eintrag der Zelle, `null` = leer. */
export async function saveWeekCell(orgId: string, raw: unknown, actor: string): Promise<string | null> {
  const { entryId, day, minutes, ...row } = weekCellSchema.parse(raw);
  const person = row.person ?? actor;
  if (entryId === null) {
    if (minutes === 0) return null;
    const same = await dbInternal.timeEntry.findMany({ where: { orgId, createdBy: person, day, customerId: row.customerId, projectId: row.projectId, rateCents: row.rateCents, billable: row.billable }, select: { activity: true } });
    // Ein anderer Reiter war schneller: nicht doppelt eintragen.
    if (same.some((s) => s.activity.toLocaleLowerCase("de") === row.activity.toLocaleLowerCase("de"))) throw new ValidationError("Für diesen Tag steht hier schon eine Zeit. Bitte die Seite neu laden.");
    return saveTimeEntry(orgId, { ...row, day, minutes }, actor);
  }
  const old = await dbInternal.timeEntry.findFirst({ where: { id: entryId, orgId, day }, select: { startTime: true, endTime: true } });
  if (!old) throw new NotFoundError("Der Eintrag wurde inzwischen geändert. Bitte die Seite neu laden.");
  if (minutes === 0) {
    await deleteTimeEntry(orgId, entryId, actor);
    return null;
  }
  const fits = old.startTime !== null && old.endTime !== null && minutes <= minutesBetween(old.startTime, old.endTime);
  return saveTimeEntry(orgId, { ...row, day, minutes, startTime: fits ? old.startTime : null, endTime: fits ? old.endTime : null }, actor, entryId);
}
