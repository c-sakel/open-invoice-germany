/** Betragseingabe der Planung (rein, auch im Browser). "12.000" heißt hier zwölftausend: geplant wird in ganzen Euro. */
import { toCents } from "@/lib/editor/parse";

/** Leer = 0, sonst Cent; `null` bei ungültiger oder negativer Eingabe. */
export function planCents(input: string): number | null {
  const text = input.trim().replace(/\s*€$/, "");
  if (text === "") return 0;
  const cents = toCents(/^\d{1,3}(\.\d{3})+$/.test(text) ? `${text},00` : text);
  return cents === null || cents < 0 ? null : cents;
}
