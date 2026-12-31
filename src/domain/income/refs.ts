/**
 * Einnahmen ohne eigene Rechnung hinter Buchungen und Aufgaben: loest Ids von Einnahmen und ihren Zahlungen auf.
 * Fuer Klaerung, Perioden, Voranmeldung, ZM, EÜR, Exporte und den Herkunftslink im Journal (nur Lesen, je Firma).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { INCOME_KIND_SHORT, incomeSign, isIncomeKind } from "./types";

type Tx = Prisma.TransactionClient;

const SELECT = {
  id: true, kind: true, number: true, issueDate: true, deliveryDate: true, deliveryEnd: true, dueDate: true, customerId: true, buyerName: true, buyerVatId: true, grossCents: true,
} as const satisfies Prisma.ExternalIncomeSelect;

export interface IncomeRef {
  /** Id der Einnahme (auch wenn nach einer Zahlung gefragt wurde). */
  id: string;
  origin: "INCOME" | "INCOME_PAYMENT";
  number: string | null;
  /** Nummer, sonst Art der Einnahme. */
  label: string;
  buyerName: string | null;
  buyerVatId: string | null;
  customerId: string | null;
  issueDate: Date;
  deliveryDate: Date | null;
  deliveryEnd: Date | null;
  dueDate: Date | null;
  /** Belegdatum bzw. Zahltag. */
  date: Date;
  /** Bruttobetrag bzw. Betrag der Zahlung; Korrekturen und Gegenzeilen negativ. */
  amountCents: number;
}

type Row = Prisma.ExternalIncomeGetPayload<{ select: typeof SELECT }>;

function refOf(r: Row & { issueDate: Date }, origin: IncomeRef["origin"], date: Date, amountCents: number): IncomeRef {
  return {
    id: r.id, origin, number: r.number, label: r.number ?? (isIncomeKind(r.kind) ? INCOME_KIND_SHORT[r.kind] : "Einnahme"), buyerName: r.buyerName, buyerVatId: r.buyerVatId,
    customerId: r.customerId, issueDate: r.issueDate, deliveryDate: r.deliveryDate, deliveryEnd: r.deliveryEnd, dueDate: r.dueDate, date, amountCents,
  };
}

/** Schluessel = gefragte Id (Einnahme oder Zahlung). Unbekannte und fremde Ids fehlen in der Karte. */
export async function incomeRefs(tx: Tx, orgId: string, ids: Iterable<string>): Promise<Map<string, IncomeRef>> {
  const out = new Map<string, IncomeRef>();
  for (const part of chunkIds([...new Set(ids)])) {
    for (const r of await tx.externalIncome.findMany({ where: { orgId, id: { in: part } }, select: SELECT })) {
      if (r.issueDate !== null) out.set(r.id, refOf({ ...r, issueDate: r.issueDate }, "INCOME", r.issueDate, incomeSign(r.kind) * r.grossCents));
    }
    for (const p of await tx.externalIncomePayment.findMany({ where: { orgId, id: { in: part } }, select: { id: true, paidAt: true, amountCents: true, reversesPaymentId: true, income: { select: SELECT } } })) {
      if (p.income.issueDate !== null) out.set(p.id, refOf({ ...p.income, issueDate: p.income.issueDate }, "INCOME_PAYMENT", p.paidAt, p.reversesPaymentId === null ? p.amountCents : -p.amountCents));
    }
  }
  return out;
}

/** Dasselbe ausserhalb einer Transaktion (Seiten). */
export function loadIncomeRefs(orgId: string, ids: Iterable<string>): Promise<Map<string, IncomeRef>> {
  return incomeRefs(dbInternal, orgId, ids);
}
