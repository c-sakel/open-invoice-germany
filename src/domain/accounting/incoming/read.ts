/**
 * Eingangsseite der Buchhaltung: Lesemodell eines Eingangsbelegs (Kontierung, Vorschlag, Buchung, offener Betrag,
 * Zahlungen, Sperrgründe) und die gemeinsamen Bausteine der Schreibdienste (`allocation.ts`, `book.ts`): wirksame
 * Kopfdaten (Datei vor Erfassung von Hand), Sperrgründe in fester Reihenfolge, Kategorien und Systemkonten.
 *
 * Der Vorschlag wird nur berechnet, nie gespeichert: E-Rechnung/Auslesen (`suggest-rules.ts`), feste Vorgabe und die letzten
 * Buchungen desselben Lieferanten (`learn.ts`, `learn-read.ts`).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";
import { INCOMING_CATEGORY_DIRECTIONS, payableOf } from "@/domain/accounting/posting/incoming";
import type { IncomingCategoryRef } from "@/domain/accounting/posting/incoming";
import { loadSystemAccounts } from "@/domain/accounting/posting/inputs";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { smallBusinessOn } from "@/domain/accounting/tax-code/small-business";
import { ENTERTAINMENT_NON_DEDUCTIBLE_KEY, entertainmentSplitHint, FALLBACK_CATEGORY_KEY, rateSplitHint, reverseChargeHint, suggestWithSource, type SuggestedAllocationLine, type SuggestionTaxLine } from "./suggest-rules";
import { keywordCategory, keywordsOf, learnPayment, learnPostings, onlyAcquisitions, reasonText, type PaymentMethod, type SuggestionBasis } from "./learn";
import { loadKeywordBookings, loadMoneyAccounts, loadSupplierLearning, type LoadedBooking, type MoneyAccountInfo } from "./learn-read";
import { isForeignSupplierDocument } from "@/domain/plugin/store";
import { parseManual } from "@/domain/incoming/update";
import { hasInvoiceXml, readParsedIncoming } from "@/domain/incoming/list";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { rateBasisPoints } from "@/domain/incoming/extract/from-einvoice";
import { toEurCents } from "@/domain/fx/convert";
import { incomingFxOf, skontoTermsInEur, taxLinesInEur, type IncomingFx } from "./fx-amounts";
import { parseSkontoTerms, skontoSchedule, type SkontoTerm } from "@/domain/incoming/skonto";

type Client = Prisma.TransactionClient;

/** ChangeLog-Entität der Eingangsrechnung (ALLOCATION, BOOK, BOOKING_REVERSED). */
export const INCOMING_ENTITY = "INCOMING_INVOICE";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";

/** Belegtypen, die gebucht werden können (OTHER nie). */
const BOOKABLE_DOC_TYPES: ReadonlySet<string> = new Set(["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT"]);

export const INCOMING_DOC_SELECT = {
  id: true,
  kind: true,
  originalMime: true,
  xmlPath: true,
  docType: true,
  status: true,
  duplicateOfId: true,
  number: true,
  issueDate: true,
  deliveryDate: true,
  currency: true,
  fxCurrency: true,
  fxRateMicros: true,
  fxRateDate: true,
  fxRateSource: true,
  grossCents: true,
  taxCents: true,
  supplierName: true,
  supplierVatId: true,
  supplierContactId: true,
  manualJson: true,
  bookedEntryId: true,
  bookedAt: true,
  bookedBy: true,
  bookingMode: true,
} as const satisfies Prisma.IncomingInvoiceSelect;
export type IncomingDocRow = Prisma.IncomingInvoiceGetPayload<{ select: typeof INCOMING_DOC_SELECT }>;

export const ALLOCATION_SELECT = {
  lineNo: true,
  categoryKey: true,
  netCents: true,
  taxCode: true,
  taxCents: true,
  text: true,
  source: true,
  updatedBy: true,
  updatedAt: true,
} as const satisfies Prisma.IncomingAllocationSelect;
export type AllocationRow = Prisma.IncomingAllocationGetPayload<{ select: typeof ALLOCATION_SELECT }>;

