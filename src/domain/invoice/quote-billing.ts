/**
 * Was ist zu einem Angebot/einer AB bereits berechnet? Gemeinsame Abfragen der Sperren gegen doppelte Abrechnung
 * (Umwandlung, Teil-, Abschlags- und Schlussrechnung, auch ueber Lieferscheine) und der wirksamen Abschlaege
 * (abzueglich ihrer Gutschriften). Immer mit dem Client der schreibenden Transaktion aufrufen, nach der Zeilensperre
 * auf die Quelle.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { computeTaxBreakdown, type TaxBreakdownEntry } from "@/lib/tax";
import { listRelations } from "@/domain/relations";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

/** Festgeschrieben und nicht storniert. */
export const FINALIZED_INVOICE_STATUSES = ["FINALIZED", "SENT", "PARTIALLY_PAID", "PAID"];

const isFinalized = (status: string): boolean => FINALIZED_INVOICE_STATUSES.includes(status);

export interface LinkedInvoice {
  id: string;
  number: string | null;
  status: string;
}

/** Nicht stornierte Rechnungen (auch Entwuerfe) je Art. */
export interface QuoteInvoices {
  converted: LinkedInvoice[];
  partials: LinkedInvoice[];
  downpayments: LinkedInvoice[];
  finals: LinkedInvoice[];
}

/** Belegnummer fuer Fehlermeldungen. */
export function invoiceLabel(i: { number: string | null }): string {
  return i.number ?? "(Entwurf)";
}

export async function activeQuoteInvoices(tx: Tx, orgId: string, quoteId: string): Promise<QuoteInvoices> {
  const relations = await listRelations(orgId, "QUOTE", quoteId, tx);
  const quote = await tx.quote.findFirst({ where: { id: quoteId, orgId }, select: { convertedToInvoiceId: true } });
  const incoming = (type: string): string[] =>
    relations.filter((r) => r.fromType === "INVOICE" && r.toId === quoteId && r.relationType === type).map((r) => r.fromId);
  const converted = relations.filter((r) => r.fromId === quoteId && r.toType === "INVOICE" && r.relationType === "CONVERTED_TO").map((r) => r.toId);
  if (quote?.convertedToInvoiceId) converted.push(quote.convertedToInvoiceId);
  const byKind = { converted, partials: incoming("PARTIAL_OF"), downpayments: incoming("DOWNPAYMENT_OF"), finals: incoming("FINAL_FOR") };

  const ids = [...new Set(Object.values(byKind).flat())];
  const rows = ids.length
    ? await tx.invoice.findMany({ where: { id: { in: ids }, orgId, status: { not: "CANCELLED" } }, select: { id: true, number: true, status: true }, orderBy: { createdAt: "asc" } })
    : [];
  const pick = (wanted: string[]): LinkedInvoice[] => rows.filter((r) => wanted.includes(r.id));
  return { converted: pick(byKind.converted), partials: pick(byKind.partials), downpayments: pick(byKind.downpayments), finals: pick(byKind.finals) };
}

/** Festgeschriebene, nicht stornierte Schlussrechnung oder undefined (ein Entwurf sperrt nicht, er zieht spaeter alles ab). */
export function finalizedFinal(q: Pick<QuoteInvoices, "finals">): LinkedInvoice | undefined {
  return q.finals.find((f) => isFinalized(f.status));
}

export interface DeliveryNoteLineBilling {
  /** Quellposition des Angebots je Lieferscheinposition. */
  quoteLineByNoteLine: Map<string, string>;
  /** Nicht stornierte Teilrechnungen (auch Entwuerfe) aus Lieferscheinen mit mindestens einer dieser Positionen. */
  partials: { id: string; number: string | null; sourceId: string }[];
}

