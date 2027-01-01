/** Anzeige und DATEV-Wert einer Kostenstelle (rein). */
import { COST_CENTER_NUMBER_MAX } from "@/schemas/cost-center";

export interface CostCenterName {
  number: string | null;
  name: string;
}

export function costCenterLabel(c: CostCenterName): string {
  return c.number === null ? c.name : `${c.number} ${c.name}`;
}

const UMLAUTS: Readonly<Record<string, string>> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };

/**
 * Feld KOST1: Nummer, ohne Nummer der Name. Höchstens 36 Zeichen; alles außer Buchstaben, Ziffern, Leerzeichen und
 * Unterstrich wird ersetzt, damit DATEV den Stapel nicht abweist.
 */
export function kost1Value(c: CostCenterName | null | undefined): string | null {
  if (!c) return null;
  const v = (c.number ?? c.name)
    .normalize("NFC")
    .replace(/[äöüÄÖÜß]/g, (ch) => UMLAUTS[ch])
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9_ ]+/g, "_")
    .slice(0, COST_CENTER_NUMBER_MAX)
    .trim();
  return v === "" ? null : v;
}