/**
 * Wirksame Kopfdaten: Werte aus der Datei, sonst aus der Erfassung von Hand. Beleg in Fremdwährung mit gespeichertem Kurs:
 * alle Beträge in Euro (`currency` EUR), die Belegwährung steht in `fx`. Ohne Kurs bleiben Währung und Beträge des Belegs
 * stehen und der Beleg ist nicht buchbar (`CURRENCY_UNSUPPORTED`).
 */
export interface EffectiveHeader {
  issueDate: Date | null;
  grossCents: number | null;
  currency: string | null;
  number: string | null;
  supplierName: string | null;
  supplierVatId: string | null;
  /** Ausgewiesene Umsatzsteuer (E-Rechnung, sonst Erfassung von Hand); null = nicht bekannt. */
  taxCents: number | null;
  /** Steueraufteilung der Erfassung von Hand (nur Vorschlag). */
  manualTaxes: SuggestionTaxLine[] | null;
  /** Beträge in der Belegwährung und Kurs; null bei Euro und ohne Kurs. */
  fx: IncomingFx | null;
}

/** ISO-Tag `JJJJ-MM-TT` als Berliner Mitternacht (Beleg- und Buchungsdatum). */
export function berlinDayOfIso(day: string): Date {
  return berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)));
}

export function effectiveHeader(row: IncomingDocRow): EffectiveHeader {
  const manual = parseManual(row.manualJson);
  const gross = row.grossCents ?? manual?.grossCents ?? null;
  const currency = row.currency ?? manual?.currency ?? null;
  const fx = incomingFxOf(row, currency, gross);
  const inEur = (cents: number | null): number | null => (cents === null || fx === null ? cents : toEurCents(cents, fx.rateMicros));
  return {
    issueDate: row.issueDate ?? (manual ? berlinDayOfIso(manual.issueDate) : null),
    grossCents: inEur(gross),
    currency: fx === null ? currency : "EUR",
    number: row.number ?? manual?.number ?? null,
    supplierName: row.supplierName ?? manual?.supplierName ?? null,
    supplierVatId: row.supplierVatId ?? manual?.supplierVatId ?? null,
    taxCents: inEur(row.taxCents ?? manual?.taxCents ?? (manual?.taxes && manual.taxes.length > 0 ? manual.taxes.reduce((s, t) => s + t.taxCents, 0) : null)),
    manualTaxes: manual?.taxes && manual.taxes.length > 0 ? taxLinesInEur(manual.taxes, fx) : null,
    fx,
  };
}

/**
 * Sperrgründe für das Kontieren (Reihenfolge = Prüfreihenfolge der Dienste): Buchhaltung aus, bereits gebucht,
 * Belegtyp OTHER, abgelehnt oder Dublette.
 */
export function allocationBlockers(enabled: boolean, row: Pick<IncomingDocRow, "bookedEntryId" | "docType" | "status" | "duplicateOfId">): AccountingErrorCode[] {
  const out: AccountingErrorCode[] = [];
  if (!enabled) out.push("NOT_ENABLED");
  if (row.bookedEntryId !== null) out.push("INCOMING_BOOKED");
  if (!BOOKABLE_DOC_TYPES.has(row.docType) || row.status === "REJECTED" || row.duplicateOfId !== null) out.push("INCOMING_NOT_BOOKABLE");
  return out;
}

/** Summe der zahlungswirksamen Beträge der gespeicherten Kontierung (Steuer bereits je Zeile gerechnet). */
function allocationPayable(lines: readonly Pick<AllocationRow, "netCents" | "taxCode" | "taxCents">[]): number | null {
  let sum = 0;
  for (const l of lines) {
    const code = taxCodeByValue(l.taxCode);
    if (code === null || code.side !== "IN") return null;
    sum += payableOf({ netCents: l.netCents, taxCents: l.taxCents }, code);
  }
  return sum;
}