/** Teilrechnungen aus Lieferscheinen, die Positionen dieses Angebots liefern. */
export async function deliveryNotePartials(db: Db, orgId: string, quoteLineIds: readonly string[]): Promise<DeliveryNoteLineBilling> {
  const noteLines = quoteLineIds.length
    ? await db.deliveryNoteLine.findMany({
        where: { sourceLineId: { in: [...quoteLineIds] }, deliveryNote: { orgId } },
        select: { id: true, sourceLineId: true, deliveryNoteId: true },
      })
    : [];
  const noteIds = [...new Set(noteLines.map((l) => l.deliveryNoteId))];
  const partials = noteIds.length
    ? await db.invoice.findMany({
        where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", sourceId: { in: noteIds }, status: { not: "CANCELLED" } },
        select: { id: true, number: true, sourceId: true },
        orderBy: { createdAt: "asc" },
      })
    : [];
  return {
    quoteLineByNoteLine: new Map(noteLines.map((l) => [l.id, l.sourceLineId as string])),
    partials: partials.map((p) => ({ id: p.id, number: p.number, sourceId: p.sourceId as string })),
  };
}

export interface EffectiveRateRow {
  taxRate: number;
  taxCategory: string;
  netCents: number;
  taxCents: number;
  grossCents: number;
}

/** Festgeschriebener Abschlag mit den Betraegen, die nach seinen Teilgutschriften noch gelten. */
export interface EffectiveDownpayment {
  id: string;
  number: string;
  issueDate: Date;
  partialPermille: number | null;
  fxRateMicros: number | null;
  rows: EffectiveRateRow[];
  /** Nummern der abgezogenen Gutschriften. */
  creditNumbers: string[];
}

/**
 * Wirksame Abschlaege einer Quelle: je Steuersatz der ausgewiesene Betrag minus festgeschriebene Gutschriften dazu.
 * Eine Zeile kann negativ sein, wenn aeltere Gutschriften einen Satz ueberziehen; das meldet der Aufrufer. Einzelne
 * Cent, die nur aus der Rundung mehrerer Gutschriften stammen (hoechstens 1 je Gutschrift), werden auf 0 gesetzt.
 * Mit `includeDrafts` zaehlen auch Entwuerfe (deren `number` leer ist).
 */
export async function effectiveDownpayments(db: Db, orgId: string, quoteId: string, opts: { includeDrafts?: boolean } = {}): Promise<EffectiveDownpayment[]> {
  const relations = await db.documentRelation.findMany({
    where: { orgId, relationType: "DOWNPAYMENT_OF", fromType: "INVOICE", toType: "QUOTE", toId: quoteId },
    select: { fromId: true },
  });
  if (relations.length === 0) return [];
  const invoices = await db.invoice.findMany({
    where: { id: { in: relations.map((r) => r.fromId) }, orgId, status: { in: opts.includeDrafts ? [...FINALIZED_INVOICE_STATUSES, "DRAFT"] : FINALIZED_INVOICE_STATUSES } },
    select: { id: true, number: true, issueDate: true, partialPermille: true, fxRateMicros: true, taxBreakdownJson: true },
    orderBy: [{ issueDate: "asc" }, { createdAt: "asc" }],
  });
  const credits = await db.invoice.findMany({
    where: { orgId, type: "CREDIT_NOTE", correctsInvoiceId: { in: invoices.map((i) => i.id) }, status: { notIn: ["DRAFT", "CANCELLED"] } },
    select: { number: true, correctsInvoiceId: true, taxBreakdownJson: true },
    orderBy: { createdAt: "asc" },
  });

  return invoices.map((inv) => {
    const own = credits.filter((c) => c.correctsInvoiceId === inv.id);
    const rows = new Map<string, EffectiveRateRow>();
    // Gutschriften tragen negative Betraege; das Zusammenzaehlen ergibt den verbleibenden Abschlag.
    for (const json of [inv.taxBreakdownJson, ...own.map((c) => c.taxBreakdownJson)]) {
      for (const e of JSON.parse(json) as TaxBreakdownEntry[]) {
        const key = `${e.taxCategory}:${e.taxRate}`;
        const row = rows.get(key) ?? { taxRate: e.taxRate, taxCategory: e.taxCategory, netCents: 0, taxCents: 0, grossCents: 0 };
        row.netCents += e.netCents;
        row.taxCents += e.taxCents;
        rows.set(key, row);
      }
    }
    for (const row of rows.values()) {
      if (row.netCents < 0 && -row.netCents <= own.length) row.netCents = 0;
      if (row.taxCents < 0 && -row.taxCents <= own.length) row.taxCents = 0;
      row.grossCents = row.netCents + row.taxCents;
    }
    return {
      id: inv.id,
      number: inv.number ?? "",
      issueDate: inv.issueDate,
      partialPermille: inv.partialPermille,
      fxRateMicros: inv.fxRateMicros,
      rows: [...rows.values()].filter((r) => r.netCents !== 0 || r.taxCents !== 0),
      creditNumbers: own.map((c) => c.number as string),
    };
  });
}

