/**
 * Kern der Server-Actions der Eingangsseite (Kontierung, Buchen, Storno, Zahlungen): dieselben Domaindienste und
 * Zod-Schemas wie REST/MCP, mit festen Texten fuer die Oberflaeche. Organisation und Akteur kommen vom Aufrufer (Sitzung).
 * Servertexte und Eingabeinhalte werden nie weitergegeben; unbekannte Fehler gehen nur ueber describeError ins Protokoll.
 */
import { z, ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { getIncomingFx, setIncomingFxRate, type IncomingFxView } from "@/domain/accounting/incoming/fx";
import { recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { bookReceiptWithPayment, paymentsForReceipt, type ReceiptPaymentMatch } from "@/domain/accounting/bank/receipt-payment";
import { smallBusinessOn } from "@/domain/accounting/tax-code/small-business";
import { withoutDeduction } from "@/domain/accounting/incoming/suggest-rules";
import { getIncomingAccounting, isAccountingEnabled, loadIncomingCategories, usableIncomingCategory, type IncomingAccountingView, type SuggestedPaymentMethod } from "@/domain/accounting/incoming/read";
import { accountingErrorText } from "@/components/accounting/accounting-ui";
import { IncomingWorkflowError } from "@/domain/incoming/errors";
import { NOT_FOUND_TEXT, PAYMENT_NOT_FOUND_TEXT } from "./incoming-accounting-ui";
import { WORKFLOW_TEXT } from "./workflow-text";
import { firstError } from "@/lib/forms/issue-text";

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

const GENERIC = "Die Aktion ist fehlgeschlagen. Details stehen im Serverprotokoll.";

export const idSchema = z.string("Ungültiger Beleg.").trim().min(1, "Ungültiger Beleg.").max(64, "Ungültiger Beleg.");

export function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) {
    const first = Array.isArray(e.details) && typeof e.details[0] === "string" ? e.details[0] : null;
    return { ok: false, error: e.code === "VALIDATION" && first !== null ? first : accountingErrorText(e.code) };
  }
  if (e instanceof IncomingWorkflowError) return { ok: false, error: WORKFLOW_TEXT[e.code] };
  if (e instanceof NotFoundError) return { ok: false, error: NOT_FOUND_TEXT };
  console.error(`Eingangsbuchung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC };
}

export interface CategoryOptionDto {
  key: string;
  name: string;
  defaultTaxCode: string | null;
}

export interface TaxCodeOptionDto {
  code: string;
  directAmount: boolean;
  /** Satz in Basispunkten (0 = keine Steuer aus dem Netto). */
  rateBasisPoints: number;
  /** Steuer wird nicht aus dem Beleg ausgewiesen (§ 13b, ig. Erwerb): nur Anzeige. */
  selfAssessed: boolean;
}

export interface MoneyAccountDto {
  number: number;
  name: string;
  /** BANK | CASH | PRIVATE_DEPOSIT | null */
  systemKey: string | null;
  /** Direkt nicht waehlbar: BANK = Konto mit IBAN (nur ueber den Bankabgleich), CASHBOOK = Kasse (nur ueber das Kassenbuch). */
  blockedVia?: "BANK" | "CASHBOOK" | null;
}

/** Kurs fuer die Anzeige; `day` = Tag bzw. Monatserster (JJJJ-MM-TT). */
export interface FxRateDto {
  rateMicros: number;
  source: string;
  day: string | null;
}

/** Beleg in Fremdwaehrung: Originalbetrag, vorgeschlagener und gespeicherter Kurs. */
export interface ForeignReceiptDto {
  currency: string;
  grossCents: number;
  proposal: FxRateDto | null;
  current: FxRateDto | null;
}

export interface IncomingPanelDto {
  /** Lesemodell (Daten als ISO-Text, Berliner Tage als JJJJ-MM-TT). */
  view: SerializedAccountingView;
  categories: CategoryOptionDto[];
  taxCodes: TaxCodeOptionDto[];
  moneyAccounts: MoneyAccountDto[];
  /** Heutiger Berliner Tag. */
  today: string;
  /** Woher der Vorschlag stammt; null oder fehlend = nichts Gelerntes verwendet. */
  suggestionReason?: string | null;
  /** Zahlweg wie bei den letzten Belegen dieses Lieferanten (nur Vorschlag). */
  suggestedPaymentMethod?: SuggestedPaymentMethod | null;
  /** Nur bei einem Beleg in Fremdwaehrung mit Betrag und Datum. */
  foreign?: ForeignReceiptDto | null;
}

/** Lesemodell ohne Begründung und Zahlweg (stehen direkt am DTO). */
type AccountingViewCore = Omit<IncomingAccountingView, "suggestionReason" | "suggestedPaymentMethod">;

export type SerializedAccountingView = Omit<AccountingViewCore, "header" | "fx" | "allocation" | "booking" | "payments"> & {
  header: { issueDay: string | null; grossCents: number | null; currency: string | null };
  /** Nur bei Fremdwaehrung mit gespeichertem Kurs: Betrag in der Belegwaehrung und Kurs. */
  fx?: { currency: string; grossCents: number; rateMicros: number } | null;
  allocation: { lines: IncomingAccountingView["allocation"]["lines"] };
  booking: {
    entryId: string;
    seq: number;
    fiscalYear: number;
    mode: "OPEN" | "PAID";
    bookingDay: string;
    bookedAt: string | null;
    bookedBy: string | null;
  } | null;
  payments: {
    id: string;
    amountCents: number;
    skontoCents: number;
    fxDifferenceCents?: number;
    paidDay: string;
    moneyAccountNumber: number;
    reversesPaymentId: string | null;
    active: boolean;
    note: string | null;
  }[];
};

export function serializeAccountingView(v: AccountingViewCore): SerializedAccountingView {
  return {
    ...v,
    header: { issueDay: v.header.issueDate ? berlinDateKey(v.header.issueDate) : null, grossCents: v.header.grossCents, currency: v.header.currency },
    fx: v.fx === null ? null : { currency: v.fx.currency, grossCents: v.fx.grossCents, rateMicros: v.fx.rateMicros },
    allocation: { lines: v.allocation.lines },
    booking: v.booking
      ? {
          entryId: v.booking.entryId,
          seq: v.booking.seq,
          fiscalYear: v.booking.fiscalYear,
          mode: v.booking.mode,
          bookingDay: berlinDateKey(v.booking.bookingDate),
          bookedAt: v.booking.bookedAt ? v.booking.bookedAt.toISOString() : null,
          bookedBy: v.booking.bookedBy,
        }
      : null,
    payments: v.payments.map((p) => ({
      id: p.id,
      amountCents: p.amountCents,
      skontoCents: p.skontoCents,
      fxDifferenceCents: p.fxDifferenceCents,
      paidDay: berlinDateKey(p.paidAt),
      moneyAccountNumber: p.moneyAccountNumber,
      reversesPaymentId: p.reversesPaymentId,
      active: p.active,
      note: p.note,
    })),
  };
}

function foreignDto(v: IncomingFxView | null): ForeignReceiptDto | null {
  if (v === null) return null;
  const rate = (r: { rateMicros: number; source: string; rateDate: Date | null } | null): FxRateDto | null =>
    r === null ? null : { rateMicros: r.rateMicros, source: r.source, day: r.rateDate?.toISOString().slice(0, 10) ?? null };
  return { currency: v.currency, grossCents: v.grossCents, proposal: rate(v.proposal), current: rate(v.current) };
}

export type BookingChoices = Pick<IncomingPanelDto, "categories" | "moneyAccounts">;

/** Kategorien und Geldkonten zur Auswahl; `day` = Belegdatum (Kleinunternehmer-Stand), Standard heute. */
export async function loadBookingChoices(orgId: string, day?: Date): Promise<BookingChoices> {
  const [usable, names, accounts, smallBusiness] = await Promise.all([
    loadIncomingCategories(dbInternal, orgId),
    dbInternal.bookingCategory.findMany({ where: { orgId, archived: false }, orderBy: { name: "asc" }, select: { key: true, name: true, defaultTaxCode: true } }),
    dbInternal.ledgerAccount.findMany({
      where: { orgId, archived: false, OR: [{ kind: "MONEY" }, { systemKey: { in: ["BANK", "CASH", "PRIVATE_DEPOSIT"] } }] },
      orderBy: { number: "asc" },
      select: { number: true, name: true, systemKey: true, iban: true, cashBook: { select: { id: true } } },
    }),
    smallBusinessOn(dbInternal, orgId, day),
  ]);
  const ok = new Set(usable.filter((c) => usableIncomingCategory(c)).map((c) => c.key));
  return {
    categories: names.filter((c) => ok.has(c.key)).map((c) => ({ ...c, defaultTaxCode: smallBusiness ? withoutDeduction(c.defaultTaxCode) : c.defaultTaxCode })),
    // Gleiche Regel wie `assertMoneyAccount`: Die Oberflaeche bietet nichts an, was der Dienst ablehnt.
    moneyAccounts: accounts.map(({ iban, cashBook, ...a }) => ({ ...a, blockedVia: cashBook !== null ? ("CASHBOOK" as const) : iban !== null ? ("BANK" as const) : null })),
  };
}

/** Lesemodell plus Auswahllisten; null, wenn die Buchhaltung nicht eingeschaltet ist (Panel dann nicht anzeigen). */
export async function loadIncomingPanelCore(orgId: string, id: string, opts: { payDay?: string; now?: Date; assumeManualJson?: string } = {}): Promise<IncomingPanelDto | null> {
  // Eine billige Abfrage vorab: bei ausgeschalteter Buchhaltung kein Lesemodell.
  if (!(await isAccountingEnabled(dbInternal, orgId))) return null;
  const { suggestionReason, suggestedPaymentMethod, ...view } = await getIncomingAccounting(orgId, id, opts);
  if (!view.enabled) return null;
  const isForeign = view.fx !== null || (view.header.currency !== null && view.header.currency !== "EUR");
  const [choices, foreign] = await Promise.all([loadBookingChoices(orgId, view.header.issueDate ?? undefined), isForeign ? getIncomingFx(orgId, id, opts) : null]);
  return {
    view: serializeAccountingView(view),
    ...choices,
    taxCodes: TAX_CODE_LIST.filter((t) => t.side === "IN").map((t) => ({ code: t.code, directAmount: t.directAmount, rateBasisPoints: t.rateBasisPoints, selfAssessed: t.counterAccountKey !== null })),
    today: berlinDateKey(opts.now ?? new Date()),
    suggestionReason,
    suggestedPaymentMethod,
    foreign: foreignDto(foreign),
  };
}

export interface SaveAllocationDto {
  lineCount: number;
}

export interface CoreOptions {
  /** Nur fuer Tests; die Actions setzen es nie. */
  now?: Date;
}

export async function saveAllocationCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<SaveAllocationDto>> {
  try {
    const r = await saveIncomingAllocation(orgId, idSchema.parse(id), input, actor, opts);
    return { ok: true, data: { lineCount: r.lines.length } };
  } catch (e) {
    return failure(e, "Kontierung");
  }
}

/** Kurs am Beleg in Fremdwaehrung speichern. */
export async function saveFxRateCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<null>> {
  try {
    await setIncomingFxRate(orgId, idSchema.parse(id), input, actor, opts);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Kurs");
  }
}

export interface BookDto {
  seq: number;
  fiscalYear: number;
}

export async function bookCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<BookDto>> {
  try {
    const r = await bookIncomingInvoice(orgId, idSchema.parse(id), input, actor, opts);
    return { ok: true, data: { seq: r.seq, fiscalYear: r.fiscalYear } };
  } catch (e) {
    return failure(e, "Buchen");
  }
}

/** Ergebnis von „Speichern und buchen“; `saved` = die Kontierung steht, auch wenn das Buchen scheitert. */
export type SaveAndBookResult = { ok: true; data: BookDto } | { ok: false; error: string; saved: boolean };

const SAVED_NOT_BOOKED = "Die Kontierung ist gespeichert, gebucht wurde nichts.";
const SAVED_UNKNOWN = "Die Kontierung ist gespeichert. Bitte die Seite neu laden und nachsehen, ob der Beleg gebucht wurde.";

/**
 * Kontierung speichern und genau diese buchen: zwei Transaktionen nacheinander. Scheitert das Buchen, bleibt die
 * Kontierung stehen und die Meldung sagt es. Doppelte Aufrufe bucht der Dienst nicht (`INCOMING_BOOKED` unter Sperre).
 */
export async function saveAndBookCore(orgId: string, actor: string, id: unknown, allocation: unknown, booking: unknown, opts: CoreOptions = {}): Promise<SaveAndBookResult> {
  let incomingId: string;
  let sha256: string;
  try {
    incomingId = idSchema.parse(id);
    sha256 = (await saveIncomingAllocation(orgId, incomingId, allocation, actor, opts)).sha256;
  } catch (e) {
    return { ...failure(e, "Kontierung"), saved: false };
  }
  try {
    const r = await bookIncomingInvoice(orgId, incomingId, booking, actor, { ...opts, expectedAllocationSha256: sha256 });
    return { ok: true, data: { seq: r.seq, fiscalYear: r.fiscalYear } };
  } catch (e) {
    const { error } = failure(e, "Buchen");
    if (e instanceof AccountingError && e.code === "INCOMING_BOOKED") return { ok: false, error, saved: false };
    // Bei einem unbekannten Fehler (z. B. Verbindungsabbruch) ist offen, ob die Buchung geschrieben wurde.
    return { ok: false, error: `${error} ${e instanceof AccountingError || e instanceof NotFoundError ? SAVED_NOT_BOOKED : SAVED_UNKNOWN}`, saved: true };
  }
}

/** Aus dem Bankabgleich mitgebrachte Zahlung; `problem` sagt, warum sie (noch) nicht zum Beleg passt und was zu tun ist. */
export interface WantedPaymentDto {
  day: string;
  amountCents: number;
  counterpartyName: string | null;
  problem: string;
}

export interface ReceiptPaymentsDto {
  matches: ReceiptPaymentMatch[];
  /** Vorausgewaehlt: die mitgebrachte Zahlung oder der einzige sichere Treffer; sonst entscheidet der Mensch. */
  preselected: string | null;
  wanted: WantedPaymentDto | null;
}

function wantedProblem(tx: { status: string; restCents: number; day: string }, view: SerializedAccountingView): string {
  const { header, booking } = view;
  if (tx.restCents <= 0 || (tx.status !== "OPEN" && tx.status !== "PARTIAL")) return "Die Zahlung ist inzwischen zugeordnet.";
  if (booking !== null && (view.openCents ?? 0) <= 0) return "Dieser Beleg ist schon als bezahlt gebucht. Die Zahlung gehört vermutlich zu einem anderen Beleg.";
  if (header.currency !== null && header.currency !== "EUR") return "Bitte zuerst den Wechselkurs übernehmen, dann wird sie hier angeboten.";
  if (header.grossCents === null) return "Bitte zuerst Betrag und Datum des Belegs speichern, dann wird sie hier angeboten.";
  if (header.issueDay !== null && header.issueDay > tx.day) return "Das Belegdatum liegt nach der Zahlung. Bitte das Datum prüfen.";
  if (tx.restCents !== (view.openCents ?? header.grossCents)) {
    const way = booking === null ? "Sonst den Beleg als „Noch nicht bezahlt“ buchen und die Zahlung danach im Bankabgleich zuordnen." : "Sonst die Zahlung im Bankabgleich diesem Beleg zuordnen und den Betrag dort anpassen.";
    return `Der Betrag passt nicht zum Beleg. Falscher Beleg? Dann den richtigen hochladen. ${way}`;
  }
  return "Sie passt nicht zu diesem Beleg (Richtung oder Währung).";
}

/** Passende Bankzahlungen zum Beleg; `wantedId` = Zahlung aus dem Bankabgleich (Adresse der Seite, ungeprueft). */
export async function loadReceiptPaymentsCore(orgId: string, view: SerializedAccountingView, wantedId?: string, assumeManualJson?: string): Promise<ReceiptPaymentsDto> {
  const open = view.booking === null || (view.booking.mode === "OPEN" && (view.openCents ?? 0) > 0);
  const wanted = wantedId === undefined || wantedId === "" || wantedId.length > 64 ? undefined : wantedId;
  const matches = open ? await paymentsForReceipt(orgId, view.id, wanted, assumeManualJson) : [];
  const strong = matches.filter((m) => m.strong);
  const plain: ReceiptPaymentsDto = { matches, preselected: strong.length === 1 ? strong[0]!.transactionId : null, wanted: null };
  if (wanted === undefined) return plain;
  if (matches.some((m) => m.transactionId === wanted)) return { ...plain, preselected: wanted };
  const tx = await dbInternal.bankTransaction.findFirst({
    where: { orgId, id: wanted },
    select: { status: true, bookingDate: true, amountCents: true, allocatedCents: true, counterpartyName: true },
  });
  const restCents = tx === null ? 0 : tx.amountCents - tx.allocatedCents;
  // Beleg fertig und Zahlung zugeordnet: Der Weg ist zu Ende, es gibt nichts mehr zu sagen.
  if (tx === null || (!open && restCents <= 0)) return plain;
  const day = tx.bookingDate.toISOString().slice(0, 10);
  // Wer mit einer bestimmten Zahlung kommt, soll nicht versehentlich eine andere verknuepfen.
  return { matches, preselected: null, wanted: { day, amountCents: restCents || tx.amountCents, counterpartyName: tx.counterpartyName, problem: wantedProblem({ status: tx.status, restCents, day }, view) } };
}

const NOTHING_BOOKED = "Es wurde nichts gebucht und nichts verknüpft.";
const PAYMENT_UNKNOWN = "Bitte die Seite neu laden und nachsehen, ob Beleg und Zahlung gebucht wurden.";

/** Beleg und Bankzahlung in einem Schritt (eine Transaktion): entweder ist beides gebucht oder nichts. */
export async function bookWithPaymentCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<BookDto>> {
  try {
    const r = await bookReceiptWithPayment(orgId, idSchema.parse(id), input, actor, { createdBy: "user", ...opts });
    return { ok: true, data: { seq: r.seq, fiscalYear: r.fiscalYear } };
  } catch (e) {
    const { error } = failure(e, "Buchen mit Zahlung");
    const known = e instanceof AccountingError || e instanceof NotFoundError || e instanceof ZodError;
    return { ok: false, error: `${error} ${known ? NOTHING_BOOKED : PAYMENT_UNKNOWN}` };
  }
}

export interface ReverseDto {
  seq: number;
  fiscalYear: number;
  shifted: boolean;
}

export async function reverseBookingCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<ReverseDto>> {
  try {
    const r = await reverseIncomingBooking(orgId, idSchema.parse(id), input, actor, opts);
    return { ok: true, data: { seq: r.seq, fiscalYear: r.fiscalYear, shifted: r.shifted } };
  } catch (e) {
    return failure(e, "Storno");
  }
}

export interface PaymentDto {
  openCents: number;
  replayed: boolean;
}

export async function recordPaymentCore(orgId: string, actor: string, id: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<PaymentDto>> {
  try {
    const r = await recordIncomingPayment(orgId, idSchema.parse(id), input, actor, opts);
    return { ok: true, data: { openCents: r.openCents, replayed: r.replayed } };
  } catch (e) {
    return failure(e, "Zahlung");
  }
}

const paymentIdSchema = z.string("Ungültige Zahlung.").trim().min(1, "Ungültige Zahlung.").max(64, "Ungültige Zahlung.");

/** Storno einer Zahlung; die Zahlung muss zu diesem Beleg und dieser Firma gehoeren. */
export async function reversePaymentCore(orgId: string, actor: string, id: unknown, paymentId: unknown, input: unknown, opts: CoreOptions = {}): Promise<UiResult<ReverseDto>> {
  try {
    const incomingId = idSchema.parse(id);
    const pid = paymentIdSchema.parse(paymentId);
    const own = await dbInternal.incomingPayment.findFirst({ where: { id: pid, orgId, incomingInvoiceId: incomingId }, select: { id: true } });
    if (!own) return { ok: false, error: PAYMENT_NOT_FOUND_TEXT };
    const r = await reverseIncomingPayment(orgId, pid, input, actor, opts);
    return { ok: true, data: { seq: r.seq, fiscalYear: r.fiscalYear, shifted: r.shifted } };
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false, error: PAYMENT_NOT_FOUND_TEXT };
    return failure(e, "Zahlungsstorno");
  }
}
