/** Worte und Zeichen zum Stand der Kontrollen: dieselben auf der Seite, im Bericht und in der Meldung. */
import type { ControlState } from "./types";

export const STATE_TEXT: Readonly<Record<ControlState, string>> = {
  OK: "In Ordnung",
  HINT: "Bitte ansehen",
  ACTION: "Handeln",
  UNKNOWN: "Selbst prüfen",
};

/** Gesamtstand in einem Satz. */
export function headline(o: { action: number; hint: number }): string {
  if (o.action > 0) return o.action === 1 ? "Ein Punkt braucht dich" : `${o.action} Punkte brauchen dich`;
  return o.hint > 0 ? "Nichts Dringendes" : "Alles in Ordnung";
}

const hints = (n: number): string => `${n} ${n === 1 ? "Hinweis" : "Hinweise"}`;

/** Zweiter Satz: was noch dazu gehoert, auch das, was das Programm nicht pruefen kann. */
export function subline(o: { action: number; hint: number; unknown: number; total: number }): string {
  const parts: string[] = [];
  if (o.hint > 0) parts.push(o.action > 0 ? `Dazu ${hints(o.hint)}, die du dir ansehen solltest.` : `${hints(o.hint)}, ${o.hint === 1 ? "den" : "die"} du dir bei Gelegenheit ansehen solltest.`);
  if (o.action === 0 && o.hint === 0) parts.push(`${o.total - o.unknown} Kontrollen ohne Befund.`);
  if (o.unknown > 0) parts.push(`${o.unknown === 1 ? "Eine Sache" : `${o.unknown} Dinge`} kann das Programm nicht selbst prüfen.`);
  return parts.join(" ");
}

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** "Dezember 2026" fuer den Monatsbericht, sonst "Zwischendurch". */
export function reportTitle(r: { kind: string; periodKey: string }): string {
  const m = /^(\d{4})-(\d{2})$/.exec(r.periodKey);
  return r.kind === "MONTHLY" && m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "Zwischendurch festgehalten";
}
