/**
 * Was ist zu einer Rechnung schon gutgeschrieben, und was laesst sich noch zuruecknehmen? Gemeinsame Grundlage von
 * Teilgutschrift, Storno, Storno-Vorschau und Formular.
 *
 * Schlussrechnung und Abschlag haengen zusammen: die Gutschrift zur Schlussrechnung bezieht sich auf die ganze Leistung
 * (Obergrenze Gesamtbrutto), erstattet also auch den verrechneten Abschlag. Was nach der Verrechnung zum Abschlag selbst
 * gutgeschrieben wurde, zaehlt deshalb bei der Schlussrechnung mit und umgekehrt.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { lockRows } from "@/lib/db-lock";
import { isRoundedLine, rateKey, type CreditedState } from "@/lib/pricing/credit";
import { creditAmountCents, creditCapCents, payableBaseCents } from "@/domain/invoice/amounts";
import type { TaxBreakdownEntry } from "@/lib/tax";
import { grossOf } from "@/lib/tax-rate";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const ISSUED_CREDITS = { type: "CREDIT_NOTE", status: { notIn: ["DRAFT", "CANCELLED"] } } satisfies Prisma.InvoiceWhereInput;

const parse = (json: string): TaxBreakdownEntry[] => JSON.parse(json) as TaxBreakdownEntry[];

/** Festgeschriebene Gutschriften zu dieser Rechnung. */
export async function loadCredited(db: Db, invoiceId: string): Promise<CreditedState> {
  const credits = await db.invoice.findMany({
    where: { correctsInvoiceId: invoiceId, ...ISSUED_CREDITS },
    select: { grossTotalCents: true, payableCents: true, taxBreakdownJson: true, lines: { where: { lineType: "ITEM" }, select: { lineNetCents: true, quantityMilli: true, unitNetPriceCents: true, unitNetPriceMilliCents: true, discountPermille: true, discountCents: true } } },
  });
  const netByKey: Record<string, number> = {};
  for (const e of credits.flatMap((c) => parse(c.taxBreakdownJson))) netByKey[rateKey(e)] = (netByKey[rateKey(e)] ?? 0) + Math.abs(e.netCents);
  const lines = credits.flatMap((c) => c.lines);
  return {
    creditCount: credits.length,
    roundedLines: lines.filter((l) => isRoundedLine({ ...l, unitNetPriceCents: Math.abs(l.unitNetPriceCents), unitNetPriceMilliCents: l.unitNetPriceMilliCents === null ? null : Math.abs(l.unitNetPriceMilliCents) })).length,
    lineNetCents: Math.abs(lines.reduce((s, l) => s + l.lineNetCents, 0)),
    amountCents: credits.reduce((s, c) => s + creditAmountCents(c), 0),
    netByKey,
  };
}

/** Wie `loadCredited`, bei einer Schlussrechnung zusaetzlich mit dem, was danach zu ihren Abschlaegen erstattet wurde. */
export async function loadCreditedService(db: Db, invoice: { id: string; type: string }): Promise<CreditedState> {
  const own = await loadCredited(db, invoice.id);
  if (invoice.type !== "FINAL") return own;
  const netByKey = { ...own.netByKey };
  let amountCents = own.amountCents;
  for (const row of await refundedAfterDeduction(db, invoice.id)) {
    netByKey[rateKey(row)] = (netByKey[rateKey(row)] ?? 0) + row.netCents;
    amountCents += row.grossCents;
  }
  return { ...own, amountCents, netByKey };
}

/** Noch gutschreibbar (brutto). */
export function creditableRestCents(invoice: { grossTotalCents: number; roundingCents: number }, credited: CreditedState): number {
  const open = creditCapCents(invoice) - credited.amountCents;
  return open + invoice.roundingCents <= 0 ? 0 : Math.max(0, open);
}

interface RateAmount {
  taxCategory: string;
  taxRate: number;
  netCents: number;
  grossCents: number;
}

/** Je Abzugszeile der Schlussrechnung: was davon nach der Verrechnung ueber den Abschlag selbst erstattet wurde. */
async function refundedAfterDeduction(db: Db, finalId: string): Promise<RateAmount[]> {
  const deductions = await db.finalInvoiceDeduction.findMany({ where: { finalInvoiceId: finalId } });
  const ids = [...new Set(deductions.map((d) => d.downpaymentInvoiceId))];
  if (ids.length === 0) return [];
  const invoices = await db.invoice.findMany({
    where: { OR: [{ id: { in: ids } }, { correctsInvoiceId: { in: ids }, ...ISSUED_CREDITS }] },
    select: { id: true, correctsInvoiceId: true, taxBreakdownJson: true },
  });
  return deductions.map((d) => {
    // Gutschriften tragen negative Betraege: die Summe ist, was vom Abschlag noch gilt.
    const left = invoices
      .filter((i) => i.id === d.downpaymentInvoiceId || i.correctsInvoiceId === d.downpaymentInvoiceId)
      .flatMap((i) => parse(i.taxBreakdownJson))
      .filter((e) => rateKey(e) === rateKey(d));
    const refunded = (deducted: number, remaining: number): number => Math.min(deducted, Math.max(0, deducted - remaining));
    return {
      taxCategory: d.taxCategory,
      taxRate: d.taxRate,
      netCents: refunded(d.netCents, left.reduce((s, e) => s + e.netCents, 0)),
      grossCents: refunded(d.grossCents, left.reduce((s, e) => s + e.netCents + e.taxCents, 0)),
    };
  });
}

