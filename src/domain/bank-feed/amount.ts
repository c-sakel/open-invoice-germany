import { FeedError } from "./provider";

const MAX_CENTS = 2_147_483_647;

/** Dezimalzahl als Text („-12.34“) in ganze Cent; alles andere ist eine unbrauchbare Antwort. */
export function decimalToCents(value: string): number {
  const m = /^([+-]?)(\d{1,10})(?:\.(\d{1,8}))?$/.exec(value.trim());
  if (!m) throw new FeedError("SERVICE_ANSWER");
  const frac = m[3] ?? "";
  if (/[1-9]/.test(frac.slice(2))) throw new FeedError("SERVICE_ANSWER");
  const cents = Number(m[2]) * 100 + Number((frac + "00").slice(0, 2));
  if (cents > MAX_CENTS) throw new FeedError("SERVICE_ANSWER");
  return m[1] === "-" ? -cents : cents;
}

/** Tag `JJJJ-MM-TT` als UTC-Mitternacht (so stehen Buchungstage in der Datenbank). */
export function dayToDate(day: string): Date {
  const d = new Date(`${day}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) throw new FeedError("SERVICE_ANSWER");
  return d;
}
