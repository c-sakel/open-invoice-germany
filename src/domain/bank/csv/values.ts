/** Betraege und Tage aus CSV-Spalten (rein). Schreibweise gilt je Datei: erst Belege sammeln, dann lesen, nie raten. */
import { normalizeRuleText } from "../rule-match";

const MAX_CENTS = 2_147_483_647;

export type DecimalMark = "," | ".";

interface RawNumber {
  digits: string;
  negative: boolean;
  /** S/H-Zusatz am Betrag. */
  side: "S" | "H" | null;
}

/** Zahl ohne Waehrung, Leerraum und Vorzeichen; null = keine Zahl. */
function strip(cell: string): RawNumber | null {
  let s = cell.replace(/[\s\u00a0\u202f\u2009']+/g, "").replace(/[\u2212\u2013]/g, "-");
  let side: RawNumber["side"] = null;
  const mark = /([SH])$/i.exec(s);
  if (mark && /\d/.test(s)) {
    side = mark[1]!.toUpperCase() as "S" | "H";
    s = s.slice(0, -1);
  }
  s = s.replace(/^(?:€|EUR)|(?:€|EUR)$/gi, "");
  const m = /^([+-]?)(\d[\d.,]*)([+-]?)$/.exec(s.replace(/^([+-])(?:€|EUR)/i, "$1"));
  if (!m || (m[1] !== "" && m[3] !== "")) return null;
  return { digits: m[2]!, negative: m[1] === "-" || m[3] === "-", side };
}

/** Dezimalzeichen, das eine Zahl eindeutig belegt; null = nicht eindeutig ("1.234") oder ohne Zeichen ("12"). */
function markOf(digits: string): DecimalMark | null {
  const comma = digits.lastIndexOf(",");
  const dot = digits.lastIndexOf(".");
  if (comma !== -1 && dot !== -1) return comma > dot ? "," : ".";
  const at = Math.max(comma, dot);
  if (at === -1) return null;
  const sep = digits[at] as DecimalMark;
  // Mehrfach: nur als Tausendertrennung moeglich, das andere Zeichen trennt dann die Cent.
  if (digits.indexOf(sep) !== at) return sep === "," ? "." : ",";
  return digits.length - at - 1 === 3 ? null : sep;
}

/** Dezimalzeichen aller Betraege: `null` ohne Beleg, `"mixed"` bei Widerspruch. */
export function decimalMarkOf(cells: Iterable<string>): DecimalMark | "mixed" | null {
  let found: DecimalMark | null = null;
  for (const cell of cells) {
    const n = strip(cell);
    const mark = n && markOf(n.digits);
    if (!mark) continue;
    if (found && found !== mark) return "mixed";
    found = mark;
  }
  return found;
}

/** Betrag in Cent mit Vorzeichen (S am Ende zaehlt als minus); null = nicht lesbar. */
export function parseCents(cell: string, mark: DecimalMark | null): { cents: number; side: "S" | "H" | null } | null {
  const n = strip(cell);
  if (!n) return null;
  let whole = n.digits;
  let frac = "";
  if (/[.,]/.test(whole)) {
    // Ohne Beleg ist "1.234" mehrdeutig (tausend oder eins Komma zwei).
    if (!mark) return null;
    const at = whole.lastIndexOf(mark);
    if (at !== -1) {
      frac = whole.slice(at + 1);
      whole = whole.slice(0, at);
    }
    const group = mark === "," ? "\\." : ",";
    if (!new RegExp(`^(?:\\d+|\\d{1,3}(?:${group}\\d{3})+)$`).test(whole)) return null;
    whole = whole.replace(/[.,]/g, "");
  }
  if (!/^\d*$/.test(frac) || /[1-9]/.test(frac.slice(2)) || whole.length > 10) return null;
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  if (cents > MAX_CENTS) return null;
  return { cents: n.negative || n.side === "S" ? -cents : cents, side: n.side };
}

export type DayOrder = "DMY" | "MDY";

const SLASHED = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/;

/** Reihenfolge bei Schraegstrichen (PayPal je nach Kontosprache); `assumed` = beide Lesarten moeglich, angenommen Tag zuerst. */
export function dayOrderOf(cells: Iterable<string>): { order: DayOrder; assumed: boolean } | null {
  let dmy = false;
  let mdy = false;
  let slashed = false;
  for (const cell of cells) {
    const m = SLASHED.exec(cell.trim());
    if (!m) continue;
    slashed = true;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  if (dmy && mdy) return null;
  return { order: mdy ? "MDY" : "DMY", assumed: slashed && !dmy && !mdy };
}

/** Tag als UTC-Mitternacht; eine Uhrzeit dahinter zaehlt nicht. null = kein gueltiges Datum. */
export function parseDay(cell: string, order: DayOrder): Date | null {
  const s = cell.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  const dotted = /^(\d{1,2})([.-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/.exec(s);
  const slashed = SLASHED.exec(s);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dotted) [d, m, y] = [Number(dotted[1]), Number(dotted[3]), Number(dotted[4])];
  else if (slashed) {
    [d, m, y] = [Number(slashed[1]), Number(slashed[2]), Number(slashed[3])];
    if (order === "MDY") [d, m] = [m, d];
  } else return null;
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 1970 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date : null;
}

const PENDING = /vorgemerkt|vormerk|nicht gebucht|unbestaetigt|pending|processing|ausstehend|in bearbeitung|declined|abgelehnt|cancel|storniert|reverted|failed|fehlgeschlagen|denied|verweigert|expired|abgelaufen|zurueckgezogen/;

/** Status oder Datumsfeld eines Umsatzes, der (noch) nicht gebucht ist. */
export function isPendingText(cell: string): boolean {
  const s = normalizeRuleText(cell);
  return s === "offen" || PENDING.test(s);
}