interface StornoBasis {
  id: string;
  type: string;
  grossTotalCents: number;
  payableCents: number | null;
  taxBreakdownJson: string;
  finalDeductions: readonly { taxRate: number; taxCategory: string; netCents: number }[];
}

/**
 * Rest einer Rechnung fuer ihr Storno: Zahlbetrag und Netto je Steuersatz abzueglich Abschlagsabzug und Gutschriften.
 * `reduced`: bei einem Abschlag gemindert um das, was Gutschriften zur Schlussrechnung davon schon erstattet haben.
 */
export function stornoRest(
  invoice: StornoBasis,
  credited: CreditedState,
  settlement: Pick<DownpaymentSettlement, "restCents" | "netByKey" | "creditNumbers"> | null = null,
): { targetCents: number; nets: { entry: TaxBreakdownEntry; netCents: number }[]; reduced: boolean } {
  const own = { ...credited.netByKey };
  for (const d of invoice.finalDeductions) own[rateKey(d)] = (own[rateKey(d)] ?? 0) + d.netCents;
  const targetCents = payableBaseCents(invoice) - credited.amountCents;
  const nets = parse(invoice.taxBreakdownJson).map((entry) => ({ entry, netCents: entry.netCents - (own[rateKey(entry)] ?? 0) }));
  const capped = settlement ? nets.map((n) => ({ ...n, netCents: Math.min(n.netCents, settlement.netByKey[rateKey(n.entry)] ?? 0) })) : nets;
  if (!settlement || (targetCents <= settlement.restCents && capped.every((n, i) => n.netCents === nets[i].netCents))) return { targetCents, nets, reduced: false };
  const cappedGross = capped.reduce((s, n) => s + grossOf(Math.max(0, n.netCents), n.entry.taxRate), 0);
  const open = Math.min(targetCents, settlement.restCents);
  // Je Gutschrift und Steuersatz 1 Cent ist nur Rundung und wird mit erstattet, mehr ist zu einem anderen Satz schon zurueck.
  const roundings = credited.creditCount + settlement.creditNumbers.length + nets.length;
  return { targetCents: open <= cappedGross + roundings ? open : cappedGross, nets: capped, reduced: true };
}

/** Einzelne Cent unter 0 stammen nur aus der Rundung mehrerer Gutschriften (Bestand). */
export const isRoundingCent = (netCents: number, credited: CreditedState): boolean => netCents < 0 && -netCents <= credited.creditCount;

export interface DownpaymentSettlement {
  /** Nummer der Schlussrechnung, die den Abschlag abzieht. */
  number: string;
  /**
   * Die Schlussrechnung gilt noch und laesst sich stornieren: erst sie, dann der Abschlag; sonst zoege sie einen
   * erstatteten Abschlag ab.
   */
  cancelFinalFirst: boolean;
  /** Schlussrechnung durch Gutschriften aufgehoben: was diese von der ganzen Leistung noch nicht erstattet haben. */
  restCents: number;
  netByKey: Record<string, number>;
  creditNumbers: string[];
}

/** Sperrt die Schlussrechnungen, die einen Abschlag abziehen (vor `downpaymentSettlement`, nach der Sperre des Abschlags). */
export async function lockSettlingFinals(tx: Tx, orgId: string, downpaymentId: string): Promise<void> {
  const links = await tx.finalInvoiceDeduction.findMany({ where: { downpaymentInvoiceId: downpaymentId }, select: { finalInvoiceId: true } });
  await lockRows(tx, orgId, links.map((l) => ({ table: "Invoice", id: l.finalInvoiceId })));
}

/** Nicht stornierte Schlussrechnung, die diesen Abschlag abzieht, und was daneben noch zu erstatten ist; sonst null. */
export async function downpaymentSettlement(db: Db, downpaymentId: string): Promise<DownpaymentSettlement | null> {
  const final = await db.invoice.findFirst({
    where: { type: "FINAL", status: { not: "CANCELLED" }, finalDeductions: { some: { downpaymentInvoiceId: downpaymentId } } },
    select: { id: true, type: true, number: true, grossTotalCents: true, roundingCents: true, payableCents: true, taxBreakdownJson: true, finalDeductions: true },
    orderBy: { createdAt: "desc" },
  });
  if (!final) return null;
  const own = await loadCredited(db, final.id);
  const credited = await loadCreditedService(db, final);
  const credits = await db.invoice.findMany({ where: { correctsInvoiceId: final.id, ...ISSUED_CREDITS }, select: { number: true }, orderBy: { createdAt: "asc" } });
  return {
    number: final.number ?? "(ohne Nummer)",
    cancelFinalFirst: own.creditCount === 0 || isCancellable(final, own),
    restCents: creditableRestCents(final, credited),
    netByKey: Object.fromEntries(parse(final.taxBreakdownJson).map((e) => [rateKey(e), Math.max(0, e.netCents - (credited.netByKey[rateKey(e)] ?? 0))])),
    creditNumbers: credits.flatMap((c) => c.number ?? []),
  };
}

/** Laesst sich die Schlussrechnung trotz Gutschriften noch stornieren (`cancelInvoice`)? */
function isCancellable(final: StornoBasis, credited: CreditedState): boolean {
  const { targetCents, nets } = stornoRest(final, credited);
  return targetCents > 0 && nets.every((n) => n.netCents >= 0 || isRoundingCent(n.netCents, credited));
}
