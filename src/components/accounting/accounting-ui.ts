/**
 * Reine Hilfen der Buchhaltungs-Oberflaeche (Texte, Formatierung, Eingabepruefung). Keine Server-Abhaengigkeit,
 * damit Komponenten und Tests sie ohne Datenbank nutzen koennen.
 */
import type { PostingOrigin } from "@/domain/accounting/posting/enqueue";
import { ACCOUNTING_ERROR_MESSAGES, type AccountingErrorCode } from "@/domain/accounting/errors";
import { parseDecimalInput } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { TAX_CODE_LIST, type TaxCode, type TaxCodeValue } from "@/domain/accounting/tax-code/codes";
import type { ClarifyAction } from "@/domain/accounting/clarify-texts";
import type { ClarificationItem } from "@/domain/accounting/clarify";
import type { PeriodView } from "@/domain/accounting/period";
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
export const ENABLE_LOCKED_TEXT = "Der Betreiber hat das Einschalten der Buchhaltung gesperrt.";

export const GENERIC_ACCOUNTING_ERROR = "Die Aktion ist fehlgeschlagen. Details stehen im Serverprotokoll.";

export const ORIGIN_LABEL: Readonly<Record<JournalOrigin, string>> = {
  INVOICE: "Rechnung",
  PAYMENT: "Zahlung",
  INCOME: "Einnahme",
  INCOME_PAYMENT: "Zahlung Einnahme",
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

const NO_IDS: ReadonlyMap<string, string> = new Map();

/** Ziel des Herkunftslinks: Rechnung direkt, Zahlung und Steuerumbuchung ueber die Rechnung der Zahlung; `incomeIds` = Einnahme je Einnahme- oder Zahlungs-Id. */
export function originHref(origin: string, originId: string | null, paymentInvoiceIds: ReadonlyMap<string, string>, incomeIds: ReadonlyMap<string, string> = NO_IDS): string | null {
  if (originId === null) return null;
  const income = incomeIds.get(originId);
  if (income !== undefined) return `/einnahmen/${encodeURIComponent(income)}`;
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

/* ---------- Buchungen klären, Perioden, Handbuchung (Phase 24b2) ---------- */

/** Fester Hinweis auf den Seiten der Eingangsbuchhaltung (Spec Abschnitt 8) und der Zeitnähe. */
export const TIMELINESS_NOTE = "Hinweis zur Zeitnähe (§ 146 Abs. 1 AO): Belege und Buchungsaufgaben sollen zeitnah erledigt werden. Das ist ein Hinweis, keine Sperre.";

export const LEDGER_KIND_LABEL: Readonly<Record<LedgerKind, string>> = {
  ASSET: "Aktiva / Bestand",
  LIABILITY: "Passiva / Verbindlichkeit",
  EQUITY: "Eigenkapital",
  REVENUE: "Erlös",
  EXPENSE: "Aufwand",
  TAX: "Steuer",
  PRIVATE: "Privat",
  MONEY: "Geldkonto",
};

export const MONTH_LABEL: readonly string[] = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** „März 2026“ aus `2026-03`. */
export const monthName = (m: string): string => `${MONTH_LABEL[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(0, 4)}`;

export const TAX_CODE_LABEL: Readonly<Record<TaxCodeValue, string>> = {
  UST19: "Umsatzsteuer 19 %",
  UST7: "Umsatzsteuer 7 %",
  UST0_AUSFUHR: "Steuerfreie Ausfuhr",
  UST0_IGL: "Innergemeinschaftliche Lieferung",
  UST0_IG_LEISTUNG: "Innergemeinschaftliche Leistung",
  UST0_13B: "Steuerschuld beim Empfänger (§ 13b)",
  UST0_NICHT_STEUERBAR: "Nicht steuerbar",
  UST0_KU: "Kleinunternehmer, ohne Umsatzsteuer",
  OSS_LIEFERUNG: "One-Stop-Shop, Waren (Steuer des Kundenlands)",
  OSS_LEISTUNG: "One-Stop-Shop, Dienstleistungen (Steuer des Kundenlands)",
  VST19: "Vorsteuer 19 %",
  VST7: "Vorsteuer 7 %",
  VST0: "Vorsteuer 0 %",
  NO_VST: "Ohne Vorsteuer",
  VST_NICHT_ABZ: "Vorsteuer nicht abziehbar 19 %",
  VST_NICHT_ABZ7: "Vorsteuer nicht abziehbar 7 %",
  RC13B_EU: "§ 13b, Leistung aus der EU",
  RC13B_OTHER: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b)",
  IGE19: "Innergemeinschaftlicher Erwerb 19 %",
  IGE7: "Innergemeinschaftlicher Erwerb 7 %",
  EUST: "Einfuhrumsatzsteuer (Betrag laut Bescheid)",
};

/** Steuerschlüssel für eine Handbuchung: Einnahme (IN) braucht Ausgangsschlüssel, Ausgabe (OUT) Eingangsschlüssel (auch § 13b und ig. Erwerb: gezahlter Betrag = Netto); EUSt nur über den Eingangsbeleg. */
export function taxCodesForFlow(flow: "IN" | "OUT"): TaxCode[] {
  const side = flow === "OUT" ? "IN" : "OUT";
  return TAX_CODE_LIST.filter((t) => t.side === side && !t.directAmount);
}

/** Meldung zu einem Buchhaltungsfehler: feste Texte; nur die Zähler der offenen Aufgaben und die Änderung der Vorschau werden aus den festen Kennungen übernommen. */
export function accountingErrorMessage(code: AccountingErrorCode, details: readonly string[] = []): string {
  if (code === "PERIOD_OPEN_TASKS") {
    let open = 0;
    let blocked = 0;
    for (const d of details) {
      const o = /^OPEN_TASKS:(\d{1,9})$/.exec(d);
      const b = /^BLOCKED_TASKS:(\d{1,9})$/.exec(d);
      if (o) open = Number(o[1]);
      if (b) blocked = Number(b[1]);
    }
    if (open + blocked > 0) {
      return `In der Buchungsperiode gibt es noch ${open} offene und ${blocked} blockierte Buchungsaufgaben. Bitte zuerst unter „Buchungen klären“ erledigen.`;
    }
  }
  if (code === "VALIDATION" && details.includes("PREVIEW_CHANGED")) return "Die vorgeschlagene Buchung hat sich geändert. Bitte die Vorschau erneut ansehen.";
  return accountingErrorText(code);
}

/** Storno-Knopf im Journal: Handbuchung/Import, oder Buchung einer von Hand gelösten bzw. bestätigten Aufgabe; nicht bei Gegenbuchungen und bereits stornierten Buchungen. */
export function canReverseEntry(e: { origin: string; reversesEntryId: string | null; reversedById: string | null }, resolvedByHand: boolean): boolean {
  if (e.reversesEntryId !== null || e.reversedById !== null) return false;
  return e.origin === "MANUAL" || e.origin === "IMPORT" || resolvedByHand;
}

export interface ManualLineRow {
  account: string;
  side: "D" | "C";
  amount: string;
  taxCode: string;
  /** Bemessungsgrundlage als positiver Betrag; das Vorzeichen setzt `buildResolveLines` (Haben erhöht, Soll mindert). */
  base?: string;
  /** Id einer Buchung, deren offenen Posten die Zeile ausgleicht (nur Zahlungsaufgaben). */
  settles?: string;
}

export interface LineAccountInfo {
  number: number;
  systemKey?: string | null;
  kind?: string | null;
}

/** Umsatzsteuerkonto mit Pflicht-Bemessungsgrundlage (nicht das Konto "nicht fällig"). */
export function requiresVatBase(systemKey: string | null | undefined): boolean {
  return typeof systemKey === "string" && systemKey.startsWith("VAT_OUT_") && !systemKey.startsWith("VAT_OUT_NOT_DUE_");
}

/** Bemessungsgrundlage nur an Umsatzsteuerzeilen (ohne nicht fällige) und Erlöskonten; an Vorsteuer-, Aufwands- und Anlagezeilen lehnt der Dienst sie ab. */
export function allowsVatBase(info: { systemKey?: string | null; kind?: string | null } | undefined): boolean {
  return requiresVatBase(info?.systemKey) || info?.kind === "REVENUE";
}

/** Summenprüfung des Zeileneditors: ungültige oder leere Beträge zählen als 0. */
export function lineBalance(rows: readonly Pick<ManualLineRow, "side" | "amount">[]): { debitCents: number; creditCents: number; diffCents: number; balanced: boolean } {
  let debitCents = 0;
  let creditCents = 0;
  for (const r of rows) {
    const c = parseEuroInput(r.amount) ?? 0;
    if (r.side === "D") debitCents += c;
    else creditCents += c;
  }
  const diffCents = debitCents - creditCents;
  return { debitCents, creditCents, diffCents, balanced: diffCents === 0 && debitCents > 0 };
}

export interface ResolveLineInput {
  accountNumber: number;
  side: "D" | "C";
  amountCents: number;
  taxCode?: string;
  vatBaseCents?: number;
  settlesEntryId?: string;
}

export type BuiltResolveLines = { ok: true; lines: ResolveLineInput[] } | { ok: false; error: string };

/** Zeilen des Editors -> Eingabe der Handauflösung. Unvollständige Zeilen ergeben einen deutschen Hinweis; ganz leere Zeilen werden übersprungen. */
export function buildResolveLines(rows: readonly ManualLineRow[], accounts: readonly LineAccountInfo[] = []): BuiltResolveLines {
  const lines: ResolveLineInput[] = [];
  for (const r of rows) {
    if (r.account.trim() === "" && r.amount.trim() === "" && r.taxCode === "") continue;
    const accountNumber = /^\d{1,8}$/.test(r.account.trim()) ? Number(r.account.trim()) : 0;
    const amountCents = parseEuroInput(r.amount);
    if (accountNumber < 1 || amountCents === null || amountCents < 1) return { ok: false, error: "Zeile: Konto (Nummer) und Betrag größer 0 (z. B. 1.234,56) prüfen." };
    const baseText = (r.base ?? "").trim();
    let vatBaseCents: number | undefined;
    if (baseText !== "") {
      const b = parseEuroInput(baseText);
      if (b === null) return { ok: false, error: "Bemessungsgrundlage: Betrag prüfen (z. B. 1.234,56)." };
      vatBaseCents = r.side === "C" ? b : -b;
    } else if (r.taxCode !== "" && requiresVatBase(accounts.find((a) => a.number === accountNumber)?.systemKey)) {
      return { ok: false, error: "Umsatzsteuerzeile: Bemessungsgrundlage (Nettobetrag) angeben." };
    }
    const lineAccount = accounts.find((a) => a.number === accountNumber);
    if (vatBaseCents !== undefined && lineAccount?.kind !== undefined && !allowsVatBase(lineAccount)) {
      return { ok: false, error: "Bemessungsgrundlage nur bei Umsatzsteuer- und Erlöszeilen angeben, bei Vorsteuer- und Aufwandszeilen leer lassen." };
    }
    if (vatBaseCents !== undefined && r.taxCode === "") return { ok: false, error: "Bemessungsgrundlage nur zusammen mit einem Steuerschlüssel angeben." };
    lines.push({
      accountNumber,
      side: r.side,
      amountCents,
      ...(r.taxCode !== "" ? { taxCode: r.taxCode } : {}),
      ...(vatBaseCents !== undefined ? { vatBaseCents } : {}),
      ...(r.settles ? { settlesEntryId: r.settles } : {}),
    });
  }
  if (lines.length < 2) return { ok: false, error: "Mindestens zwei Zeilen angeben." };
  const b = lineBalance(rows);
  if (!b.balanced) return { ok: false, error: "Soll und Haben sind nicht ausgeglichen." };
  return { ok: true, lines };
}

export interface ClarifyRowDto {
  id: string;
  origin: string;
  status: string;
  reasonCode: string | null;
  reasonText: string | null;
  hint: string | null;
  actions: readonly ClarifyAction[];
  /** Buchungen der zugehörigen Rechnung, die eine Zahlungszeile ausgleichen kann (nur Zahlungsaufgaben). */
  settleOptions?: readonly { id: string; label: string }[];
  attempts: number;
  ageDays: number;
  /** Berliner Tag des Wiederholungszeitpunkts (Wartezeit nach wiederholtem Fehler) oder null. */
  retryAfter: string | null;
  /** Nur bei offener Frage zur Steuer (One-Stop-Shop): die Rechnung, für die die Antwort gilt. */
  ossInvoiceId?: string;
  source: { kind: PostingOrigin; number: string | null; day: string; amountCents: number } | null;
}

export function toClarifyRowDto(i: ClarificationItem): ClarifyRowDto {
  return {
    id: i.id,
    origin: i.origin,
    status: i.status,
    reasonCode: i.reasonCode,
    reasonText: i.reasonText,
    hint: i.hint,
    actions: i.actions,
    attempts: i.attempts,
    ageDays: i.ageDays,
    retryAfter: i.retryAfter ? berlinDateKey(i.retryAfter) : null,
    ...(i.reasonCode === "OSS_RATE_CHECK" ? { ossInvoiceId: i.originId } : {}),
    source: i.source ? { kind: i.source.kind, number: i.source.number, day: berlinDateKey(i.source.date), amountCents: i.source.amountCents } : null,
  };
}

export interface PeriodRowDto {
  year: number;
  month: number;
  status: "OPEN" | "CLOSED";
  handedOver: boolean;
  handedOverDay: string | null;
  supplementOpen: boolean;
  reopenReason: string | null;
  openTasks: number;
  blockedTasks: number;
  unbookedDocuments: number;
  /** Hinweis: offene Bankumsätze im Monat (verhindern das Schließen nicht). */
  openBankTransactions: number;
  /** Hinweis: als ignoriert markierte Bankumsätze im Monat (nicht gebucht). */
  ignoredBankTransactions: number;
  /** Hinweis: Buchungen mit Belegpflicht ohne Beleg im Monat (verhindern das Schließen nicht). */
  missingReceipts: number;
  /** Hinweis: Anlagenkäufe im Monat, an denen noch kein Anlagegut hängt (verhindern das Schließen nicht). */
  assetCandidates: number;
}

export function toPeriodRowDto(p: PeriodView): PeriodRowDto {
  return {
    year: p.year,
    month: p.month,
    status: p.status,
    handedOver: p.handedOverAt !== null,
    handedOverDay: p.handedOverAt ? berlinDateKey(p.handedOverAt) : null,
    supplementOpen: p.supplementOpen,
    reopenReason: p.reopenReason,
    openTasks: p.openTasks,
    blockedTasks: p.blockedTasks,
    unbookedDocuments: p.unbookedDocuments,
    openBankTransactions: p.openBankTransactions,
    ignoredBankTransactions: p.ignoredBankTransactions,
    missingReceipts: p.missingReceipts,
    assetCandidates: p.assetCandidates,
  };
}

/** Statuswort eines Monats: Offen, Geschlossen, An Kanzlei übergeben, Nachtrag offen. */
export function periodStatusLabel(p: Pick<PeriodRowDto, "status" | "handedOver" | "supplementOpen">): string {
  if (p.supplementOpen) return "Nachtrag offen";
  if (p.status === "CLOSED") return p.handedOver ? "An Kanzlei übergeben" : "Geschlossen";
  return "Offen";
}

/** Systemkonten, die bei „Konto nachtragen“ angeboten werden: nur bei fehlendem Steuerkonto; bei unbekanntem Konto nie (freie Kontoart, nie raten). */
export function systemGapsForReason<T>(reasonCode: string | null, gaps: readonly T[]): readonly T[] {
  return reasonCode === "MISSING_TAX_ACCOUNT" ? gaps : [];
}