/**
 * Sperrgründe für das Buchen in Prüfreihenfolge: Kontier-Sperren, Kopf unvollständig (Belegdatum, Brutto > 0, Währung),
 * Fremdwährung ohne Kurs (D4), Kontierung fehlt oder geht nicht auf. Die Buchungsregel prüft danach Kategorien und Steuer.
 */
export function bookingBlockers(enabled: boolean, row: IncomingDocRow, header: EffectiveHeader, lines: readonly Pick<AllocationRow, "netCents" | "taxCode" | "taxCents">[]): AccountingErrorCode[] {
  const out = allocationBlockers(enabled, row);
  if (header.issueDate === null || header.grossCents === null || header.grossCents <= 0 || header.currency === null) out.push("HEADER_MISSING");
  else if (header.currency !== "EUR") out.push("CURRENCY_UNSUPPORTED");
  if (lines.length === 0) out.push("ALLOCATION_MISSING");
  else if (header.grossCents !== null && allocationPayable(lines) !== header.grossCents) out.push("ALLOCATION_SUM_MISMATCH");
  return out;
}

export async function isAccountingEnabled(client: Client, orgId: string): Promise<boolean> {
  const s = await client.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true } });
  return s?.enabled === true;
}

/** Kategorien mit Kontonummer (archiviertes Konto = ohne Konto, die Kategorie ist dann nicht verwendbar). */
export async function loadIncomingCategories(client: Client, orgId: string): Promise<IncomingCategoryRef[]> {
  const rows = await client.bookingCategory.findMany({
    where: { orgId },
    select: { key: true, direction: true, archived: true, deductibleBasisPoints: true, ledgerAccount: { select: { number: true, archived: true } } },
  });
  return rows.map((r) => ({
    key: r.key,
    direction: r.direction,
    archived: r.archived,
    deductibleBasisPoints: r.deductibleBasisPoints,
    accountNumber: r.ledgerAccount && !r.ledgerAccount.archived ? r.ledgerAccount.number : null,
  }));
}

/** Kategorie für eine Eingangskontierung verwendbar? */
export function usableIncomingCategory(c: IncomingCategoryRef | undefined): boolean {
  return c !== undefined && !c.archived && c.accountNumber !== null && INCOMING_CATEGORY_DIRECTIONS.has(c.direction);
}

/** Systemkonten aus dem Kontenplan (gemeinsam mit dem Buchungslauf). */
export { loadSystemAccounts };

/** Aktive Zahlung: weder selbst Storno noch storniert. */
export const ACTIVE_PAYMENT_WHERE = { reversesPaymentId: null, reversedBy: { is: null } } as const satisfies Prisma.IncomingPaymentWhereInput;

/** Durch eine Zahlung ausgeglichener Teil des offenen Betrags: gezahlt + Skonto + Kursdifferenz. */
export function settledCentsOf(p: { amountCents: number; skontoCents: number; fxDifferenceCents: number }): number {
  return p.amountCents + p.skontoCents + p.fxDifferenceCents;
}

export interface AllocationView {
  lineNo: number;
  categoryKey: string;
  netCents: number;
  taxCode: string;
  taxCents: number;
  text: string | null;
  source: string;
}

export interface IncomingBookingView {
  entryId: string;
  seq: number;
  fiscalYear: number;
  originKey: string;
  documentDate: Date;
  bookingDate: Date;
  mode: "OPEN" | "PAID";
  bookedAt: Date | null;
  bookedBy: string | null;
}

