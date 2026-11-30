/**
 * Reine Hilfen der Buchhaltungs-Oberflaeche (Texte, Formatierung, Eingabepruefung). Keine Server-Abhaengigkeit,
 * damit Komponenten und Tests sie ohne Datenbank nutzen koennen.
 */
import { ACCOUNTING_ERROR_MESSAGES, type AccountingErrorCode } from "@/domain/accounting/errors";
import { parseDecimalInput } from "@/lib/money";
import type {
  AccountingChart,
  AccountingSetupInput,
  AccountingTaxation,
  CreditorMode,
  JournalOrigin,
  LedgerKind,
  PostingTaskStatus,
  VatPeriod,
} from "@/schemas/accounting";

/** Fester Hinweis (Spec Abschnitt 8): auf jeder Buchhaltungsseite sichtbar. */
export const ACCOUNTING_DISCLAIMER = "Vorerfassung, verbindlich ist die Buchführung der Kanzlei.";

/** Text neben dem gesperrten Schalter (Umgebungsfreigabe fehlt). */
export const ENABLE_LOCKED_TEXT = "Einschalten ist erst mit dem Journal-Export möglich.";

export const GENERIC_ACCOUNTING_ERROR = "Die Aktion ist fehlgeschlagen. Details stehen im Serverprotokoll.";

export const ORIGIN_LABEL: Readonly<Record<JournalOrigin, string>> = {
  INVOICE: "Rechnung",
  PAYMENT: "Zahlung",
  TAX_TRANSFER: "Steuerumbuchung",
  IMPORT: "Import",
  INCOMING: "Eingangsbeleg",
  INCOMING_PAYMENT: "Zahlung Eingang",
  BANK: "Bank",
  CASH: "Kasse",
  ASSET: "Anlage",
  MANUAL: "Handbuchung",
};

export const TASK_STATUS_LABEL: Readonly<Record<PostingTaskStatus, string>> = {
  PENDING: "Offen",
  POSTED: "Gebucht",
  BLOCKED: "Blockiert",
  SKIPPED: "Übergangen",
};

export const TAXATION_LABEL: Readonly<Record<AccountingTaxation, string>> = {
  SOLL: "Soll-Versteuerung (nach vereinbarten Entgelten)",
  IST: "Ist-Versteuerung (nach vereinnahmten Entgelten)",
};

export const VAT_PERIOD_LABEL = {
  MONTH: "Monatlich",
  QUARTER: "Vierteljährlich",
  NONE: "Keine Voranmeldung",
} as const;

export const CREDITOR_MODE_LABEL = {
  COLLECTIVE: "Sammelkonto Kreditoren",
  PERSONAL: "Personenkonto je Lieferant",
} as const;

export const COMPLETENESS_LABEL = { COMPLETE: "vollständig", PARTIAL: "unvollständig" } as const;

export function originLabel(origin: string): string {
  return Object.hasOwn(ORIGIN_LABEL, origin) ? ORIGIN_LABEL[origin as JournalOrigin] : origin;
}

export function accountingErrorText(code: AccountingErrorCode): string {
  return ACCOUNTING_ERROR_MESSAGES[code];
}

/** `JJJJ-MM-TT` -> `TT.MM.JJJJ`. Andere Eingaben bleiben unveraendert. */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : day;
}

/** Beleg-/Buchungsnummer `laufende Nummer/Jahr`. */
export function entryNumber(seq: number, fiscalYear: number): string {
  return `${seq}/${fiscalYear}`;
}

/** Ziel des Herkunftslinks: Rechnung direkt, Zahlung und Steuerumbuchung ueber die Rechnung der Zahlung. */
export function originHref(origin: string, originId: string | null, paymentInvoiceIds: ReadonlyMap<string, string>): string | null {
  if (originId === null) return null;
  if (origin === "INVOICE") return `/rechnungen/${encodeURIComponent(originId)}`;
  if (origin === "PAYMENT" || origin === "TAX_TRANSFER") {
    const inv = paymentInvoiceIds.get(originId);
    return inv === undefined ? null : `/rechnungen/${encodeURIComponent(inv)}`;
  }
  return null;
}

