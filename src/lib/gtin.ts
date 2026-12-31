/**
 * EAN/GTIN: 8, 12, 13 oder 14 Ziffern mit Modulo-10-Pruefziffer (GS1). Rein, fuer Formular, Schema und Etikett.
 */

/** Pruefziffer zu den uebrigen Ziffern: von rechts abwechselnd mal 3 und mal 1. */
export function gtinCheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) sum += Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/** Entfernt Leerzeichen und Bindestriche, sonst unveraendert. */
export function normalizeGtin(input: string): string {
  return input.replace(/[\s-]/g, "");
}

/** Grund, warum die Nummer nicht stimmt, oder `null`. */
export function gtinProblem(value: string): string | null {
  if (!/^\d+$/.test(value) || ![8, 12, 13, 14].includes(value.length)) return "EAN/GTIN: 8, 12, 13 oder 14 Ziffern.";
  if (gtinCheckDigit(value.slice(0, -1)) !== Number(value.at(-1))) return "EAN/GTIN: Die letzte Ziffer (Prüfziffer) passt nicht. Bitte die Nummer noch einmal prüfen.";
  return null;
}