export interface IncomingPaymentView {
  id: string;
  amountCents: number;
  skontoCents: number;
  /** Kursdifferenz (Beleg in Fremdwährung): ausgeglichen, aber nicht gezahlt; negativ = mehr gezahlt als offen. */
  fxDifferenceCents: number;
  paidAt: Date;
  moneyAccountNumber: number;
  journalEntryId: string;
  reversesPaymentId: string | null;
  /** weder Storno noch storniert */
  active: boolean;
  note: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface IncomingAccountingView {
  id: string;
  enabled: boolean;
  docType: string;
  status: string;
  /** Wirksame Kopfdaten; mit Kurs in Euro. */
  header: { issueDate: Date | null; grossCents: number | null; currency: string | null };
  /** Belegwährung und gespeicherter Kurs; null bei Euro und ohne Kurs. */
  fx: IncomingFx | null;
  allocation: { lines: AllocationView[]; updatedAt: Date | null; updatedBy: string | null };
  /** Kontierungsvorschlag (nur gelesen; leer bei gebuchtem Beleg). */
  suggestion: SuggestedAllocationLine[];
  /** Woher der Vorschlag stammt, z. B. „wie bei den letzten 3 Belegen dieses Lieferanten“; null = nichts Gelerntes verwendet. */
  suggestionReason: string | null;
  /** Wie sicher der Vorschlag ist und was vom Lieferanten bekannt ist (`concerns.ts`). */
  suggestionCheck: SuggestionCheck;
  /** Zahlweg wie bei den letzten Belegen dieses Lieferanten; null = unbekannt. */
  suggestedPaymentMethod: SuggestedPaymentMethod | null;
  booking: IncomingBookingView | null;
  /** Offener Betrag (Modus OPEN: Kreditorzeile − aktive Zahlungen inkl. Skonto; PAID: 0; ungebucht: null). */
  openCents: number | null;
  /** Richtung des offenen Betrags: Verbindlichkeit (Kreditor im Haben, Rechnung) bzw. Forderung an den Lieferanten (Soll, Gutschrift). */
  openDirection: "PAYABLE" | "RECEIVABLE" | null;
  payments: IncomingPaymentView[];
  /** Gründe, warum nicht gebucht werden kann (leer = buchbar). */
  blockers: AccountingErrorCode[];
  /** Gründe, warum die Buchung nicht storniert werden kann (leer = stornierbar). */
  reverseBlockers: AccountingErrorCode[];
  /** Hinweise (keine Fehler): Bewirtung nicht geteilt, Satzaufteilung weicht von der E-Rechnung ab. */
  hints: IncomingAccountingHint[];
  /** Skonto-Vorschlag aus der Zahlungsbedingung der E-Rechnung, Frist am Zahltag (nur Hinweis, keine Prüfung). */
  skontoSuggestion: SkontoSuggestion | null;
}

export interface SkontoSuggestion {
  /** Letzter Tag der Skontofrist (JJJJ-MM-TT). */
  until: string;
  percentBp: number;
  discountCents: number;
  payCents: number;
}

export interface IncomingAccountingReadOptions {
  /** Zahltag (JJJJ-MM-TT) für den Skonto-Vorschlag; Standard: heutiger Berliner Tag. */
  payDay?: string;
  now?: Date;
  /** Angaben von Hand, als wären sie schon gespeichert (Vorschau im Formular); gespeichert wird nichts. */
  assumeManualJson?: string;
  /** Hinweise für diese Kontierung statt der gespeicherten. */
  hintLines?: readonly { categoryKey: string; netCents: number; taxCode: string; taxCents: number }[];
}

/**
 * Skonto-Vorschlag (rein): beste Stufe, deren Frist am Zahltag noch läuft; Basis = offener Betrag. Nach einer Teilzahlung
 * gelten nur Stufen ohne festen Basisbetrag (dieser bezieht sich auf die ganze Rechnung).
 */
export function skontoSuggestionFor(terms: readonly SkontoTerm[], issueDay: string | null, openCents: number, hasPayments: boolean, payDay: string): SkontoSuggestion | null {
  if (openCents <= 0) return null;
  const usable = hasPayments ? terms.filter((t) => t.basisCents === null) : [...terms];
  let best: SkontoSuggestion | null = null;
  for (const s of skontoSchedule(usable, issueDay, openCents)) {
    if (s.until < payDay || s.discountCents <= 0 || s.discountCents >= openCents) continue;
    if (best === null || s.discountCents > best.discountCents) best = s;
  }
  return best;
}

/** Gültiger Kalendertag JJJJ-MM-TT (kein 13. Monat, kein 30.02.). */
function isIsoDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export type IncomingAccountingHint = "ENTERTAINMENT_UNSPLIT" | "RATE_SPLIT_DIFFERS" | "REVERSE_CHARGE_MISSING";

type ParsedEInvoice = NonNullable<Awaited<ReturnType<typeof readParsedIncoming>>>;

/** Geparste E-Rechnung für Vorschlag und Hinweise; null ohne (lesbare) E-Rechnung. */
async function readEInvoice(orgId: string, row: IncomingDocRow): Promise<ParsedEInvoice | null> {
  if (!hasInvoiceXml(row)) return null;
  try {
    return await readParsedIncoming(orgId, row.id);
  } catch (e) {
    // Vorschlag und Hinweise sind nur eine Hilfe; die Integritätsprüfung der Datei meldet Abweichungen selbst.
    console.error("Eingangsbuchung: E-Rechnung für den Vorschlag nicht lesbar", describeError(e));
    return null;
  }
}

/** Steueraufteilung der E-Rechnung (mit Steuerkategorie); null ohne lesbare E-Rechnung. */
function eInvoiceTaxes(parsed: ParsedEInvoice | null, fx: IncomingFx | null): SuggestionTaxLine[] | null {
  if (parsed === null) return null;
  const taxes: SuggestionTaxLine[] = [];
  for (const t of parsed.taxes) {
    const bp = rateBasisPoints(t.rate);
    if (bp !== null && t.basisCents !== null && t.taxCents !== null) taxes.push({ rateBasisPoints: bp, netCents: t.basisCents, taxCents: t.taxCents, category: t.category });
  }
  return taxes.length > 0 ? taxLinesInEur(taxes, fx) : null;
}

/** Steuerzeilen für den Vorschlag: E-Rechnung (mit Steuerkategorie), sonst Erfassung von Hand, sonst Auslesen. */
async function suggestionTaxes(orgId: string, row: IncomingDocRow, header: EffectiveHeader, eInvoice: SuggestionTaxLine[] | null): Promise<SuggestionTaxLine[] | null> {
  if (eInvoice !== null) return eInvoice;
  if (header.manualTaxes !== null) return header.manualTaxes;
  const { merged } = await getIncomingExtractions(orgId, row.id);
  const taxes = merged.fields.taxes?.value ?? [];
  return taxes.length > 0 ? taxLinesInEur(taxes, header.fx) : null;
}

/** Vorgeschlagener Zahlweg (gelernt, nie gebucht). */
export interface SuggestedPaymentMethod {
  method: PaymentMethod;
  mode: "OPEN" | "PAID";
  /**
   * Konto für „sofort bezahlt“. Null bei OPEN und wenn dieses Konto nicht am Beleg gebucht wird: Konto mit IBAN über die
   * Zuordnung des Bankumsatzes, Kasse über das Kassenbuch.
   */
  moneyAccountNumber: number | null;
}

/** Was für oder gegen das Buchen ohne Rückfrage spricht. */
export interface SuggestionCheck {
  /** Kategorie und Steuer aus fester Vorgabe oder durchweg gleichen Buchungen eines eindeutig erkannten Lieferanten. */
  sure: boolean;
  /** Es gibt gelernte Buchungen dieses Lieferanten. */
  supplierKnown: boolean;
  /** Höchstes Brutto dieser Buchungen (Gutschriften und Rechnungen getrennt). */
  highestGrossCents: number | null;
}

interface Suggestion {
  lines: SuggestedAllocationLine[];
  reason: string | null;
  payment: SuggestedPaymentMethod | null;
  check: SuggestionCheck;
}

const NO_SUGGESTION: Suggestion = { lines: [], reason: null, payment: null, check: { sure: false, supplierKnown: false, highestGrossCents: null } };

/** Vorschlag aus Beleg, fester Vorgabe und eigenen früheren Buchungen (`learn.ts`), samt Begründung. */
async function computeSuggestion(orgId: string, row: IncomingDocRow, header: EffectiveHeader, parsed: ParsedEInvoice | null, assumeManualJson?: string): Promise<Suggestion> {
  const [taxes, categories, foreignSupplier, smallBusiness, accounts] = await Promise.all([
    suggestionTaxes(orgId, row, header, eInvoiceTaxes(parsed, header.fx)),
    dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, direction: true, archived: true, defaultTaxCode: true } }),
    isForeignSupplierDocument(orgId, row.id),
    smallBusinessOn(dbInternal, orgId, header.issueDate ?? undefined),
    loadMoneyAccounts(orgId),
  ]);
  const usable = new Set(categories.filter((c) => !c.archived && INCOMING_CATEGORY_DIRECTIONS.has(c.direction)).map((c) => c.key));
  const learning = await loadSupplierLearning(orgId, row.id, usable, accounts, assumeManualJson);
  const bookings = learning?.bookings ?? [];
  const posted = learnPostings(bookings, usable, smallBusiness);
  const pin = learning?.pinned ?? null;
  // Unbekannter Lieferant: gleiche Wörter in eigenen Buchungen.
  const words = pin === null && bookings.length === 0 ? keywordsOf((parsed?.lines ?? []).flatMap((l) => [l.name, l.description])) : new Set<string>();
  const keyword = words.size > 0 ? keywordCategory(words, await loadKeywordBookings(orgId, row.id, learning?.rules ?? []), usable) : null;
  const foundBy = pin?.kind ?? learning?.foundBy ?? null;
  const categoryOnly = keyword !== null || foundBy === "NAME";
  const grosses = bookings.flatMap((b) => (b.credit === (row.docType === "CREDIT_NOTE") && b.grossCents !== null ? [b.grossCents] : []));
  const check: SuggestionCheck = { sure: false, supplierKnown: bookings.length > 0, highestGrossCents: grosses.length === 0 ? null : Math.max(...grosses) };
  try {
    const { lines, learned, taxNote } = suggestWithSource({
      doc: { grossCents: header.grossCents, supplierVatId: header.supplierVatId },
      extraction: taxes === null ? null : { taxes },
      supplierHistory: posted.lines,
      historyMain: posted.main,
      onlyAcquisitions: onlyAcquisitions(bookings),
      pinned: pin?.categoryKey ? { categoryKey: pin.categoryKey, taxCode: pin.taxCode } : keyword !== null ? { categoryKey: keyword.categoryKey, taxCode: null } : null,
      categoryOnly,
      categories,
      foreignSupplier,
      smallBusiness,
    });
    if (lines.length === 0) return { ...NO_SUGGESTION, check };
    const from = [...posted.lines, ...(posted.main !== null ? [posted.main] : [])].find((l) => l === learned);
    let basis: SuggestionBasis | null = null;
    if (learned === "PINNED") basis = keyword !== null ? { type: "KEYWORDS", words: keyword.words } : { type: "PINNED", kind: foundBy! };
    else if (from !== undefined && foundBy !== null) basis = { type: "HISTORY", kind: foundBy, count: from.count, total: from.total, ...(taxNote !== undefined ? { taxNote } : {}) };
    // Vorgabe ohne Steuerschlüssel: Nur mit ausgewiesener Steuer ist auch die Umsatzsteuer nicht geraten.
    const sure =
      !categoryOnly &&
      taxNote === undefined &&
      !lines.some((l) => l.categoryKey === FALLBACK_CATEGORY_KEY) &&
      (learned === "PINNED"
        ? pin !== null && (pin.taxCode !== null || taxes !== null)
        : from !== undefined && lines.every((l) => l.categoryKey === ENTERTAINMENT_NON_DEDUCTIBLE_KEY || [...posted.lines, posted.main].some((p) => p !== null && p.categoryKey === l.categoryKey && p.taxCode === l.taxCode && p.count === p.total)));
    return { lines, reason: basis === null ? null : reasonText(basis), payment: categoryOnly ? null : suggestedPayment(row.docType, bookings, accounts), check: { ...check, sure } };
  } catch (e) {
    if (e instanceof AccountingError) return { ...NO_SUGGESTION, check };
    throw e;
  }
}

