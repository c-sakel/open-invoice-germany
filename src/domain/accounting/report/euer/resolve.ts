/**
 * Ziel einer EÜR-Wirkung (rein): Zeile + Spalte der Anlage EÜR des Formularjahres, Entnahme/Einlage, neutral oder Klärposten.
 * Fehlt die Formulartabelle des Formularjahres (FORM_YEAR_MISSING), nur der EÜR-Schlüssel.
 *
 * Regeln (Plan 24d D1, D2 f/g, Rulings des Ledgers):
 * - Zuordnung Schlüssel → Zeile ausschließlich über die Formulartabelle (`formSet(formYear).euer.resolve`), nie eine
 *   Standardzeile: nicht eindeutig → LINE_AMBIGUOUS, Erfolgs-/Steuerkonto ohne Schlüssel → EUER_KEY_MISSING.
 * - Privatkonten (Art PRIVATE bzw. Schlüssel NEUTRAL_PRIVAT): Soll = Entnahme (Zeile 107), Haben = Einlage (Zeile 108).
 * - Abzugsfähiger Anteil < 10000 Basispunkte: Diese Spalte gibt es nur in den Zeilen mit eigener Kennzahl dafür
 *   (2026: 63, 64, 68); dort 0 → ganz „nicht abziehbar“, 1–9999 → anteilig (`resolveEuerParts`, abziehbarer Teil
 *   kaufmännisch gerundet = größter Rest bei zwei Teilen, Rest „nicht abziehbar“); in anderen Zeilen Klärposten
 *   NOT_DEDUCTIBLE_LINE_MISSING statt Fehlerabbruch.
 * - Storno-Buchungen werden mit der Seite des Originals aufgelöst (`flipSide`), damit ein Storno dieselbe Zeile mindert
 *   (z. B. Storno einer USt-Zahlung mindert Zeile 59, statt als Erstattung in Zeile 18 zu erscheinen).
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import type { JournalSide, LedgerKind } from "@/schemas/accounting";
import { EUER_KEYS, type EuerKey } from "../../chart/euer-keys";
import { taxCodeByValue } from "../../tax-code/codes";
import type { FormSet } from "../forms";
import type { EuerColumn, EuerFormLine } from "../forms/types";

export const EUER_CLARIFICATION_CODES = [
  "OVERPAID",
  "OPEN_ITEM_UNSETTLED",
  "EUER_KEY_MISSING",
  "LINE_AMBIGUOUS",
  "SETTLED_ENTRY_MISSING",
  "SETTLED_ENTRY_REVERSED",
  "GWG_YEAR_MISMATCH",
  "NOT_DEDUCTIBLE_LINE_MISSING",
  "BASIS_MISMATCH",
] as const;

export type EuerClarificationCode = (typeof EUER_CLARIFICATION_CODES)[number];

/** Feste Texte der Klärposten (keine Namen, Beträge oder Kennungen). */
export const EUER_CLARIFICATION_TEXTS: Readonly<Record<EuerClarificationCode, string>> = {
  OVERPAID: "Zahlung übersteigt den offenen Posten der ausgeglichenen Buchung",
  OPEN_ITEM_UNSETTLED: "Zahlung auf Forderungen oder Verbindlichkeiten ohne ausgeglichene Buchung",
  EUER_KEY_MISSING: "Erfolgs- oder Steuerkonto ohne EÜR-Schlüssel",
  LINE_AMBIGUOUS: "Zeile der Anlage EÜR nicht eindeutig",
  SETTLED_ENTRY_MISSING: "Ausgeglichene Buchung zum Zahlungszeitpunkt nicht vorhanden",
  SETTLED_ENTRY_REVERSED: "Ausgeglichene Buchung storniert, keine eindeutige Ersatzbuchung",
  GWG_YEAR_MISMATCH: "Geringwertiges Wirtschaftsgut: Belegjahr und Zahlungsjahr verschieden",
  NOT_DEDUCTIBLE_LINE_MISSING: "Nicht abziehbarer Anteil in einer Zeile ohne Spalte „nicht abziehbar“",
  BASIS_MISMATCH: "Offener Posten passt nicht zur Basis der ausgeglichenen Buchung",
};

