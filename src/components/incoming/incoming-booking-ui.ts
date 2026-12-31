/**
 * Reine Hilfen des Buchungsblocks am Beleg: Steuerschluessel in Alltagssprache, eine Zeile auf das Belegbrutto bringen,
 * Zahlweg als eine Auswahl, Vorschlag aus dem Lesemodell und der Bestaetigungssatz. Kein React, keine Datenbank.
 */
import { formatCents, mulDivRoundHalfUp } from "@/lib/money";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { entertainmentSplitHint, invoiceRateOf, rateSplitHint, reverseChargeHint, type SuggestionTaxLine } from "@/domain/accounting/incoming/suggest-rules";
import type { BookingConcern } from "@/domain/accounting/incoming/concerns";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import type { IncomingBookInput } from "@/schemas/accounting-incoming";
import type { IncomingPanelDto, MoneyAccountDto } from "./incoming-accounting-core";
import { foreignMoney } from "./incoming-ui";
import { calcLine, lineFromSource, taxCodeLabel, type AllocLineState, type HINT_TEXT } from "./incoming-accounting-ui";

/** Steuerschluessel fuer Nicht-Buchhalter: kurzer Name und ein Satz, was er bewirkt. */
const TAX_TEXT: Readonly<Record<string, readonly [label: string, help: string]>> = {
  VST19: ["19 % Umsatzsteuer", "Die Steuer steht auf dem Beleg und wird als Vorsteuer vom Finanzamt erstattet."],
  VST7: ["7 % Umsatzsteuer", "Die Steuer steht auf dem Beleg und wird als Vorsteuer vom Finanzamt erstattet."],
  VST0: ["0 % Umsatzsteuer", "Auf dem Beleg steht keine Umsatzsteuer, es gibt nichts zu erstatten."],
  NO_VST: ["Ohne Vorsteuer", "Der ganze Betrag zählt als Ausgabe, zum Beispiel bei ausländischer Umsatzsteuer oder einem Eigenbeleg."],
  VST_NICHT_ABZ: ["19 %, wird nicht erstattet", "Die Steuer steht auf dem Beleg, zählt aber zur Ausgabe."],
  VST_NICHT_ABZ7: ["7 %, wird nicht erstattet", "Die Steuer steht auf dem Beleg, zählt aber zur Ausgabe."],
  RC13B_EU: ["Leistung aus der EU (§ 13b)", "Rechnung ohne deutsche Steuer: Die 19 % werden selbst angemeldet und zugleich als Vorsteuer abgezogen."],
  RC13B_OTHER: ["Steuer schuldet der Empfänger (§ 13b)", "Rechnung ohne deutsche Steuer: Die 19 % werden selbst angemeldet und zugleich als Vorsteuer abgezogen."],
  IGE19: ["Ware aus der EU, 19 %", "Rechnung ohne deutsche Steuer: Die 19 % werden selbst angemeldet und zugleich als Vorsteuer abgezogen."],
  IGE7: ["Ware aus der EU, 7 %", "Rechnung ohne deutsche Steuer: Die 7 % werden selbst angemeldet und zugleich als Vorsteuer abgezogen."],
  EUST: ["Einfuhrumsatzsteuer vom Zoll", "Der Beleg ist ein Zollbescheid; der ganze Betrag ist Einfuhrumsatzsteuer."],
};

export function taxPlainLabel(code: string): string {
  return Object.hasOwn(TAX_TEXT, code) ? TAX_TEXT[code][0] : taxCodeLabel(code);
}

export function taxPlainHelp(code: string): string | null {
  return Object.hasOwn(TAX_TEXT, code) ? TAX_TEXT[code][1] : null;
}

/** Eine Zeile ueber das ganze Belegbrutto: Netto und Steuer aus dem Schluessel zurueckgerechnet (Summe = Brutto). */
export function lineForGross(line: AllocLineState, taxCode: string, grossCents: number | null): AllocLineState {
  const code = taxCodeByValue(taxCode);
  if (code === null || grossCents === null) return { ...line, taxCode, tax: "", taxTouched: false };
  let netCents = grossCents;
  let taxCents: number | undefined;
  if (code.directAmount) {
    netCents = 0;
    taxCents = grossCents;
  } else if (invoiceRateOf(code) > 0) {
    taxCents = mulDivRoundHalfUp(grossCents, code.rateBasisPoints, 10000 + code.rateBasisPoints);
    netCents = grossCents - taxCents;
  }
  return { ...lineFromSource({ categoryKey: line.categoryKey, netCents, taxCode, taxCents, text: line.text }), key: line.key };
}