/** Gesamtleistung eines Angebots nach Beleg-Rabatt/-Aufschlag, je Steuersatz und in Summe. */
export function quoteTotals(quote: {
  documentDiscountPermille: number;
  documentDiscountCents: number;
  documentChargePermille: number;
  documentChargeCents: number;
  lines: readonly { lineType: string; lineNetCents: number; taxRate: number; taxCategory: string }[];
}) {
  return computeTaxBreakdown(
    quote.lines.filter((l) => l.lineType === "ITEM").map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
    { discountPermille: quote.documentDiscountPermille, discountCents: quote.documentDiscountCents, chargePermille: quote.documentChargePermille, chargeCents: quote.documentChargeCents },
  );
}

/**
 * Meldung, wenn Abschlaege zusammen ueber der Gesamtleistung liegen, sonst null. Netto gilt die Grenze exakt; brutto
 * darf jeder Abschlag je Steuersatz 1 Cent darueber liegen, weil jede Rechnung ihre Steuer selbst rundet.
 */
export function downpaymentExcess(totals: ReturnType<typeof quoteTotals>, rows: readonly { netCents: number; grossCents: number }[], count: number): string | null {
  const netCents = rows.reduce((s, r) => s + r.netCents, 0);
  const grossCents = rows.reduce((s, r) => s + r.grossCents, 0);
  if (netCents <= totals.netTotalCents && grossCents <= totals.grossTotalCents + count * totals.breakdown.length) return null;
  return `Die Summe der Abschlaege (${grossCents} Cent, auch nicht festgeschriebene) wuerde die Gesamtleistung (${totals.grossTotalCents} Cent) uebersteigen.`;
}

/**
 * Nicht stornierte Schlussrechnung, in der ein Abschlag verrechnet ist, oder null. Eine vollstaendig gutgeschriebene
 * Schlussrechnung ist wirtschaftlich aufgehoben und nicht mehr stornierbar; sie sperrt ihre Abschlaege nicht dauerhaft.
 */
export async function settlingFinalOf(tx: Tx, downpaymentId: string): Promise<{ number: string | null } | null> {
  const deductions = await tx.finalInvoiceDeduction.findMany({
    where: { downpaymentInvoiceId: downpaymentId, finalInvoice: { status: { not: "CANCELLED" } } },
    select: { finalInvoice: { select: { id: true, number: true, grossTotalCents: true, payableCents: true } } },
  });
  for (const { finalInvoice } of deductions) {
    const credited = await tx.invoice.aggregate({
      where: { correctsInvoiceId: finalInvoice.id, type: "CREDIT_NOTE", status: { notIn: ["DRAFT", "CANCELLED"] } },
      _sum: { grossTotalCents: true },
    });
    if (Math.abs(credited._sum.grossTotalCents ?? 0) < (finalInvoice.payableCents ?? finalInvoice.grossTotalCents)) return finalInvoice;
  }
  return null;
}
