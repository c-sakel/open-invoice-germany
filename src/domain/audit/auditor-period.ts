/**
 * Zeitgrenze des Pruefzugangs, durchgesetzt im Proxy fuer jede Anfrage: Listen und Auswertungen werden auf die Pruefungsjahre
 * umgeleitet, ein einzelner Beleg ausserhalb dieser Jahre ist gesperrt.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { auditorLimit } from "@/lib/auth/access-routes";
import { clampAuditorQuery, type AuditorDocument, type AuditorYears } from "@/lib/auth/auditor";
import { INCOMING_EXPORT_SELECT, effectiveHeader } from "@/domain/incoming/export-rows";

/** Datum eines Belegs, das ueber die Zugehoerigkeit zu einem Jahr entscheidet; `null`, wenn es den Beleg nicht gibt. */
async function documentDates(orgId: string, kind: AuditorDocument, id: string): Promise<Date[] | null> {
  const where = { id, orgId };
  switch (kind) {
    case "INVOICE":
      return one((await dbInternal.invoice.findFirst({ where, select: { issueDate: true } }))?.issueDate);
    case "QUOTE":
      return one((await dbInternal.quote.findFirst({ where, select: { issueDate: true } }))?.issueDate);
    case "DELIVERY_NOTE":
      return one((await dbInternal.deliveryNote.findFirst({ where, select: { issueDate: true } }))?.issueDate);
    case "INCOME": {
      const row = await dbInternal.externalIncome.findFirst({ where, select: { issueDate: true, createdAt: true } });
      return one(row?.issueDate ?? row?.createdAt);
    }
    case "INCOMING": {
      const row = await dbInternal.incomingInvoice.findFirst({ where, select: { ...INCOMING_EXPORT_SELECT, bookedEntry: { select: { bookingDate: true } } } });
      if (!row) return null;
      // Ein Beleg gehoert auch zu dem Jahr, in dem er gebucht ist.
      return [effectiveHeader(row).issueDate ?? row.receivedAt, ...(row.bookedEntry ? [row.bookedEntry.bookingDate] : [])];
    }
    case "DUNNING": {
      const row = await dbInternal.dunning.findFirst({ where: { id, invoice: { orgId } }, select: { sentAt: true, invoice: { select: { issueDate: true } } } });
      return row ? [row.sentAt, row.invoice.issueDate] : null;
    }
    case "DATEV": {
      const row = await dbInternal.datevExport.findFirst({ where, select: { fromMonth: true, toMonth: true } });
      return row ? [row.fromMonth, row.toMonth].map((m) => new Date(`${m.slice(0, 4)}-${m.slice(-2)}-15T12:00:00Z`)) : null;
    }
    case "ATTACHMENT": {
      const row = await dbInternal.documentAttachment.findFirst({ where, select: { docType: true, docId: true } });
      const target = row && ATTACHED_TO[row.docType];
      return target ? documentDates(orgId, target, row.docId) : null;
    }
  }
}

/** Anhaenge an Kontakten und Abos haengen an keinem Beleg eines Jahres und bleiben gesperrt. */
const ATTACHED_TO: Readonly<Record<string, AuditorDocument>> = { INVOICE: "INVOICE", QUOTE: "QUOTE", DELIVERY_NOTE: "DELIVERY_NOTE", DUNNING: "DUNNING" };

const one = (d: Date | null | undefined): Date[] | null => (d ? [d] : null);

const ID_BEFORE: Readonly<Record<string, number>> = { api: 2 };

/** Kennung des Belegs in der Adresse: `/rechnungen/<id>` bzw. `/api/invoices/<id>/pdf`. */
export function documentId(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  const raw = parts[ID_BEFORE[parts[0] ?? ""] ?? 1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export type AuditorVerdict = { kind: "ok" } | { kind: "redirect"; query: URLSearchParams } | { kind: "outside" };

/** Nur fuer Anfragen, die die Rechtepruefung schon erlaubt hat (Lesewege der Positivliste und das eigene Konto). */
export async function checkAuditorPeriod(method: string, pathname: string, query: URLSearchParams, years: AuditorYears): Promise<AuditorVerdict> {
  const limit = auditorLimit(method, pathname);
  if (limit === null || limit.by === "none") return { kind: "ok" };
  if (limit.by !== "document") {
    const next = clampAuditorQuery(limit, query, years);
    return next === null ? { kind: "ok" } : { kind: "redirect", query: next };
  }
  const org = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  const dates = org ? await documentDates(org.id, limit.kind, documentId(pathname)) : null;
  // Was es nicht gibt, beantwortet die Seite selbst (nicht gefunden); gesperrt wird nur ein Beleg aus anderen Jahren.
  if (dates === null) return limit.kind === "ATTACHMENT" ? { kind: "outside" } : { kind: "ok" };
  const inside = dates.some((d) => {
    const y = berlinParts(d).year;
    return y >= years.from && y <= years.to;
  });
  return inside ? { kind: "ok" } : { kind: "outside" };
}