/** Zahlweg der letzten Buchungen; Gutschriften und Rechnungen getrennt, Gutschrift nie auf das Einlagekonto. */
function suggestedPayment(docType: string, bookings: readonly LoadedBooking[], accounts: ReadonlyMap<number, MoneyAccountInfo>): SuggestedPaymentMethod | null {
  const credit = docType === "CREDIT_NOTE";
  const p = learnPayment(bookings.filter((b) => b.credit === credit));
  if (p === null || (credit && p.method === "PRIVATE")) return null;
  if (p.accountNumber === null) return { method: p.method, mode: "OPEN", moneyAccountNumber: null };
  return { method: p.method, mode: "PAID", moneyAccountNumber: accounts.get(p.accountNumber)?.direct === true ? p.accountNumber : null };
}

/** Lesemodell eines Eingangsbelegs für die Buchhaltung (fremde Firma/unbekannt -> NotFoundError). */
export async function getIncomingAccounting(orgId: string, id: string, opts: IncomingAccountingReadOptions = {}): Promise<IncomingAccountingView> {
  const stored = id.length > 0 && id.length <= 64 ? await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT }) : null;
  if (!stored) throw new NotFoundError(NOT_FOUND);
  const row = opts.assumeManualJson === undefined ? stored : { ...stored, manualJson: opts.assumeManualJson };
  const header = effectiveHeader(row);
  const [enabled, lines, payments, entry, accounts, parsed] = await Promise.all([
    isAccountingEnabled(dbInternal, orgId),
    dbInternal.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: ALLOCATION_SELECT }),
    dbInternal.incomingPayment.findMany({
      where: { orgId, incomingInvoiceId: id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        amountCents: true,
        skontoCents: true,
        fxDifferenceCents: true,
        paidAt: true,
        moneyAccountNumber: true,
        journalEntryId: true,
        reversesPaymentId: true,
        reversedBy: { select: { id: true } },
        note: true,
        createdBy: true,
        createdAt: true,
      },
    }),
    row.bookedEntryId === null
      ? Promise.resolve(null)
      : dbInternal.journalEntry.findFirst({
          where: { id: row.bookedEntryId, orgId },
          select: { id: true, seq: true, fiscalYear: true, originKey: true, documentDate: true, bookingDate: true, lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true } } },
        }),
    loadSystemAccounts(dbInternal, orgId),
    readEInvoice(orgId, row),
  ]);
  const eInvoice = eInvoiceTaxes(parsed, header.fx);

  const paymentViews: IncomingPaymentView[] = payments.map(({ reversedBy, ...p }) => ({ ...p, active: p.reversesPaymentId === null && reversedBy === null }));
  const activeSum = paymentViews.filter((p) => p.active).reduce((s, p) => s + settledCentsOf(p), 0);
  const mode = row.bookingMode === "PAID" ? "PAID" : "OPEN";
  const booking: IncomingBookingView | null = entry
    ? { entryId: entry.id, seq: entry.seq, fiscalYear: entry.fiscalYear, originKey: entry.originKey, documentDate: entry.documentDate, bookingDate: entry.bookingDate, mode, bookedAt: row.bookedAt, bookedBy: row.bookedBy }
    : null;
  // Kreditorzeile der Belegbuchung (Haben bei Rechnung, Soll bei Gutschrift); ohne Kreditorkonto die Gegenzeile (letzte Zeile).
  const counter = entry === null ? undefined : (entry.lines.find((l) => l.accountNumber === accounts.PAYABLES) ?? entry.lines.at(-1));
  const openCents = entry === null ? null : mode === "PAID" ? 0 : (counter?.amountCents ?? 0) - activeSum;
  const openDirection = entry === null || counter === undefined ? null : counter.side === "C" ? "PAYABLE" : "RECEIVABLE";

  const reverseBlockers: AccountingErrorCode[] = [];
  if (!enabled) reverseBlockers.push("NOT_ENABLED");
  if (row.bookedEntryId === null) reverseBlockers.push("INCOMING_NOT_BOOKED");
  if (paymentViews.some((p) => p.active)) reverseBlockers.push("PAYMENTS_EXIST");
  // Über Bank oder Kasse bezahlt (Buchungsart BANK|CASH oder aktive Bankzuordnung): Korrektur nur über die Zuordnung.
  if (row.bookedEntryId !== null) {
    const viaMode = row.bookingMode === "BANK" || row.bookingMode === "CASH";
    const viaAssignment =
      viaMode ||
      (await dbInternal.bankAssignment.count({
        where: { orgId, kind: "ASSIGN", undoneBy: { is: null }, OR: [{ journalEntryId: row.bookedEntryId }, { incomingInvoiceId: id }] },
      })) > 0;
    if (viaAssignment) reverseBlockers.push("BOOKED_VIA_BANK");
  }

  const hints: IncomingAccountingHint[] = [];
  const hintLines = opts.hintLines ?? lines;
  const entertainment = entertainmentSplitHint(hintLines);
  if (entertainment !== null) hints.push(entertainment);
  const split = rateSplitHint(hintLines, eInvoice);
  if (split !== null) hints.push(split);
  const reverseCharge = reverseChargeHint(hintLines, eInvoice);
  if (reverseCharge !== null) hints.push(reverseCharge);

  // Skonto nur für offen gebuchte Rechnungen ohne EUSt-Zeile (sonst lehnt die Buchungsregel Skonto ab).
  const skontoPossible =
    booking !== null && mode === "OPEN" && row.docType !== "CREDIT_NOTE" && openCents !== null && openCents > 0 && !lines.some((l) => taxCodeByValue(l.taxCode)?.directAmount === true);
  const payDay = opts.payDay !== undefined && isIsoDay(opts.payDay) ? opts.payDay : berlinDateKey(opts.now ?? new Date());
  const skontoSuggestion =
    skontoPossible && parsed !== null && header.issueDate !== null
      ? skontoSuggestionFor(skontoTermsInEur(parseSkontoTerms(parsed.payment.terms).terms, header.fx), berlinDateKey(header.issueDate), openCents, paymentViews.some((p) => p.active), payDay)
      : null;
  const suggestion = row.bookedEntryId === null ? await computeSuggestion(orgId, row, header, parsed, opts.assumeManualJson) : NO_SUGGESTION;
  return {
    id: row.id,
    enabled,
    docType: row.docType,
    status: row.status,
    header: { issueDate: header.issueDate, grossCents: header.grossCents, currency: header.currency },
    fx: header.fx,
    allocation: {
      lines: lines.map((l) => ({ lineNo: l.lineNo, categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: l.taxCents, text: l.text, source: l.source })),
      updatedAt: lines.reduce<Date | null>((max, l) => (max === null || l.updatedAt > max ? l.updatedAt : max), null),
      updatedBy: lines[0]?.updatedBy ?? null,
    },
    suggestion: suggestion.lines,
    suggestionReason: suggestion.reason,
    suggestionCheck: suggestion.check,
    suggestedPaymentMethod: suggestion.payment,
    booking,
    openCents,
    openDirection,
    payments: paymentViews,
    blockers: bookingBlockers(enabled, row, header, lines),
    reverseBlockers,
    hints,
    skontoSuggestion,
  };
}