/** 19-%-Schluessel -> gleicher Schluessel mit 7 %, wenn der Beleg nur 7 % ausweist. */
const REDUCED: Readonly<Record<string, string>> = { VST19: "VST7", VST_NICHT_ABZ: "VST_NICHT_ABZ7" };

/**
 * Steuerschluessel nach einem Kategoriewechsel: Die Vorgabe der Kategorie gilt nur, soweit der Beleg es zulaesst.
 * § 13b, ig. Erwerb, EUSt und „ohne Vorsteuer“ haengen am Lieferanten und bleiben; ein ausgewiesener Satz schlaegt die Vorgabe.
 */
export function taxCodeForCategory(current: string, categoryDefault: string | null, receiptRates: readonly number[]): string {
  const def = categoryDefault === null ? null : taxCodeByValue(categoryDefault);
  if (def === null) return current;
  const cur = taxCodeByValue(current);
  if (cur === null) return def.code;
  if (cur.counterAccountKey !== null || cur.directAmount || cur.code === "NO_VST") return current;
  if (receiptRates.length === 0 || receiptRates.includes(invoiceRateOf(def))) return def.code;
  return invoiceRateOf(cur) === 700 ? (REDUCED[def.code] ?? current) : current;
}

/** Auffaelligkeiten in Alltagssprache; `href` fuehrt zum anderen Beleg. */
export function concernTexts(concerns: readonly BookingConcern[]): { code: string; text: string; href?: string }[] {
  const text: Record<BookingConcern["code"], (c: BookingConcern) => string | null> = {
    DUPLICATE: () => "Diesen Beleg gibt es vielleicht schon.",
    NEW_SUPPLIER: () => "Von diesem Lieferanten ist noch nichts gebucht. Stimmen Kategorie und Umsatzsteuer?",
    IBAN_CHANGED: () => "Die IBAN ist eine andere als auf früheren Belegen dieses Lieferanten.",
    // Beim neuen Lieferanten sagt das schon der Punkt darueber.
    SUGGESTION_UNSURE: () => (concerns.some((c) => c.code === "NEW_SUPPLIER") ? null : "Der Vorschlag ist unsicher. Stimmen Kategorie und Umsatzsteuer?"),
    EXTRACTION_UNSURE: () => "Der Beleg wurde nicht sicher erkannt. Stimmen Betrag und Datum?",
    AMOUNT_DIFFERS: (c) => `Auf dem Beleg wurde ein anderer Betrag erkannt: ${c.currency ? foreignMoney(c.amountCents ?? 0, c.currency) : formatCents(c.amountCents ?? 0)}.`,
    UNUSUAL_AMOUNT: (c) => `Der Betrag ist ungewöhnlich hoch. Bisher waren es bei diesem Lieferanten höchstens ${formatCents(c.amountCents ?? 0)}.`,
    TAX_CHECK: () => "Bitte den Hinweis zur Aufteilung oder Umsatzsteuer beachten.",
    EINVOICE_INVALID: () => "Die E-Rechnung hat die Prüfung nicht bestanden.",
    EINVOICE_PENDING: () => "Die E-Rechnung wird noch geprüft.",
    PAYMENT_LINK: () => null,
    PAYMENT_FOUND: () => "Dazu gibt es eine passende Bankzahlung.",
  };
  return concerns.flatMap((c) => {
    const t = text[c.code](c);
    return t === null ? [] : [{ code: c.code, text: t, ...(c.otherId ? { href: `/eingang/${c.otherId}` } : {}) }];
  });
}

export type HintCode = keyof typeof HINT_TEXT;

/** Hinweise zum aktuellen Formularstand; `eInvoiceTaxes` nur bei einer E-Rechnung (sonst null). */
export function formHints(lines: readonly AllocLineState[], eInvoiceTaxes: readonly SuggestionTaxLine[] | null): HintCode[] {
  const calc = lines.map((l) => ({ l, c: calcLine(l) }));
  const priced = calc.flatMap(({ l, c }) => (c.netCents === null ? [] : [{ categoryKey: l.categoryKey, netCents: c.netCents }]));
  const complete = calc.flatMap(({ l, c }) => (c.netCents === null || c.taxCents === null ? [] : [{ taxCode: l.taxCode, netCents: c.netCents, taxCents: c.taxCents }]));
  const full = complete.length === lines.length;
  return [entertainmentSplitHint(priced), full ? rateSplitHint(complete, eInvoiceTaxes) : null, full ? reverseChargeHint(complete, eInvoiceTaxes) : null].filter((h) => h !== null);
}

/** Zahlweg als ein Wert: "" = noch nicht gewaehlt, "OPEN" oder die Nummer des Geldkontos. */
export type PayWay = string;

