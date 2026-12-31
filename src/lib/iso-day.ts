/** Rechnen mit Kalendertagen `JJJJ-MM-TT` ohne Uhrzeit und Zeitzone (gespeichert als UTC-Mitternacht). */
const DAY_MS = 86_400_000;

export const isoDayNumber = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / DAY_MS;
export const isoDayOf = (d: Date): string => d.toISOString().slice(0, 10);
export const isoDayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
export const addIsoDays = (day: string, days: number): string => isoDayOf(new Date((isoDayNumber(day) + days) * DAY_MS));
/** Tage von `a` bis `b` (negativ, wenn `b` davor liegt). */
export const isoDaysBetween = (a: string, b: string): number => isoDayNumber(b) - isoDayNumber(a);

export function isIsoDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = isoDayDate(v);
  return !Number.isNaN(d.getTime()) && isoDayOf(d) === v;
}

/** `day` um ganze Monate verschoben, auf den Ankertag gelegt (31 = Monatsletzter, kuerzere Monate am letzten Tag). */
export function addIsoMonths(day: string, months: number, anchorDay = Number(day.slice(8, 10))): string {
  const index = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months;
  const [year, month] = [Math.floor(index / 12), index % 12];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return isoDayOf(new Date(Date.UTC(year, month, Math.min(anchorDay, last))));
}

/** Ankertag eines Datums; am Monatsletzten gilt "immer der Letzte". */
export const anchorDayOf = (day: string): number => (addIsoDays(day, 1).endsWith("-01") ? 31 : Number(day.slice(8, 10)));

/** "2027-01-04" -> "04.01.2027". */
export const formatIsoDayDe = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
