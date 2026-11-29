/**
 * Journal-Entwurf: Typen und reine Pruefung vor dem Schreiben (ohne I/O).
 * Prueft Soll = Haben, mindestens zwei Zeilen, Betraege (Integer-Cent 1..MAX_JOURNAL_CENTS), Herkunft,
 * Steuerschluessel aus der Codeliste, abzugsfaehigen Anteil und Daten (Berliner Mitternacht).
 * Fehler nur als AccountingError mit festem Text (nie Eingabeinhalt).
 */
import { AccountingError } from "@/domain/accounting/errors";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { JOURNAL_ORIGINS, JOURNAL_SIDES, type JournalOrigin, type JournalSide } from "@/schemas/accounting";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";

export interface JournalLineDraft {
  accountNumber: number;
  side: JournalSide;
  amountCents: number;
  taxCode?: string | null;
  vatKz?: string | null;
  /** Vorzeichenbehaftet; + erhoeht die Bemessungsgrundlage. */
  vatBaseCents?: number | null;
  categoryKey?: string | null;
  /** 0..10000 Basispunkte, Standard 10000 (voll abzugsfaehig). */
  deductibleBasisPoints?: number;
  settlesEntryId?: string | null;
  customerId?: string | null;
  text?: string | null;
}

export interface JournalEntryDraft {
  origin: JournalOrigin;
  originId?: string | null;
  documentDate: Date;
  bookingDate: Date;
  /** 1..200 Zeichen, Steuerzeichen werden entfernt. */
  text: string;
  reason?: string | null;
  /**
   * Nur MANUAL/IMPORT ohne `originId`: Idempotenz-Id des Aufrufers (z. B. UUID aus Formular/Assistent), 8..100 Zeichen
   * `[A-Za-z0-9_.:-]`. Schluessel `<origin>:<id>`; ein zweiter Aufruf mit derselben Id -> DUPLICATE_ORIGIN.
   * Ohne Id erzeugt der Dienst eine neue (keine Idempotenz).
   */
  idempotencyKey?: string | null;
  lines: JournalLineDraft[];
}

/** Geprueft und normalisiert: Texte bereinigt, leere Angaben als null, abzugsfaehiger Anteil gesetzt. */
export interface ValidatedLineDraft {
  accountNumber: number;
  side: JournalSide;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  deductibleBasisPoints: number;
  settlesEntryId: string | null;
  customerId: string | null;
  text: string | null;
}

export interface ValidatedEntryDraft {
  origin: JournalOrigin;
  originId: string | null;
  documentDate: Date;
  bookingDate: Date;
  text: string;
  reason: string | null;
  idempotencyKey: string | null;
  lines: ValidatedLineDraft[];
  totalCents: number;
}

/**
 * Steuerschluessel der festen Codeliste (Ausgang und Eingang). Muss mit `tax-code/codes.ts` uebereinstimmen;
 * nach dem Zusammenfuehren beider Staende durch die Liste aus `tax-code/codes.ts` ersetzen.
 */
export const JOURNAL_TAX_CODES: ReadonlySet<string> = new Set([
  "UST19",
  "UST7",
  "UST0_AUSFUHR",
  "UST0_IGL",
  "UST0_IG_LEISTUNG",
  "UST0_13B",
  "UST0_NICHT_STEUERBAR",
  "UST0_KU",
  "VST19",
  "VST7",
  "VST0",
  "NO_VST",
  "VST_NICHT_ABZ",
  "RC13B_EU",
  "RC13B_OTHER",
  "IGE19",
  "IGE7",
  "EUST",
]);

/** Herkuenfte, die ohne Herkunfts-Id mit Pflichtbegruendung gebucht werden duerfen. */
export const ORIGINS_WITHOUT_ID: ReadonlySet<JournalOrigin> = new Set<JournalOrigin>(["MANUAL", "IMPORT"]);

export const JOURNAL_TEXT_MAX = 200;
export const JOURNAL_REASON_MAX = 500;
export const JOURNAL_LINES_MAX = 1000;
const ID_MAX = 200;

const ORIGIN_SET: ReadonlySet<string> = new Set(JOURNAL_ORIGINS);
const SIDE_SET: ReadonlySet<string> = new Set(JOURNAL_SIDES);
/** Zeilenumbrueche, Tabulatoren, Zeilen- und Absatztrenner: werden zu Leerzeichen. */
const LINE_BREAKS = /[\t\n\v\f\r\p{Zl}\p{Zp}]/gu;
/** Uebrige Steuerzeichen (Cc) und Format-/Bidi-Zeichen (Cf, z. B. Richtungsumkehr): werden entfernt. */
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/gu;
const HAS_CONTROL_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const CATEGORY_KEY = /^[A-Za-z0-9_.-]{1,60}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,100}$/;

/** Umbrueche zu Leerzeichen, Steuer- und Bidi-Zeichen entfernen, Leerraum zusammenfassen, trimmen. */
export function cleanJournalText(value: string): string {
  return value.replace(LINE_BREAKS, " ").replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
}

