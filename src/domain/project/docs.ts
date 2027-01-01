/** Belege, Fahrten und Dokumente eines Projekts für die Projektseite. Rein lesend, neueste zuerst. */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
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
}
export interface ProjectDocs {
  invoices: ProjectInvoice[];
  quotes: ProjectQuote[];
  receipts: ProjectReceipt[];
  trips: TravelListRow[];
}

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
      return { id: row.id, supplier: r.supplier, fileName: row.originalFileName, day: r.dayKey, netCents: r.grossCents === null ? null : receiptNetCents(r, org?.smallBusiness ?? false), currency: r.currency, status: row.status };
    }),
    trips: trips.map(toTravelRow),
  };
}
