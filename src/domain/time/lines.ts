/**
 * Offene Zeiten zu Rechnungspositionen zusammenfassen (rein; Vorschau und Rechnung rechnen hier gemeinsam). Zusammengefasst
 * wird nur, was denselben Stundensatz hat. Minuten werden erst addiert und dann einmal gerundet; dadurch kann die Summe um
 * wenige Cent von der Summe der einzelnen Zeiten abweichen.
 */
import { germanDay } from "@/domain/travel/calc";
import type { TimeGrouping } from "@/schemas/time";
import { hoursMilli, timeCents } from "./calc";

export interface BillableTime {
  day: string;
  minutes: number;
  activity: string;
  rateCents: number;
}
export interface TimeLine {
  description: string;
  minutes: number;
  quantityMilli: number;
  rateCents: number;
  cents: number;
}

export const GROUPING_LABEL: Record<TimeGrouping, string> = { ACTIVITY: "Je Tätigkeit", DAY: "Je Tag", TOTAL: "Eine Summe", ENTRY: "Jede Zeit einzeln" };

const DESCRIPTION_MAX = 400;
const shorten = (text: string): string => (text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`);
const unique = (rows: readonly BillableTime[]): string[] => {
  const seen = new Map(rows.map((r) => [r.activity.toLocaleLowerCase("de"), r.activity]).reverse() as [string, string][]);
  return rows.flatMap((r) => {
    const key = r.activity.toLocaleLowerCase("de");
    const text = seen.get(key);
    seen.delete(key);
    return text === undefined ? [] : [text];
  });
};

function describe(rows: readonly BillableTime[], grouping: TimeGrouping): string {
  const first = rows[0]!;
  switch (grouping) {
    case "ENTRY":
      return `${germanDay(first.day)}: ${first.activity}`;
    case "ACTIVITY":
      return first.activity;
    case "DAY":
      return shorten(`${germanDay(first.day)}: ${unique(rows).join(", ")}`);
    case "TOTAL": {
      const last = rows.at(-1)!;
      return first.day === last.day ? `Arbeitszeit am ${germanDay(first.day)}` : `Arbeitszeit vom ${germanDay(first.day)} bis ${germanDay(last.day)}`;
    }
  }
}

/** `times` nach Tag sortiert; die Positionen stehen in der Reihenfolge ihres ersten Tages. */
export function billLines(times: readonly BillableTime[], grouping: TimeGrouping): TimeLine[] {
  const groups = new Map<string, BillableTime[]>();
  times.forEach((t, i) => {
    const key = grouping === "ENTRY" ? String(i) : `${t.rateCents}|${grouping === "DAY" ? t.day : grouping === "ACTIVITY" ? t.activity.toLocaleLowerCase("de") : ""}`;
    const rows = groups.get(key);
    if (rows) rows.push(t);
    else groups.set(key, [t]);
  });
  return [...groups.values()].map((rows) => {
    const minutes = rows.reduce((s, r) => s + r.minutes, 0);
    const { rateCents } = rows[0]!;
    return { description: describe(rows, grouping), minutes, quantityMilli: hoursMilli(minutes), rateCents, cents: timeCents(minutes, rateCents) };
  });
}
