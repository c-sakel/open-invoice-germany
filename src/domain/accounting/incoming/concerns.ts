/**
 * Auffälligkeiten eines Belegs vor dem Buchen (nur lesend). Ohne Auffälligkeit wird ohne Rückfrage gebucht, sonst nennt die
 * Oberfläche jede und lässt bestätigen; „Sichere buchen“ in der Belegliste überspringt den Beleg. Es ist nur eine Hilfe gegen
 * Versehen: Perioden, Festschreibung, Summen und Kategorien prüfen weiter die Buchungsdienste.
 */
import { ciContains, dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import type { Prisma } from "@/generated/prisma/client";
import { computeLineTax, incomingTaxCode } from "@/domain/accounting/posting/incoming";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { parseManual } from "@/domain/incoming/update";
import { ibanOfPayment, ibanWarning, previousSupplierIban, withManualSupplier } from "@/domain/incoming/payment-check";
import { contradictingSupplier, SUPPLIER_KEY_KINDS, SUPPLIER_KEY_SELECT, supplierKeysOf } from "@/domain/incoming/supplier-keys";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { effectiveHeader, type EffectiveHeader, getIncomingAccounting, INCOMING_DOC_SELECT } from "./read";

export type BookingConcernCode =
  | "DUPLICATE"
  | "NEW_SUPPLIER"
  | "IBAN_CHANGED"
  | "SUGGESTION_UNSURE"
  | "EXTRACTION_UNSURE"
  | "AMOUNT_DIFFERS"
  | "UNUSUAL_AMOUNT"
  | "TAX_CHECK"
  | "EINVOICE_INVALID"
  | "EINVOICE_PENDING"
  | "PAYMENT_LINK"
  | "PAYMENT_FOUND";

export interface BookingConcern {
  code: BookingConcernCode;
  /** Der andere Beleg (DUPLICATE). */
  otherId?: string;
  /** Vergleichsbetrag: erkanntes Brutto (AMOUNT_DIFFERS) bzw. bisher höchstes (UNUSUAL_AMOUNT). */
  amountCents?: number;
  /** Belegwährung des Vergleichsbetrags; fehlt = Euro. */
  currency?: string;
}

/** Ungewöhnlich hoch: mehr als das Doppelte des bisher höchsten Belegs und mindestens 50 EUR darüber. */
const UNUSUAL_FACTOR = 2;
const UNUSUAL_MIN_CENTS = 5_000;
const DUPLICATE_CANDIDATES = 200;

const normNumber = (v: string): string => v.toLowerCase().replace(/\s+/g, "");
export const unusualAmount = (grossCents: number, highestCents: number | null): boolean =>
  highestCents !== null && grossCents > highestCents * UNUSUAL_FACTOR && grossCents - highestCents >= UNUSUAL_MIN_CENTS;

const DUPLICATE_SELECT = { ...INCOMING_DOC_SELECT, ...SUPPLIER_KEY_SELECT, receivedAt: true, validationStatus: true } as const satisfies Prisma.IncomingInvoiceSelect;
type Row = Prisma.IncomingInvoiceGetPayload<{ select: typeof DUPLICATE_SELECT }>;

/** Brutto, wie es auf dem Beleg steht: Zwei Belege in Fremdwährung können verschiedene Kurse haben. */
const printedGross = (h: Pick<EffectiveHeader, "grossCents" | "fx">): number | null => h.fx?.grossCents ?? h.grossCents;
const printedCurrency = (h: Pick<EffectiveHeader, "currency" | "fx">): string | null => h.fx?.currency ?? h.currency;

/**
 * Schon ein Beleg desselben Lieferanten da? Kennen beide ihre Nummer, zählt nur sie; fehlt sie an einem (Quittung,
 * Kleinbetrag), zählen gleiches Datum und gleicher Betrag. Abgelehnte Belege zählen nicht.
 */
async function duplicateOf(orgId: string, row: Row): Promise<string | null> {
  const mine = effectiveHeader(row);
  const keys = supplierKeysOf(row).keys;
  const gross = printedGross(mine);
  if (mine.issueDate === null || gross === null) return null;
  const or: Prisma.IncomingInvoiceWhereInput[] = [{ grossCents: gross }, ...[",", "}"].map((end) => ({ manualJson: ciContains(`"grossCents":${gross}${end}`) }))];
  if (mine.number !== null) or.push({ number: mine.number }, { manualJson: ciContains(`"number":${JSON.stringify(mine.number)}`) });
  const others = await dbInternal.incomingInvoice.findMany({
    where: { orgId, id: { not: row.id }, status: { not: "REJECTED" }, OR: or },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: DUPLICATE_CANDIDATES,
    select: DUPLICATE_SELECT,
  });
  const day = berlinDateKey(mine.issueDate);
  const hit = others.find((o) => {
    const theirs = supplierKeysOf(o).keys;
    if (!SUPPLIER_KEY_KINDS.some((k) => keys[k] !== undefined && keys[k] === theirs[k]) || contradictingSupplier(keys, theirs)) return false;
    const h = effectiveHeader(o);
    if (mine.number !== null && h.number !== null) return normNumber(mine.number) === normNumber(h.number);
    return printedGross(h) === gross && printedCurrency(h) === printedCurrency(mine) && h.issueDate !== null && berlinDateKey(h.issueDate) === day;
  });
  return hit?.id ?? null;
}

/** Abweichende Bankverbindung gegenüber früheren Belegen; auch eine noch nicht bestätigte IBAN von Hand zählt. */
async function ibanChanged(orgId: string, row: Row): Promise<boolean> {
  const current = ibanOfPayment(row.paymentJson) ?? parseManual(row.manualJson)?.iban ?? null;
  if (current === null) return false;
  return ibanWarning(current, await previousSupplierIban(orgId, withManualSupplier(row, row.manualJson)))?.code === "IBAN_CHANGED";
}

export interface ConcernInput {
  /** Kontierung, die gebucht werden soll. */
  lines: readonly AllocationLineInput[];
  /** Wird mit einer Bankzahlung verknüpft. */
  withPayment: boolean;
  /** Angaben von Hand, die noch nicht gespeichert sind (Prüfung vor dem Schreiben). */
  assumeManualJson?: string;
}

/** Auffälligkeiten des Belegs mit dieser Kontierung; leer = ohne Rückfrage buchbar. */
export async function bookingConcerns(orgId: string, id: string, input: ConcernInput, now?: Date): Promise<BookingConcern[]> {
  const hintLines = input.lines.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: computeLineTax(l, incomingTaxCode(l.taxCode)) }));
  const view = await getIncomingAccounting(orgId, id, { hintLines, ...(now ? { now } : {}), ...(input.assumeManualJson === undefined ? {} : { assumeManualJson: input.assumeManualJson }) });
  const stored = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { id, orgId }, select: DUPLICATE_SELECT });
  const row = input.assumeManualJson === undefined ? stored : { ...stored, manualJson: input.assumeManualJson };
  const [duplicate, iban, { merged }] = await Promise.all([duplicateOf(orgId, row), ibanChanged(orgId, row), getIncomingExtractions(orgId, id)]);
  const gross = view.header.grossCents;
  const printed = view.fx?.grossCents ?? gross;
  const fromFile = row.grossCents !== null;
  const read = merged.fields.grossCents?.value;
  const { sure, supplierKnown, highestGrossCents } = view.suggestionCheck;
  const out: BookingConcern[] = [];
  if (duplicate !== null) out.push({ code: "DUPLICATE", otherId: duplicate });
  if (!supplierKnown) out.push({ code: "NEW_SUPPLIER" });
  if (iban) out.push({ code: "IBAN_CHANGED" });
  if (!fromFile && printed !== null && read !== undefined && read !== printed) out.push({ code: "AMOUNT_DIFFERS", amountCents: read, ...(view.fx ? { currency: view.fx.currency } : {}) });
  else if (!fromFile && Object.keys(merged.fields).length > 0 && !merged.plausible) out.push({ code: "EXTRACTION_UNSURE" });
  if (gross !== null && unusualAmount(gross, highestGrossCents)) out.push({ code: "UNUSUAL_AMOUNT", amountCents: highestGrossCents ?? 0 });
  // Eine zuvor gespeicherte Kontierung hat ein Mensch schon einmal gewählt.
  if (!sure && view.allocation.lines.length === 0) out.push({ code: "SUGGESTION_UNSURE" });
  if (view.hints.length > 0) out.push({ code: "TAX_CHECK" });
  if (row.kind !== "OTHER" && row.validationStatus === "INVALID") out.push({ code: "EINVOICE_INVALID" });
  if (row.kind !== "OTHER" && row.validationStatus === "PENDING") out.push({ code: "EINVOICE_PENDING" });
  if (input.withPayment) out.push({ code: "PAYMENT_LINK" });
  return out;
}
