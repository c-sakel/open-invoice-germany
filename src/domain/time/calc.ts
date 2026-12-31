/**
 * Zeiten in Geld (rein). Rundung in zwei festen Schritten, genau wie auf der Rechnung: Minuten -> tausendstel Stunden
 * (kaufmaennisch), dann Menge mal Stundensatz -> ganze Cent (kaufmaennisch). So steht in der Liste derselbe Betrag wie auf
 * der Position. 20 Minuten = 0,333 Std. x 90,00 EUR = 29,97 EUR.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import { computeLineNet } from "@/lib/pricing/line";

export const MAX_ENTRY_MINUTES = 24 * 60;

export function hoursMilli(minutes: number): number {
  return mulDivRoundHalfUp(minutes, 1000, 60);
}
export function timeCents(minutes: number, rateCents: number): number {
  return computeLineNet({ quantityMilli: hoursMilli(minutes), unitNetPriceCents: rateCents }).lineNetCents;
}
/** Angefangene Minuten zaehlen voll, mindestens eine. */
export function elapsedMinutes(startedAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((now.getTime() - startedAt.getTime()) / 60_000));
}
/** 95 -> „1:35 Std.“ */
export function durationLabel(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")} Std.`;
}