/** Geldkonten zum Beleg: Das Einlagekonto nur fuer Rechnungen (eine Erstattung darauf waere eine Entnahme). */
export function payAccounts(dto: Pick<IncomingPanelDto, "moneyAccounts">, creditNote: boolean): MoneyAccountDto[] {
  return creditNote ? dto.moneyAccounts.filter((a) => a.systemKey !== "PRIVATE_DEPOSIT") : dto.moneyAccounts;
}

export function payAccountLabel(a: MoneyAccountDto, creditNote: boolean): string {
  const name = a.systemKey === "PRIVATE_DEPOSIT" ? "Privat bezahlt (Einlage)" : `${creditNote ? "Erstattet" : "Bezahlt"} über ${a.name} (${a.number})`;
  return a.blockedVia === "BANK" ? `${name} – läuft über den Bankabgleich` : a.blockedVia === "CASHBOOK" ? `${name} – läuft über das Kassenbuch` : name;
}

export const openWayLabel = (creditNote: boolean): string => (creditNote ? "Noch nicht erstattet" : "Noch nicht bezahlt");

export function bookInputFor(way: PayWay, bookingDate: string): IncomingBookInput {
  return { ...(way === "OPEN" ? { mode: "OPEN" as const } : { mode: "PAID" as const, moneyAccountNumber: Number(way) }), ...(bookingDate !== "" ? { bookingDate } : {}) };
}

/** Zusatzangaben des Vorschlags (Begruendung, Zahlweg); fehlen sie im Lesemodell, gibt es keine. */
export interface SuggestionExtras {
  reason: string | null;
  way: PayWay | null;
}

/** Zahlweg-Vorschlag in die Auswahl uebersetzen; ein direkt nicht waehlbares Konto wird zu „noch nicht bezahlt“. */
function suggestedWay(raw: unknown, accounts: readonly MoneyAccountDto[]): PayWay | null {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const kind = o === null ? raw : (o.mode ?? o.method);
  const number = o === null ? undefined : o.moneyAccountNumber;
  if (kind === "OPEN") return "OPEN";
  const account = typeof number === "number" ? accounts.find((a) => a.number === number) : accounts.find((a) => a.systemKey !== null && a.systemKey === (kind === "PRIVATE" ? "PRIVATE_DEPOSIT" : kind));
  if (!account) return null;
  return account.blockedVia ? "OPEN" : String(account.number);
}

export function suggestionExtras(dto: IncomingPanelDto, accounts: readonly MoneyAccountDto[]): SuggestionExtras {
  const src: Record<string, unknown> = { ...dto.view, ...dto };
  const reason = typeof src.suggestionReason === "string" ? src.suggestionReason.trim() : "";
  return { reason: reason === "" ? null : reason, way: suggestedWay(src.suggestedPaymentMethod, accounts) };
}

/** „100,00 € als „Bürobedarf“, 19 % Umsatzsteuer (19,00 €)“ */
function linePart(l: AllocLineState, categoryName: (key: string) => string): string {
  const c = calcLine(l);
  const tax = c.taxCents !== null && c.taxCents > 0 ? ` (${formatCents(c.taxCents)})` : "";
  return `${formatCents(c.payableCents ?? 0)} als „${categoryName(l.categoryKey)}“, ${taxPlainLabel(l.taxCode)}${tax}`;
}

export interface SentenceInput {
  lines: readonly AllocLineState[];
  way: PayWay;
  accounts: readonly MoneyAccountDto[];
  creditNote: boolean;
  /** Buchungsdatum, sonst Belegdatum (JJJJ-MM-TT). */
  day: string | null;
  categoryName: (key: string) => string;
  /** Bankzahlung, mit der der Beleg verknuepft wird; ersetzt Zahlweg und Datum. */
  payment?: string;
}

/** Der eine Satz der Bestaetigung: Kategorie, Betrag, Steuer und Zahlweg, je Teil bei einer Aufteilung. */
export function bookingSentence({ lines, way, accounts, creditNote, day, categoryName, payment }: SentenceInput): string {
  const account = accounts.find((a) => String(a.number) === way);
  const pay = way === "OPEN" ? openWayLabel(creditNote) : account ? payAccountLabel(account, creditNote) : "Zahlweg offen";
  const parts = lines.map((l) => linePart(l, categoryName));
  const what = creditNote ? "Gutschrift buchen: " : "Buchen: ";
  if (payment !== undefined) return `${what}${parts.join("; ")}. Verknüpft mit der Bankzahlung ${payment}.`;
  return `${what}${parts.join("; ")}. ${pay}${day ? `, Datum ${dayLabel(day)}` : ""}.`;
}