export type EuerTarget =
  | { kind: "LINE"; line: number; column: EuerColumn; kz: number; section: EuerFormLine["section"]; basis: string }
  | { kind: "PRIVATE"; direction: "WITHDRAWAL" | "DEPOSIT"; line: number | null; kz: number | null }
  | { kind: "KEY"; euerKey: EuerKey }
  | { kind: "NEUTRAL"; reason: string }
  | { kind: "CLARIFY"; code: EuerClarificationCode; reason: string };

/** Schlüssel der Summenzeile: `Z<zeile>:<spalte>`, `P:<richtung>`, `S:<EÜR-Schlüssel>`, `NEUTRAL`, `K:<code>`. */
export function targetLineKey(t: EuerTarget): string {
  switch (t.kind) {
    case "LINE":
      return `Z${t.line}:${t.column}`;
    case "PRIVATE":
      return `P:${t.direction}`;
    case "KEY":
      return `S:${t.euerKey}`;
    case "NEUTRAL":
      return "NEUTRAL";
    case "CLARIFY":
      return `K:${t.code}`;
  }
}

export function clarify(code: EuerClarificationCode, reason?: string): EuerTarget {
  return { kind: "CLARIFY", code, reason: reason ?? EUER_CLARIFICATION_TEXTS[code] };
}

/** Snapshot einer Journalzeile, soweit die Zuordnung ihn braucht. */
export interface EuerResolvableLine {
  side: JournalSide;
  accountKind: LedgerKind;
  euerKey: string | null;
  taxCode: string | null;
  categoryKey: string | null;
  deductibleBasisPoints: number;
}

export interface EuerResolveContext {
  /** Formulartabellen des Formularjahres; null = FORM_YEAR_MISSING (nur EÜR-Schlüssel). */
  forms: FormSet | null;
  /** Umsatzsteuerlicher Kleinunternehmer (§ 19 Abs. 1 UStG) im Berichtsjahr. */
  smallBusiness: boolean;
  /** Zeile einer Storno-Buchung: mit der Seite des Originals auflösen. */
  flipSide: boolean;
}

function isEuerKey(value: string): value is EuerKey {
  return Object.prototype.hasOwnProperty.call(EUER_KEYS, value);
}

function isPrivate(line: EuerResolvableLine): boolean {
  return line.accountKind === "PRIVATE" || line.euerKey === "NEUTRAL_PRIVAT";
}

/** Ohne Formulartabelle: Ziel nur über den EÜR-Schlüssel (erhaltene Anzahlung nach Steuersatz). */
function resolveByKey(line: EuerResolvableLine): EuerTarget {
  const { euerKey, accountKind, taxCode } = line;
  if (euerKey !== null && isEuerKey(euerKey)) {
    if (euerKey === "NEUTRAL_GELD" || euerKey === "NEUTRAL_ANLAGE") return { kind: "NEUTRAL", reason: EUER_KEYS[euerKey] };
    return { kind: "KEY", euerKey };
  }
  if (euerKey !== null || accountKind === "REVENUE" || accountKind === "EXPENSE" || accountKind === "TAX") return clarify("EUER_KEY_MISSING");
  const code = taxCode === null ? null : taxCodeByValue(taxCode);
  if (accountKind === "LIABILITY" && code !== null && code.side === "OUT") {
    return { kind: "KEY", euerKey: code.rateBasisPoints > 0 ? "BE_UMSATZ_STPFL" : "BE_UMSATZ_STFREI" };
  }
  return { kind: "NEUTRAL", reason: "Konto ohne EÜR-Schlüssel und ohne Erfolgswirkung" };
}

