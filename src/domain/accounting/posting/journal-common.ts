/**
 * Gemeinsame Bausteine der Buchungsregeln Ausgangsseite (rein, ohne Datenbank): Ergebnis-Typen (blockiert/übergangen),
 * Systemkonten je Steuersatz, Sicht auf eine Rechnungsbuchung im Journal samt aller Zeilen, die sie ausgleichen
 * (`settlesEntryId`), und die daraus abgeleiteten Steuergruppen. Geld ausschließlich in Integer-Cent.
 */
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import type { PostingBlockedReason, PostingSkippedReason } from "@/domain/accounting/constants";
import type { SystemKey } from "@/domain/accounting/chart/system-keys";
import { taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import { cleanJournalText, JOURNAL_TEXT_MAX, truncateJournalText, type JournalLineDraft } from "@/domain/accounting/journal/draft";
import type { JournalSide } from "@/schemas/accounting";

/** Versteuerungsart des Geschäftsjahres (eingefroren je `FiscalYear`). */
export type Taxation = "SOLL" | "IST";

/** Kontonummern der Systemschlüssel im Kontenplan der Firma; fehlend/null = nicht belegt. */
export type SystemAccounts = Readonly<Partial<Record<SystemKey, number | null>>>;

export interface PostingBlocked {
  blocked: true;
  reasonCode: PostingBlockedReason;
  reasonText: string;
}

export interface PostingSkipped {
  skipped: true;
  reasonCode: PostingSkippedReason;
}

export function blocked(reasonCode: PostingBlockedReason, reasonText: string): PostingBlocked {
  return { blocked: true, reasonCode, reasonText };
}

export function skipped(reasonCode: PostingSkippedReason): PostingSkipped {
  return { skipped: true, reasonCode };
}

export function isBlocked(v: unknown): v is PostingBlocked {
  return typeof v === "object" && v !== null && (v as { blocked?: unknown }).blocked === true;
}

export function isSkipped(v: unknown): v is PostingSkipped {
  return typeof v === "object" && v !== null && (v as { skipped?: unknown }).skipped === true;
}

/** Berliner Kalendertag eines Zeitpunkts als Berliner Mitternacht (Buchungs-/Belegdatum im Journal). */
export function berlinDay(d: Date): Date {
  const { year, month, day } = berlinParts(d);
  return berlinMidnight(year, month, day);
}

/** Buchungstext: bereinigt und auf die Journalgrenze gekürzt. */
export function journalText(value: string): string {
  return truncateJournalText(cleanJournalText(value), JOURNAL_TEXT_MAX);
}

export function account(accounts: SystemAccounts, key: SystemKey): number | null {
  const n = accounts[key];
  return typeof n === "number" ? n : null;
}

/** Satz in Basispunkten -> Suffix der Systemschlüssel (nur 19 % und 7 % haben Steuerkonten). */
function taxedSuffix(rateBasisPoints: number): "19" | "7" | null {
  if (rateBasisPoints === 1900) return "19";
  if (rateBasisPoints === 700) return "7";
  return null;
}

/** Umsatzsteuer (fällig) je Satz. */
export function vatOutKey(rateBasisPoints: number): SystemKey | null {
  const s = taxedSuffix(rateBasisPoints);
  return s === null ? null : s === "19" ? "VAT_OUT_19" : "VAT_OUT_7";
}

/** Umsatzsteuer nicht fällig (Ist-Versteuerung) je Satz. */
export function notDueKey(rateBasisPoints: number): SystemKey | null {
  const s = taxedSuffix(rateBasisPoints);
  return s === null ? null : s === "19" ? "VAT_OUT_NOT_DUE_19" : "VAT_OUT_NOT_DUE_7";
}

/** Gewährte Skonti je Satz (0 % für steuerfreie Umsätze). */
export function skontoKey(rateBasisPoints: number): SystemKey | null {
  if (rateBasisPoints === 0) return "SKONTO_GRANTED_0";
  const s = taxedSuffix(rateBasisPoints);
  return s === null ? null : s === "19" ? "SKONTO_GRANTED_19" : "SKONTO_GRANTED_7";
}

/** Steuerkonten der Ausgangsseite (fällig, nicht fällig und One-Stop-Shop), soweit belegt. */
export function outputTaxAccounts(accounts: SystemAccounts): Set<number> {
  const keys: SystemKey[] = ["VAT_OUT_19", "VAT_OUT_7", "VAT_OUT_NOT_DUE_19", "VAT_OUT_NOT_DUE_7", "OSS_TAX_GOODS", "OSS_TAX_SERVICE"];
  const out = new Set<number>();
  for (const k of keys) {
    const n = account(accounts, k);
    if (n !== null) out.add(n);
  }
  return out;
}

/** Zeile einer gespeicherten Buchung (Ausschnitt). */
export interface LedgerLine {
  accountNumber: number;
  side: JournalSide;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
}

/** Zeile einer anderen Buchung, die die Rechnungsbuchung ausgleicht (`settlesEntryId` = Rechnungsbuchung). */
export interface SettlingLine extends LedgerLine {
  entryId: string;
  /** Herkunft der Buchung (Gegenbuchungen im Journal tragen die Herkunft des Originals). */
  origin: string;
  originId: string | null;
}

/**
 * Rechnungsbuchung im Journal: ihre Zeilen und alle Zeilen anderer Buchungen mit `settlesEntryId` = `entryId`
 * (Zahlungen, Skonto, Umbuchungen, bei Ist auch Gutschriften), einschließlich Journal-Gegenbuchungen (heben sich auf).
 */
export interface InvoiceLedger {
  entryId: string;
  lines: readonly LedgerLine[];
  settling: readonly SettlingLine[];
}

/** Haben positiv, Soll negativ. */
export function creditSigned(l: Pick<LedgerLine, "side" | "amountCents">): number {
  return l.side === "C" ? l.amountCents : -l.amountCents;
}

/** Soll positiv, Haben negativ. */
export function debitSigned(l: Pick<LedgerLine, "side" | "amountCents">): number {
  return -creditSigned(l);
}

/** Steuergruppe einer Rechnungsbuchung (Werte vorzeichenbehaftet, Haben positiv, Abzüge bereits verrechnet). */
export interface LedgerGroup {
  code: TaxCode;
  net: number;
  tax: number;
  gross: number;
  /** Konto der Steuerzeilen (fällig oder nicht fällig); null = keine Steuerzeile. */
  taxAccount: number | null;
  /** Trug die Nettozeile (Erlös/Anzahlung) eine Kennzahl? (steuerfreie Umsätze, Steuer 0) */
  netKz: boolean;
  /** Trug die Steuerzeile eine Kennzahl? (Soll) */
  taxKz: boolean;
}

/**
 * Steuergruppen aus den Zeilen der Rechnungsbuchung, je Steuerschlüssel in Reihenfolge des ersten Auftretens.
 * Zeilen ohne Steuerschlüssel (Forderungen) zählen nicht. Uneinheitliche Steuerkonten je Gruppe -> Text (nie raten).
 */
export function invoiceGroups(ledger: Pick<InvoiceLedger, "lines">, accounts: SystemAccounts): LedgerGroup[] | string {
  const taxAccounts = outputTaxAccounts(accounts);
  const groups = new Map<string, LedgerGroup>();
  for (const l of ledger.lines) {
    if (l.taxCode === null) continue;
    const code = taxCodeByValue(l.taxCode);
    if (code === null || code.side !== "OUT") return "Rechnungsbuchung mit unbekanntem Steuerschlüssel";
    let g = groups.get(code.code);
    if (!g) {
      g = { code, net: 0, tax: 0, gross: 0, taxAccount: null, netKz: false, taxKz: false };
      groups.set(code.code, g);
    }
    const v = creditSigned(l);
    if (taxAccounts.has(l.accountNumber)) {
      if (g.taxAccount !== null && g.taxAccount !== l.accountNumber) return "Rechnungsbuchung mit uneinheitlichen Steuerkonten je Steuersatz";
      g.taxAccount = l.accountNumber;
      g.tax += v;
      if (l.vatKz !== null) g.taxKz = true;
    } else {
      g.net += v;
      if (l.vatKz !== null) g.netKz = true;
    }
  }
  const out = [...groups.values()];
  for (const g of out) g.gross = g.net + g.tax;
  return out;
}

/**
 * Steuergruppen der offenen Rechnung: Rechnungsbuchung plus verknüpfte Gutschriften (ausgleichende Zeilen mit
 * Herkunft INVOICE, nur bei Ist). Grundlage der Gewichte für Skonto und Umbuchung.
 */
export function effectiveGroups(ledger: InvoiceLedger, accounts: SystemAccounts): LedgerGroup[] | string {
  return invoiceGroups({ lines: [...ledger.lines, ...ledger.settling.filter((l) => l.origin === "INVOICE")] }, accounts);
}

/** Zeile mit Betrag 0 entfällt; Seite aus dem Vorzeichen (`creditPositive`: positiver Wert = Haben). */
export function signedLine(
  value: number,
  creditPositive: boolean,
  rest: Omit<JournalLineDraft, "side" | "amountCents">,
): JournalLineDraft | null {
  if (value === 0) return null;
  const credit = creditPositive ? value > 0 : value < 0;
  return { ...rest, side: credit ? "C" : "D", amountCents: Math.abs(value) };
}

/** Seiten tauschen (Gegenbuchung), Bemessungsgrundlage negieren. */
export function flipLine(l: JournalLineDraft): JournalLineDraft {
  const base = l.vatBaseCents ?? null;
  return { ...l, side: l.side === "D" ? "C" : "D", vatBaseCents: base === null ? null : base === 0 ? 0 : -base };
}

export function compact(lines: readonly (JournalLineDraft | null)[]): JournalLineDraft[] {
  return lines.filter((l): l is JournalLineDraft => l !== null);
}

/** Kennzahl der Bemessungsgrundlage als Text (Journalzeile), null ohne Kennzahl. */
export function baseKz(code: TaxCode): string | null {
  return code.vatKzBase === null ? null : String(code.vatKzBase);
}
