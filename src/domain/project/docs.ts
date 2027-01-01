/** Belege, Fahrten und Dokumente eines Projekts für die Projektseite. Rein lesend, neueste zuerst. */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { germanDay } from "@/domain/travel/calc";
import { readReceipt, RECEIPT_SELECT, receiptNetCents } from "@/domain/reporting/receipts";
import { signedRevenueShareCents } from "@/domain/reporting/revenue";
import { toTravelRow, TRAVEL_SELECT, type TravelListRow } from "@/domain/travel/entries";

export interface ProjectInvoice {
  id: string;
  number: string | null;
  type: string;
  status: string;
  day: string;
  netCents: number;
  currency: string;
}
export interface ProjectQuote {
  id: string;
  kind: string;
  number: string | null;
  status: string;
  day: string;
  netCents: number;
  currency: string;
}
export interface ProjectReceipt {
  id: string;
  supplier: string | null;
  fileName: string;
  day: string | null;
  netCents: number | null;
  currency: string | null;
  status: string;
  booked: boolean;
}
export interface ProjectDocs {
  invoices: ProjectInvoice[];
  quotes: ProjectQuote[];
  receipts: ProjectReceipt[];
  trips: TravelListRow[];
}

export const QUOTE_KIND_LABEL: Record<string, string> = { ANGEBOT: "Angebot", AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung", PROFORMA: "Proforma" };
/** Mehr Zeilen zeigt die Projektseite je Abschnitt nicht; die Listen filtern nach dem Projekt. */
export const PROJECT_DOC_LIMIT = 100;

export async function projectDocs(orgId: string, projectId: string): Promise<ProjectDocs> {
  const where = { orgId, projectId };
  const [org, invoices, quotes, receipts, trips] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    dbInternal.invoice.findMany({
      where,
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
      take: PROJECT_DOC_LIMIT,
      select: { id: true, number: true, type: true, status: true, issueDate: true, currency: true, netTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true },
    }),
    dbInternal.quote.findMany({ where, orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }], take: PROJECT_DOC_LIMIT, select: { id: true, kind: true, number: true, status: true, issueDate: true, currency: true, netTotalCents: true } }),
    dbInternal.incomingInvoice.findMany({ where, orderBy: [{ issueDate: { sort: "desc", nulls: "first" } }, { receivedAt: "desc" }], take: PROJECT_DOC_LIMIT, select: RECEIPT_SELECT }),
    dbInternal.travelEntry.findMany({ where, orderBy: [{ endDay: "desc" }, { createdAt: "desc" }], take: PROJECT_DOC_LIMIT, select: TRAVEL_SELECT }),
  ]);
  return {
    invoices: invoices.map((i) => ({ id: i.id, number: i.number, type: i.type, status: i.status, day: berlinDateKey(i.issueDate), netCents: signedRevenueShareCents(i), currency: i.currency })),
    quotes: quotes.map((q) => ({ id: q.id, kind: q.kind, number: q.number, status: q.status, day: berlinDateKey(q.issueDate), netCents: q.netTotalCents, currency: q.currency })),
    receipts: receipts.map((row) => {
      const r = readReceipt(row);
      return { id: row.id, supplier: r.supplier, fileName: row.originalFileName, day: r.dayKey, netCents: r.grossCents === null ? null : receiptNetCents(r, org?.smallBusiness ?? false), currency: r.currency, status: row.status, booked: row.bookedEntryId !== null };
    }),
    trips: trips.map(toTravelRow),
  };
}

/** Zuordnen von der Projektseite aus: neueste Rechnungen, Dokumente und Belege ohne Projekt. */
export interface AssignableDoc {
  id: string;
  title: string;
  /** Kunde oder Dateiname, Tag. */
  detail: string;
  amount: string;
}
export interface AssignableDocs {
  INVOICE: AssignableDoc[];
  QUOTE: AssignableDoc[];
  RECEIPT: AssignableDoc[];
}
export const ASSIGNABLE_LIMIT = 100;

export async function assignableDocs(orgId: string, customerId: string | null): Promise<AssignableDocs> {
  const where = { orgId, projectId: null };
  const own = customerId === null ? where : { ...where, customerId };
  const select = { id: true, number: true, issueDate: true, currency: true, grossTotalCents: true, customer: { select: { name: true } } } as const;
  const [invoices, quotes, receipts] = await Promise.all([
    dbInternal.invoice.findMany({ where: own, orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }], take: ASSIGNABLE_LIMIT, select }),
    dbInternal.quote.findMany({ where: own, orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }], take: ASSIGNABLE_LIMIT, select: { ...select, kind: true } }),
    dbInternal.incomingInvoice.findMany({ where: { ...where, status: { not: "REJECTED" } }, orderBy: { receivedAt: "desc" }, take: ASSIGNABLE_LIMIT, select: RECEIPT_SELECT }),
  ]);
  const detail = (...parts: (string | null)[]): string => parts.filter(Boolean).join(" · ");
  return {
    INVOICE: invoices.map((i) => ({ id: i.id, title: i.number ?? "Entwurf", detail: detail(i.customer.name, germanDay(berlinDateKey(i.issueDate))), amount: formatCents(i.grossTotalCents, i.currency) })),
    QUOTE: quotes.map((q) => ({ id: q.id, title: `${QUOTE_KIND_LABEL[q.kind] ?? "Dokument"} ${q.number ?? "(Entwurf)"}`, detail: detail(q.customer.name, germanDay(berlinDateKey(q.issueDate))), amount: formatCents(q.grossTotalCents, q.currency) })),
    RECEIPT: receipts.map((row) => {
      const r = readReceipt(row);
      return { id: row.id, title: r.supplier ?? row.originalFileName, detail: detail(r.supplier === null ? null : row.originalFileName, r.dayKey && germanDay(r.dayKey)), amount: r.grossCents === null ? "" : formatCents(r.grossCents, r.currency ?? "EUR") };
    }),
  };
}
