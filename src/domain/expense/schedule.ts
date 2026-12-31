/**
 * Termine einer regelmaessigen Ausgabe und die Zuordnung eintreffender Belege und Zahlungen (rein, ohne Datenbank).
 * Ein Beleg oder eine Zahlung gehoert zum naechstgelegenen Termin, wenn der Betrag innerhalb der Toleranz liegt; je Termin
 * gewinnt der kleinste Betragsunterschied, dann der kleinste Abstand in Tagen.
 */
import { addIsoMonths, isoDaysBetween } from "@/lib/iso-day";
import type { ExpenseInterval } from "@/schemas/expense";

export const INTERVAL_MONTHS: Readonly<Record<ExpenseInterval, number>> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };
/** So viele Tage vor oder nach dem Termin darf Beleg oder Zahlung liegen. */
export const MATCH_WINDOW_DAYS: Readonly<Record<ExpenseInterval, number>> = { MONTHLY: 15, QUARTERLY: 30, YEARLY: 45 };
/** So viele Tage nach dem Termin gilt etwas als fehlend. */
export const MISSING_AFTER_DAYS = 10;
const MAX_TERMS = 240;

export interface ScheduleTerms {
  interval: ExpenseInterval;
  anchorDay: number;
  /** Erster erwarteter Termin. */
  firstDue: string;
}

/** Alle Termine ab dem ersten bis einschliesslich `to`. */
export function dueDays(t: ScheduleTerms, to: string): string[] {
  const out: string[] = [];
  for (let k = 0; k < MAX_TERMS; k++) {
    const due = k === 0 ? t.firstDue : addIsoMonths(t.firstDue, k * INTERVAL_MONTHS[t.interval], t.anchorDay);
    if (due > to) break;
    out.push(due);
  }
  return out;
}

/** Erster Termin am oder nach `from`. */
export function nextDueDay(t: ScheduleTerms, from: string): string {
  let due = t.firstDue;
  for (let k = 1; due < from && k <= MAX_TERMS; k++) due = addIsoMonths(t.firstDue, k * INTERVAL_MONTHS[t.interval], t.anchorDay);
  return due;
}

/** Naechstgelegener Termin zu `day` im Zeitfenster; null = gehoert zu keinem. */
export function nearestDue(t: ScheduleTerms, dues: readonly string[], day: string): string | null {
  let best: string | null = null;
  for (const due of dues) if (best === null || Math.abs(isoDaysBetween(due, day)) < Math.abs(isoDaysBetween(best, day))) best = due;
  return best !== null && Math.abs(isoDaysBetween(best, day)) <= MATCH_WINDOW_DAYS[t.interval] ? best : null;
}

/** Betrag innerhalb der Toleranz (Basispunkte, ganzzahlig gerechnet)? */
export const withinTolerance = (expectedCents: number, cents: number, toleranceBp: number): boolean =>
  BigInt(Math.abs(cents - expectedCents)) * BigInt(10_000) <= BigInt(expectedCents) * BigInt(toleranceBp);

export interface MatchExpense extends ScheduleTerms {
  id: string;
  amountCents: number;
  toleranceBp: number;
  /** Termine, zu denen noch etwas gesucht wird. */
  open: ReadonlySet<string>;
  /** Alle Termine: ein Beleg darf nicht zum Nachbartermin rutschen, nur weil seiner schon versorgt ist. */
  dues: readonly string[];
}

export interface MatchCandidate {
  id: string;
  day: string;
  cents: number;
  /** Ausgaben desselben Lieferanten. */
  expenseIds: ReadonlySet<string>;
}

/** Ordnet jeden Kandidaten hoechstens einem Termin zu; Schluessel `<Ausgabe>|<Termin>` -> Kandidat. */
export function matchCandidates(expenses: readonly MatchExpense[], candidates: readonly MatchCandidate[]): Map<string, string> {
  const pairs: { key: string; id: string; diff: number; days: number }[] = [];
  for (const e of expenses) {
    for (const c of candidates) {
      if (!c.expenseIds.has(e.id) || !withinTolerance(e.amountCents, c.cents, e.toleranceBp)) continue;
      const due = nearestDue(e, e.dues, c.day);
      if (due === null || !e.open.has(due)) continue;
      pairs.push({ key: `${e.id}|${due}`, id: c.id, diff: Math.abs(c.cents - e.amountCents), days: Math.abs(isoDaysBetween(due, c.day)) });
    }
  }
  pairs.sort((a, b) => a.diff - b.diff || a.days - b.days || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.key < b.key ? -1 : 1));
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const p of pairs) {
    if (out.has(p.key) || used.has(p.id)) continue;
    out.set(p.key, p.id);
    used.add(p.id);
  }
  return out;
}
