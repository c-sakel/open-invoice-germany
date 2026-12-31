/**
 * Berechnung der Pauschalen (rein, laeuft auch im Formular): Betraege in ganzen Cent.
 *
 * Reise: am selben Tag mehr als 8 Stunden = kleiner Satz; mehrere Tage = mit Uebernachtung auswaerts, An- und Abreisetag
 * kleiner Satz ohne Mindestdauer, Tage dazwischen voller Satz (§ 9 Abs. 4a Satz 3 EStG).
 *
 * Mahlzeiten: 20 % (Fruehstueck) bzw. je 40 % (Mittag, Abend) des vollen Tagessatzes, hoechstens bis 0 je Tag. Beim
 * Unternehmer kuerzt nicht die Einladung durch Dritte die Pauschale (BMF 23.12.2014, IV C 6 - S 2145/10/10005 :001, Rdnr. 12),
 * sondern das im Hotel- oder Tagungspreis enthaltene Essen (Rdnr. 11: Abzug vom Gesamtpreis in dieser Hoehe). Das Programm
 * zieht es hier ab, damit der Hotelbeleg voll gebucht werden kann.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import type { TravelRates } from "./rates";

export type Vehicle = "CAR" | "OTHER";
export const MEALS = ["B", "L", "D"] as const;
export type Meal = (typeof MEALS)[number];
export const MEAL_LABELS: Record<Meal, string> = { B: "Frühstück", L: "Mittagessen", D: "Abendessen" };
const MEAL_PERCENT: Record<Meal, number> = { B: 20, L: 40, D: 40 };
/** Mahlzeiten je Tag (`JJJJ-MM-TT`), die im Hotel- oder Tagungspreis enthalten waren. */
export type MealMap = Record<string, Meal[]>;

const DAY_MS = 86_400_000;
const EIGHT_HOURS = 8 * 60;

export function dayNumber(iso: string): number {
  return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS;
}
export function dayPlus(iso: string, days: number): string {
  return new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);
}
/** `JJJJ-MM-TT` -> `TT.MM.JJJJ`. */
export function germanDay(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}
const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function drivenKm(km: number, roundTrip: boolean): number {
  return roundTrip ? km * 2 : km;
}
export function driveCents(input: { km: number; roundTrip: boolean; vehicle: Vehicle }, rates: TravelRates): number {
  return drivenKm(input.km, input.roundTrip) * (input.vehicle === "CAR" ? rates.carCents : rates.otherVehicleCents);
}

export interface TripInput {
  day: string;
  startTime: string;
  endDay: string;
  endTime: string;
  fullDayCents: number;
  partialDayCents: number;
  meals: MealMap;
  /** Teil einer Reise ueber den Jahreswechsel: an der Schnittstelle liegt keine An- bzw. Abreise. */
  continuesBefore?: boolean;
  continuesAfter?: boolean;
}
export interface TripDay {
  day: string;
  kind: "FULL" | "PARTIAL" | "NONE";
  baseCents: number;
  mealCents: number;
  cents: number;
}

export function tripDays(t: TripInput): TripDay[] {
  const count = dayNumber(t.endDay) - dayNumber(t.day) + 1;
  const single = count === 1 && !t.continuesBefore && !t.continuesAfter;
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    const day = dayPlus(t.day, i);
    const edge = (i === 0 && !t.continuesBefore) || (i === count - 1 && !t.continuesAfter);
    const kind = single ? (minutesOf(t.endTime) - minutesOf(t.startTime) > EIGHT_HOURS ? "PARTIAL" : "NONE") : edge ? "PARTIAL" : "FULL";
    const baseCents = kind === "FULL" ? t.fullDayCents : kind === "PARTIAL" ? t.partialDayCents : 0;
    const percent = (t.meals[day] ?? []).reduce((s, m) => s + MEAL_PERCENT[m], 0);
    const mealCents = Math.min(baseCents, mulDivRoundHalfUp(t.fullDayCents, percent, 100));
    return { day, kind, baseCents, mealCents, cents: baseCents - mealCents };
  });
}
export function tripCents(t: TripInput): number {
  return tripDays(t).reduce((s, d) => s + d.cents, 0);
}

/**
 * Drei-Monats-Frist (§ 9 Abs. 4a Satz 6 und 7 EStG), nur als Hinweis: war man am selben Ort laenger als drei Monate ohne eine
 * Pause von mindestens vier Wochen, gibt es danach keine Verpflegungspauschale mehr. Liefert die Ids der Reisen, die nach
 * Ablauf enden. Ob es dieselbe Taetigkeitsstaette ist, weiss nur der Nutzer.
 */
export function threeMonthHints(trips: readonly { id: string; place: string; day: string; endDay: string }[]): Set<string> {
  const hits = new Set<string>();
  const byPlace = new Map<string, typeof trips[number][]>();
  for (const t of trips) {
    const key = t.place.trim().toLowerCase();
    byPlace.set(key, [...(byPlace.get(key) ?? []), t]);
  }
  for (const list of byPlace.values()) {
    let limit = "";
    let last = "";
    for (const t of [...list].sort((a, b) => (a.day < b.day ? -1 : 1))) {
      if (last === "" || dayNumber(t.day) - dayNumber(last) - 1 >= 28) limit = threeMonthsLater(t.day);
      if (t.endDay >= limit) hits.add(t.id);
      if (t.endDay > last) last = t.endDay;
    }
  }
  return hits;
}
function threeMonthsLater(iso: string): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + 3;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(Number(iso.slice(8, 10)), lastDay))).toISOString().slice(0, 10);
}