/** Ziel einer Nicht-Geld-Zeile. Geldzeilen (Art MONEY) und OP-Zeilen ruft der Rechenkern nie hier auf. */
export function resolveEuerTarget(line: EuerResolvableLine, ctx: EuerResolveContext): EuerTarget {
  const side: JournalSide = ctx.flipSide ? (line.side === "D" ? "C" : "D") : line.side;
  if (isPrivate(line)) {
    const direction = side === "D" ? "WITHDRAWAL" : "DEPOSIT";
    if (ctx.forms === null) return { kind: "PRIVATE", direction, line: null, kz: null };
    const n = direction === "WITHDRAWAL" ? ctx.forms.euer.privateLines.WITHDRAWAL : ctx.forms.euer.privateLines.DEPOSIT;
    const fl = ctx.forms.euer.line(n);
    return { kind: "PRIVATE", direction, line: n, kz: fl?.kz.ABZ ?? null };
  }
  if (ctx.forms === null) return resolveByKey(line);

  const res = ctx.forms.euer.resolve({
    euerKey: line.euerKey,
    taxCode: line.taxCode,
    categoryKey: line.categoryKey,
    accountKind: line.accountKind,
    side,
    smallBusiness: ctx.smallBusiness,
  });
  switch (res.status) {
    case "KEY_MISSING":
      return clarify("EUER_KEY_MISSING");
    case "AMBIGUOUS":
      return clarify("LINE_AMBIGUOUS", res.reason);
    case "NEUTRAL":
      return { kind: "NEUTRAL", reason: res.reason };
    case "LINE": {
      const fl = ctx.forms.euer.line(res.line);
      // Programmierfehler der Formulartabelle, nie Eingabefehler.
      if (fl === null) throw new Error(`Formulartabelle ${ctx.forms.formYear}: Zeile ${res.line} fehlt`);
      if (line.deductibleBasisPoints < 10000 && res.column !== "NICHT_ABZ") {
        const kz = fl.kz.NICHT_ABZ;
        if (kz === undefined) return clarify("NOT_DEDUCTIBLE_LINE_MISSING");
        return { kind: "LINE", line: res.line, column: "NICHT_ABZ", kz, section: fl.section, basis: res.basis };
      }
      return { kind: "LINE", line: res.line, column: res.column, kz: res.kz, section: fl.section, basis: res.basis };
    }
  }
}

export interface EuerPart {
  target: EuerTarget;
  /** Haben-positiv. */
  cents: number;
}

/**
 * Ziel(e) einer Zeile mit Betrag (Haben-positiv). Teilweise abziehbar (1–9999 Basispunkte) in einer Zeile mit beiden
 * Spalten → zwei Teile: abziehbar = round_half_up(|Betrag| × Anteil / 10000), Rest „nicht abziehbar“; sonst ein Teil.
 */
export function resolveEuerParts(line: EuerResolvableLine, cents: number, ctx: EuerResolveContext): EuerPart[] {
  const target = resolveEuerTarget(line, ctx);
  const bp = line.deductibleBasisPoints;
  if (target.kind !== "LINE" || target.column !== "NICHT_ABZ" || bp <= 0 || bp >= 10000) return [{ target, cents }];
  const fl = ctx.forms?.euer.line(target.line) ?? null;
  const abzKz = fl?.kz.ABZ;
  // Spalte NICHT_ABZ aus der Schlüsselzuordnung selbst (z. B. Gewerbesteuer, Bewirtung nicht abziehbar): ganz dort.
  const fromKey = ctx.forms?.euer.resolve({
    euerKey: line.euerKey,
    taxCode: line.taxCode,
    categoryKey: line.categoryKey,
    accountKind: line.accountKind,
    side: ctx.flipSide ? (line.side === "D" ? "C" : "D") : line.side,
    smallBusiness: ctx.smallBusiness,
  });
  if (abzKz === undefined || (fromKey?.status === "LINE" && fromKey.column === "NICHT_ABZ")) return [{ target, cents }];
  const sign = cents < 0 ? -1 : 1;
  const abs = Math.abs(cents);
  const abz = mulDivRoundHalfUp(abs, bp, 10000);
  return [
    { target: { ...target, column: "ABZ", kz: abzKz }, cents: sign * abz },
    { target, cents: sign * (abs - abz) },
  ];
}
