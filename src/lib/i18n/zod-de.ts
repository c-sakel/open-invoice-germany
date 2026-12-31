import { z } from "zod";

/** Felder eines Zod-Befunds, die der Text braucht (roh waehrend der Pruefung oder fertig aus `ZodError.issues`). */
export interface IssueShape {
  code?: string;
  input?: unknown;
  expected?: unknown;
  origin?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  inclusive?: unknown;
  exact?: unknown;
  format?: unknown;
  values?: unknown;
  keys?: unknown;
  divisor?: unknown;
  errors?: unknown;
}

export const MISSING_TEXT = "Angabe fehlt";
const GENERIC_TEXT = "Ungültige Eingabe";

const EXPECTED: Record<string, string> = {
  string: "Text erwartet",
  number: "Zahl erwartet",
  int: "Ganze Zahl erwartet",
  boolean: "Ja oder Nein erwartet (true/false)",
  date: "Gültiges Datum erwartet",
  array: "Liste erwartet",
  object: "Objekt erwartet",
  record: "Objekt erwartet",
};

const FORMAT: Record<string, string> = {
  email: "Ungültige E-Mail-Adresse",
  url: "Ungültige Internetadresse",
  date: "Ungültiges Datum",
  datetime: "Ungültiger Zeitpunkt",
};

const list = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(", ") : "");

/** Grenze mit Einheit: "Mindestens 3 Zeichen", "Höchstens 50 Einträge", "Mindestens 1". */
function limit(word: string, value: unknown, origin: unknown): string {
  const unit = origin === "string" ? " Zeichen" : origin === "array" || origin === "set" ? (String(value) === "1" ? " Eintrag" : " Einträge") : "";
  return `${word} ${String(value)}${unit}`;
}

/** Bei "E-Mail oder leer" zaehlt der Befund des eigentlichen Formats, nicht "keine Variante passt". */
function unionText(errors: unknown): string {
  for (const branch of Array.isArray(errors) ? errors : []) {
    const first: unknown = Array.isArray(branch) ? branch[0] : undefined;
    if (typeof first !== "object" || first === null) continue;
    const i = first as { code?: string; path?: unknown[]; message?: string };
    if (i.path?.length === 0 && i.message && i.code !== "invalid_type" && i.code !== "invalid_value") return i.message;
  }
  return GENERIC_TEXT;
}

/** Deutscher Standardtext eines Zod-Befunds. Eigene Texte in den Schemas haben Vorrang. */
export function zodTextDe(issue: IssueShape): string {
  switch (issue.code) {
    case "invalid_type":
      if ("input" in issue && (issue.input === undefined || issue.input === null)) return MISSING_TEXT;
      return EXPECTED[String(issue.expected)] ?? GENERIC_TEXT;
    case "too_small":
      if (issue.origin === "date") return "Das Datum liegt zu früh";
      if (issue.exact) return limit("Genau", issue.minimum, issue.origin);
      if (issue.origin === "string" && String(issue.minimum) === "1") return MISSING_TEXT;
      return limit(issue.inclusive === false ? "Mehr als" : "Mindestens", issue.minimum, issue.origin);
    case "too_big":
      if (issue.origin === "date") return "Das Datum liegt zu spät";
      if (issue.exact) return limit("Genau", issue.maximum, issue.origin);
      return limit(issue.inclusive === false ? "Weniger als" : "Höchstens", issue.maximum, issue.origin);
    case "invalid_format":
      return FORMAT[String(issue.format)] ?? "Ungültiges Format";
    case "invalid_value":
      return `Ungültige Auswahl, erlaubt: ${list(issue.values)}`;
    case "unrecognized_keys":
      return `Unbekannte Felder: ${list(issue.keys)}`;
    case "not_multiple_of":
      return `Vielfaches von ${String(issue.divisor)} erwartet`;
    case "invalid_union":
      return unionText(issue.errors);
    default:
      return GENERIC_TEXT;
  }
}

// `customError` statt `localeError`: jede weitere Kopie von Zod setzt beim Laden `localeError` wieder auf Englisch.
z.config({ customError: (issue) => zodTextDe(issue) });
