/** Rechenweg eines Eintrags als Text: dieselben Zeilen in der Liste, im Formular und auf dem Eigenbeleg (rein). */
import { formatCents } from "@/lib/money";
import { drivenKm, germanDay, MEAL_LABELS, tripDays, type MealMap, type TripInput, type Vehicle } from "./calc";

const eur = (cents: number): string => formatCents(cents, "EUR", "de-DE");

export interface TravelRow {
  id: string;
  kind: string;
  day: string;
  startTime: string | null;
  endDay: string;
  endTime: string | null;
  fromPlace: string | null;
  toPlace: string;
  purpose: string;
  customerName: string | null;
  km: number | null;
  roundTrip: boolean;
  vehicle: string | null;
  country: string | null;
  fullDayCents: number | null;
  partialDayCents: number | null;
  mealsJson: string | null;
  continuesBefore: boolean;
  continuesAfter: boolean;
  amountCents: number;
}

/** Mahlzeiten aus der Spalte; die Spalte schreibt nur `saveTravelEntry`, kaputtes JSON ist ein Fehler und wird nicht verschluckt. */
export function mealsOf(row: Pick<TravelRow, "mealsJson">): MealMap {
  return row.mealsJson === null ? {} : (JSON.parse(row.mealsJson) as MealMap);
}

export function tripInputOf(row: TravelRow): TripInput {
  return {
    day: row.day,
    startTime: row.startTime ?? "00:00",
    endDay: row.endDay,
    endTime: row.endTime ?? "23:59",
    fullDayCents: row.fullDayCents ?? 0,
    partialDayCents: row.partialDayCents ?? 0,
    meals: mealsOf(row),
    continuesBefore: row.continuesBefore,
    continuesAfter: row.continuesAfter,
  };
}

export function driveSteps(km: number, roundTrip: boolean, vehicle: Vehicle, amountCents: number): string {
  const total = drivenKm(km, roundTrip);
  return `${roundTrip ? `2 × ${km} km = ` : ""}${total} km × ${eur(amountCents / total)}${vehicle === "OTHER" ? " (kein Auto)" : ""}`;
}

export function tripSteps(t: TripInput): string[] {
  const days = tripDays(t);
  const part = (kind: "FULL" | "PARTIAL", label: string, cents: number): string[] => {
    const n = days.filter((d) => d.kind === kind).length;
    return n === 0 ? [] : [`${n} × ${eur(cents)} (${label})`];
  };
  const single = t.day === t.endDay;
  const mealCents = days.reduce((s, d) => s + d.mealCents, 0);
  return [
    ...part("FULL", "voller Tag", t.fullDayCents),
    ...part("PARTIAL", single && !t.continuesBefore && !t.continuesAfter ? "über 8 Stunden" : "An- und Abreise", t.partialDayCents),
    ...(mealCents > 0 ? [`− ${eur(mealCents)} Essen im Hotel- oder Tagungspreis`] : []),
  ];
}

export function mealText(meals: MealMap): string {
  return Object.keys(meals)
    .filter((d) => (meals[d] ?? []).length > 0)
    .sort()
    .map((d) => `${germanDay(d)} ${(meals[d] ?? []).map((m) => MEAL_LABELS[m]).join(", ")}`)
    .join("; ");
}

export function travelTitle(row: Pick<TravelRow, "kind" | "fromPlace" | "toPlace" | "country" | "roundTrip">): string {
  if (row.kind === "DRIVE") return `${row.fromPlace ?? ""} – ${row.toPlace}${row.roundTrip ? " und zurück" : ""}`;
  return `Reise ${row.toPlace}${row.country ? `, ${row.country}` : ""}`;
}

export function travelSteps(row: TravelRow): string[] {
  if (row.kind === "DRIVE") return [driveSteps(row.km ?? 0, row.roundTrip, row.vehicle === "OTHER" ? "OTHER" : "CAR", row.amountCents)];
  return tripSteps(tripInputOf(row));
}
/** „12.11.2026“ bzw. „12.11.2026 08:00 bis 14.11.2026 18:30“. */
export function travelPeriod(row: TravelRow): string {
  if (row.kind === "DRIVE") return germanDay(row.day);
  if (row.day === row.endDay) return `${germanDay(row.day)}, ${row.startTime} bis ${row.endTime} Uhr`;
  const from = row.continuesBefore ? "seit Vorjahr" : `${row.startTime} Uhr`;
  const to = row.continuesAfter ? "weiter im neuen Jahr" : `${row.endTime} Uhr`;
  return `${germanDay(row.day)} (${from}) bis ${germanDay(row.endDay)} (${to})`;
}