/** Kuerzt auf hoechstens `max` UTF-16-Einheiten, ohne ein Surrogatpaar zu zerschneiden. */
export function truncateJournalText(value: string, max: number): string {
  if (value.length <= max) return value;
  let cut = max;
  const last = value.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return value.slice(0, cut);
}

function fail(code: "VALIDATION" | "ORIGIN_MISSING" | "AMOUNT_INVALID" | "UNBALANCED" | "TOO_FEW_LINES"): never {
  throw new AccountingError(code);
}

function isBerlinMidnight(d: unknown): d is Date {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return false;
  const { year, month, day } = berlinParts(d);
  return berlinMidnight(year, month, day).getTime() === d.getTime();
}

function optionalText(value: string | null | undefined, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail("VALIDATION");
  const cleaned = cleanJournalText(value);
  if (cleaned.length === 0) return null;
  if (cleaned.length > max) fail("VALIDATION");
  return cleaned;
}

function optionalId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail("VALIDATION");
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > ID_MAX || HAS_CONTROL_CHAR.test(trimmed)) fail("VALIDATION");
  return trimmed;
}

function validateLine(line: JournalLineDraft): ValidatedLineDraft {
  if (!Number.isInteger(line.accountNumber) || line.accountNumber < 1 || line.accountNumber > 99_999_999) fail("VALIDATION");
  if (!SIDE_SET.has(line.side)) fail("VALIDATION");
  if (!Number.isInteger(line.amountCents) || line.amountCents < 1 || line.amountCents > MAX_JOURNAL_CENTS) fail("AMOUNT_INVALID");

  const taxCode = line.taxCode ?? null;
  if (taxCode !== null && !JOURNAL_TAX_CODES.has(taxCode)) fail("VALIDATION");
  const vatKz = line.vatKz ?? null;
  if (vatKz !== null && !/^\d{1,3}$/.test(vatKz)) fail("VALIDATION");
  const vatBaseCents = line.vatBaseCents ?? null;
  if (vatBaseCents !== null && (!Number.isInteger(vatBaseCents) || Math.abs(vatBaseCents) > MAX_JOURNAL_CENTS)) fail("VALIDATION");
  const deductibleBasisPoints = line.deductibleBasisPoints ?? 10000;
  if (!Number.isInteger(deductibleBasisPoints) || deductibleBasisPoints < 0 || deductibleBasisPoints > 10000) fail("VALIDATION");
  const categoryKey = line.categoryKey ?? null;
  if (categoryKey !== null && (typeof categoryKey !== "string" || !CATEGORY_KEY.test(categoryKey))) fail("VALIDATION");

  return {
    accountNumber: line.accountNumber,
    side: line.side,
    amountCents: line.amountCents,
    taxCode,
    vatKz,
    vatBaseCents: vatBaseCents === 0 ? 0 : vatBaseCents,
    categoryKey,
    deductibleBasisPoints,
    settlesEntryId: optionalId(line.settlesEntryId),
    customerId: optionalId(line.customerId),
    text: optionalText(line.text, JOURNAL_TEXT_MAX),
  };
}

/** Prueft einen Entwurf rein (ohne Datenbank) und liefert die normalisierte Fassung. */
export function validateEntryDraft(draft: JournalEntryDraft): ValidatedEntryDraft {
  if (typeof draft.origin !== "string" || !ORIGIN_SET.has(draft.origin)) fail("ORIGIN_MISSING");
  const originId = typeof draft.originId === "string" && draft.originId.trim().length > 0 ? optionalId(draft.originId) : null;
  const reason = optionalText(draft.reason, JOURNAL_REASON_MAX);
  if (originId === null && !(ORIGINS_WITHOUT_ID.has(draft.origin) && reason !== null)) fail("ORIGIN_MISSING");
  let idempotencyKey: string | null = null;
  if (draft.idempotencyKey !== undefined && draft.idempotencyKey !== null) {
    if (originId !== null || typeof draft.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(draft.idempotencyKey)) fail("VALIDATION");
    idempotencyKey = draft.idempotencyKey;
  }

  if (!isBerlinMidnight(draft.documentDate) || !isBerlinMidnight(draft.bookingDate)) fail("VALIDATION");

  const text = typeof draft.text === "string" ? cleanJournalText(draft.text) : "";
  if (text.length < 1 || text.length > JOURNAL_TEXT_MAX) fail("VALIDATION");

  if (!Array.isArray(draft.lines) || draft.lines.length < 2) fail("TOO_FEW_LINES");
  if (draft.lines.length > JOURNAL_LINES_MAX) fail("VALIDATION");
  const lines = draft.lines.map(validateLine);

  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    if (l.side === "D") debit += l.amountCents;
    else credit += l.amountCents;
  }
  if (debit !== credit) fail("UNBALANCED");

  return {
    origin: draft.origin,
    originId,
    documentDate: new Date(draft.documentDate.getTime()),
    bookingDate: new Date(draft.bookingDate.getTime()),
    text,
    reason,
    idempotencyKey,
    lines,
    totalCents: debit,
  };
}