/** Betrag aus Formulareingabe in ganze Cent (>= 0); null bei leer oder mehrdeutig. */
export function parseEuroInput(input: string): number | null {
  const cents = parseDecimalInput(input, 2);
  return cents !== null && Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

/** Jahre vom Beginnjahr bis zum laufenden Jahr (hoechstens 10, wie das Einrichtungsschema). */
export function yearsFromStart(startDay: string, currentYear: number): number[] {
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(startDay);
  if (!m) return [];
  const first = Number(m[1]);
  if (first > currentYear) return [];
  const out: number[] = [];
  for (let y = first; y <= currentYear && out.length < 10; y++) out.push(y);
  return out;
}

export function startIsJanuaryFirst(startDay: string): boolean {
  return /^\d{4}-01-01$/.test(startDay);
}

/* ---------- Einrichtungsassistent: Formularzustand -> Eingabe des Einrichtungsschemas ---------- */

export interface WizardAccountEntry {
  number: string;
  name: string;
}

export interface WizardYearEntry {
  taxation: "" | AccountingTaxation;
  completeness: "COMPLETE" | "PARTIAL";
}

export interface WizardOpeningRow {
  account: string;
  side: "D" | "C";
  amount: string;
}

export interface WizardState {
  chart: AccountingChart;
  start: string;
  years: Record<number, WizardYearEntry>;
  vatPeriod: VatPeriod;
  permanentExtension: boolean;
  creditorMode: CreditorMode;
  /** Schluessel `sys:<systemKey>`, `opt:<systemKey>`, `datev:<nummer>`. */
  accounts: Record<string, WizardAccountEntry>;
  openings: WizardOpeningRow[];
}

export interface WizardGaps {
  system: readonly { systemKey: string; name: string; kind: LedgerKind }[];
  optional: readonly { systemKey: string; name: string; kind: LedgerKind }[];
  datev: readonly { number: number; kind: LedgerKind }[];
}

export const sysKey = (k: string): string => `sys:${k}`;
export const optKey = (k: string): string => `opt:${k}`;
export const datevKey = (n: number): string => `datev:${n}`;

function parseAccountNumber(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d{1,8}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 ? n : null;
}

export type BuiltSetupInput = { ok: true; input: AccountingSetupInput } | { ok: false; error: string };

/** Baut die Eingabe fuer Vorschau und Einrichtung. Unvollstaendige Angaben ergeben einen deutschen Hinweis, nie einen geratenen Wert. */
export function buildSetupInput(state: WizardState, gaps: WizardGaps, currentYear: number): BuiltSetupInput {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(state.start)) return { ok: false, error: "Bitte den Buchführungsbeginn als Datum angeben." };
  const yearList = yearsFromStart(state.start, currentYear);
  if (yearList.length === 0) return { ok: false, error: "Der Buchführungsbeginn darf nicht nach dem laufenden Jahr liegen." };
  const years: AccountingSetupInput["years"] = [];
  for (const y of yearList) {
    const e = state.years[y];
    if (!e || e.taxation === "") return { ok: false, error: `Bitte die Versteuerung für ${y} wählen.` };
    const first = y === yearList[0];
    years.push({ year: y, taxation: e.taxation, completeness: first && !startIsJanuaryFirst(state.start) ? "PARTIAL" : e.completeness });
  }
  const missingAccounts: AccountingSetupInput["missingAccounts"] = [];
  for (const g of gaps.system) {
    const e = state.accounts[sysKey(g.systemKey)];
    const number = e ? parseAccountNumber(e.number) : null;
    if (!e || number === null || e.name.trim() === "") return { ok: false, error: `Bitte Nummer und Name für „${g.name}“ angeben.` };
    missingAccounts.push({ systemKey: g.systemKey, number, name: e.name.trim() });
  }
  for (const g of gaps.datev) {
    const e = state.accounts[datevKey(g.number)];
    if (!e || e.name.trim() === "") return { ok: false, error: `Bitte einen Namen für Konto ${g.number} angeben.` };
    missingAccounts.push({ number: g.number, name: e.name.trim(), kind: g.kind });
  }
  for (const g of gaps.optional) {
    const e = state.accounts[optKey(g.systemKey)];
    if (!e || e.number.trim() === "") continue;
    const number = parseAccountNumber(e.number);
    if (number === null || e.name.trim() === "") return { ok: false, error: `Bitte Nummer und Name für „${g.name}“ vollständig oder gar nicht angeben.` };
    missingAccounts.push({ systemKey: g.systemKey, number, name: e.name.trim() });
  }
  const openingBalances: AccountingSetupInput["openingBalances"] = [];
  for (const row of state.openings) {
    if (row.account.trim() === "" && row.amount.trim() === "") continue;
    const accountNumber = parseAccountNumber(row.account);
    const cents = parseEuroInput(row.amount);
    if (accountNumber === null || cents === null) return { ok: false, error: "Anfangsbestand: Konto (Nummer) und Betrag (z. B. 1.234,56) prüfen." };
    openingBalances.push({ accountNumber, cents, side: row.side });
  }
  return {
    ok: true,
    input: {
      chart: state.chart,
      bookkeepingStart: state.start,
      years,
      vatPeriod: state.vatPeriod,
      permanentExtension: state.permanentExtension,
      creditorMode: state.creditorMode,
      missingAccounts,
      openingBalances,
    },
  };
}
