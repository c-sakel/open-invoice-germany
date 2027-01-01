/**
 * Einnahmen ohne eigene Rechnung fuer Auswertungen (nur gebuchte, immer EUR): Belege nach Belegdatum und Geldeingaenge nach
 * Zahltag. Korrekturen und zurueckgenommene Zahlungen mindern. Dieselbe Sicht nutzen Umsatz, Zahlungseingang, Finanzuebersicht,
 * Kleinunternehmergrenze, Geldvorschau und die Startseite.
 */
import { dbInternal } from "@/lib/db";
import { INCOME_OPEN_SELECT, openOf } from "./open";
import { countsAsRevenue, incomeSign } from "./types";

export interface IncomeRange {
  gte: Date;
  lt: Date;
}

export interface IncomeDoc {
  id: string;
  type: "INVOICE" | "CREDIT_NOTE";
  taxScheme: string;
  issueDate: Date;
  customerId: string | null;
  customerName: string | null;
  costCenterId: string | null;
  /** Korrekturen negativ. */
  netCents: number;
  taxCents: number;
  grossCents: number;
}

/** `revenueOnly`: nur Umsaetze, keine Ertraege ohne Leistung (Zinsen, echter Zuschuss, Erstattung). */
export async function incomeDocs(orgId: string, issueDate: IncomeRange, opts: { customerId?: string; revenueOnly?: boolean } = {}): Promise<IncomeDoc[]> {
  const rows = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", issueDate, ...(opts.customerId ? { customerId: opts.customerId } : {}) },
    select: { id: true, kind: true, taxScheme: true, issueDate: true, customerId: true, costCenterId: true, customer: { select: { name: true } }, netCents: true, taxCents: true, grossCents: true },
  });
  return rows.flatMap((r): IncomeDoc[] => {
    if (r.issueDate === null || r.taxScheme === null || (opts.revenueOnly && !countsAsRevenue(r.taxScheme))) return [];
    const s = incomeSign(r.kind);
    return [{ id: r.id, type: s < 0 ? "CREDIT_NOTE" : "INVOICE", taxScheme: r.taxScheme, issueDate: r.issueDate, customerId: r.customerId, customerName: r.customer?.name ?? null, costCenterId: r.costCenterId, netCents: s * r.netCents, taxCents: s * r.taxCents, grossCents: s * r.grossCents }];
  });
}

export interface IncomeReceipt {
  incomeId: string;
  /** Geldeingang ohne Skonto; Gegenzeilen negativ. */
  amountCents: number;
  paidAt: Date;
  method: string;
  taxScheme: string;
  issueDate: Date;
  netCents: number;
  taxCents: number;
  grossCents: number;
}

export async function incomeReceipts(orgId: string, paidAt: IncomeRange): Promise<IncomeReceipt[]> {
  const rows = await dbInternal.externalIncomePayment.findMany({
    where: { orgId, paidAt, income: { status: "CONFIRMED" } },
    select: { incomeId: true, amountCents: true, paidAt: true, method: true, reversesPaymentId: true, income: { select: { taxScheme: true, issueDate: true, netCents: true, taxCents: true, grossCents: true } } },
  });
  return rows.flatMap((r) => {
    const { taxScheme, issueDate } = r.income;
    if (taxScheme === null || issueDate === null) return [];
    return [{ ...r.income, taxScheme, issueDate, incomeId: r.incomeId, amountCents: r.reversesPaymentId === null ? r.amountCents : -r.amountCents, paidAt: r.paidAt, method: r.method }];
  });
}

export interface OpenIncome {
  id: string;
  number: string | null;
  partner: string | null;
  issueDate: Date;
  dueDate: Date | null;
  openCents: number;
}

export async function openIncomes(orgId: string, issueDate?: IncomeRange): Promise<OpenIncome[]> {
  const rows = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", kind: { not: "CREDIT_NOTE" }, ...(issueDate ? { issueDate } : {}) },
    select: { id: true, number: true, buyerName: true, description: true, issueDate: true, dueDate: true, ...INCOME_OPEN_SELECT },
    orderBy: { id: "asc" },
  });
  return rows.flatMap((r) => {
    const openCents = openOf(r);
    return r.issueDate === null || openCents <= 0 ? [] : [{ id: r.id, number: r.number, partner: r.buyerName ?? r.description, issueDate: r.issueDate, dueDate: r.dueDate, openCents }];
  });
}
