/**
 * Offene Zeiten abrechnen: ein Rechnungsentwurf je Kunde oder Projekt, zusammengefasst wie gewaehlt (lines.ts). Entwurf und
 * Verknuepfung entstehen in einer Transaktion; `invoiceId` wird nur gesetzt, solange es leer ist, also steht jede Zeit hoechstens
 * auf einer Rechnung. Gehoeren alle Zeiten zu einem Projekt, gehoert auch die Rechnung dazu.
 *
 * „Entwurf verwerfen“ loescht nur einen Entwurf ohne Nummer, der aus Zeiten entstanden ist und an dem sonst nichts haengt (ausser
 * dem automatisch angehaengten Stundennachweis); die Zeiten sind dann wieder offen. Nach einem Storno gibt „Wieder freigeben“ sie
 * frei.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { describeError } from "@/lib/safe-error";
import { defaultTaxRate } from "@/lib/editor/constants";
import { effectiveTaxScheme } from "@/lib/small-business";
import { addAttachment, removeAttachment } from "@/domain/attachment/manage";
import { appendChangeLog } from "@/domain/audit";
import { loadDocumentSettings } from "@/domain/document/settings";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { createInvoiceSchema } from "@/schemas";
import { timeBillSchema, type TimeBillInput } from "@/schemas/time";
import { billLines } from "./lines";
import { REPORT_ACTOR, timeReportPdf } from "./report";
import { recordChanges, recordedTx } from "@/domain/audit/record";

export interface BilledTimes {
  invoiceId: string;
  count: number;
  /** Nachweis haengt an der Rechnung; `false` auch, wenn das Anhaengen nicht geklappt hat. */
  reportAttached: boolean;
}

/** `selection`: Kunde (alle offenen Zeiten, jede eine Position) oder Auswahl mit Projekt, Gruppierung und Nachweis. */
export async function billOpenTimes(orgId: string, selection: string | TimeBillInput, actor: string, options: { now?: Date } = {}): Promise<BilledTimes> {
  const now = options.now ?? new Date();
  const { customerId, projectId, grouping, to, attachReport } = timeBillSchema.parse(typeof selection === "string" ? { customerId: selection } : selection);
  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true, defaultTaxScheme: true } });
  if (!org) throw new NotFoundError("Firma nicht gefunden.");
  const settings = await loadDocumentSettings(orgId);
  const taxScheme = effectiveTaxScheme(org);
  const taxRate = taxScheme === "REGULAR" ? defaultTaxRate(settings.taxRates) : 0;

  const billed = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const entries = await tx.timeEntry.findMany({
        where: { orgId, customerId, billable: true, invoiceId: null, ...(projectId === undefined ? {} : { projectId }), ...(to === undefined ? {} : { day: { lte: to } }) },
        orderBy: [{ day: "asc" }, { createdAt: "asc" }],
      });
      const first = entries[0];
      const last = entries.at(-1);
      if (!first || !last) throw new ValidationError("Für diesen Kunden gibt es keine offenen Zeiten mehr.");
      const sameProject = entries.every((e) => e.projectId === first.projectId) ? first.projectId : null;
      const input = createInvoiceSchema.parse({
        customerId,
        taxScheme,
        currency: "EUR",
        projectId: sameProject,
        ...(first.day === last.day ? { deliveryDate: first.day } : { deliveryStart: first.day, deliveryEnd: last.day }),
        lines: billLines(entries, grouping).map((l) => ({ description: l.description, quantityMilli: l.quantityMilli, unit: "HUR", unitNetPriceCents: l.rateCents, taxRate })),
      });
      const invoice = await createDraftInvoiceWithinTx(tx, orgId, input, { actor, now, inheritedProjectId: sameProject, changeLogExtra: { timeEntries: entries.length } });
      const ids = entries.map((e) => e.id);
      const claimed = await recordChanges(tx, { orgId, actor, at: now, action: "BILL" }, { table: "TIME_ENTRY", where: { id: { in: ids }, orgId } }, () =>
        tx.timeEntry.updateMany({ where: { id: { in: ids }, orgId, invoiceId: null }, data: { invoiceId: invoice.id } }),
      );
      if (claimed.count !== entries.length) throw new ValidationError("Eine Zeit wurde inzwischen schon abgerechnet. Bitte die Seite neu laden.");
      return { invoiceId: invoice.id, count: entries.length };
    }, { timeout: 60_000, maxWait: 10_000 }),
  );
  return { ...billed, reportAttached: attachReport && (await attachTimeReport(orgId, billed.invoiceId, now)) };
}

/** Haengt den Stundennachweis an den Entwurf. Die Rechnung steht schon: ein Fehler hier macht sie nicht rueckgaengig. */
async function attachTimeReport(orgId: string, invoiceId: string, now: Date): Promise<boolean> {
  try {
    const { pdf, filename } = await timeReportPdf(orgId, { invoiceId }, now);
    await addAttachment(orgId, "INVOICE", invoiceId, { filename, mime: "application/pdf", buffer: pdf }, REPORT_ACTOR);
    return true;
  } catch (e) {
    console.error("Stundennachweis nicht angehaengt:", describeError(e));
    return false;
  }
}

export async function discardTimeDraft(orgId: string, invoiceId: string, actor: string, options: { now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const reports = await dbInternal.documentAttachment.findMany({ where: { orgId, docType: "INVOICE", docId: invoiceId, uploadedBy: REPORT_ACTOR }, select: { id: true } });
  const released = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, orgId },
        select: {
          status: true, number: true, type: true, grossTotalCents: true,
          _count: { select: { timeEntries: true, payments: true, bankMatches: true, archivedDocuments: true, dunnings: true, recurringUsages: true } },
        },
      });
      if (!invoice || invoice._count.timeEntries === 0) throw new NotFoundError("Entwurf nicht gefunden.");
      if (invoice.status !== "DRAFT" || invoice.number !== null || invoice.type !== "INVOICE") throw new ValidationError("Nur ein Entwurf kann verworfen werden. Eine fertige Rechnung bitte stornieren.");
      const { timeEntries, ...others } = invoice._count;
      const ref = { orgId, docType: "INVOICE", docId: invoiceId };
      const [relations, files, mails] = await Promise.all([
        tx.documentRelation.count({ where: { orgId, OR: [{ fromType: "INVOICE", fromId: invoiceId }, { toType: "INVOICE", toId: invoiceId }] } }),
        tx.documentAttachment.count({ where: { ...ref, id: { notIn: reports.map((r) => r.id) } } }),
        tx.emailLog.count({ where: ref }),
      ]);
      if (relations + files + mails + Object.values(others).reduce((s, n) => s + n, 0) > 0) {
        throw new ValidationError("Am Entwurf hängen schon Anhänge oder andere Belege. Bitte zuerst dort entfernen.");
      }
      await tx.documentTag.deleteMany({ where: ref });
      // Zeiten werden durch den Fremdschluessel frei (SetNull); Bedingung noch einmal im Loeschbefehl.
      const freed = (await tx.timeEntry.findMany({ where: { orgId, invoiceId }, select: { id: true } })).map((t) => t.id);
      const gone = await recordChanges(tx, { orgId, actor, at: now, action: "RELEASE" }, { table: "TIME_ENTRY", where: { id: { in: freed }, orgId } }, () =>
        tx.invoice.deleteMany({ where: { id: invoiceId, orgId, status: "DRAFT", number: null } }),
      );
      if (gone.count !== 1) throw new ValidationError("Der Entwurf wurde inzwischen geändert. Bitte die Seite neu laden.");
      await appendChangeLog(tx, { orgId, entity: "INVOICE", entityId: invoiceId, action: "DELETE_PRE_FINALIZE", actor, at: now, diff: { grossTotalCents: invoice.grossTotalCents, timeEntries } });
      return timeEntries;
    }),
  );
  // Erst nach dem Loeschen: wird der Entwurf behalten, bleibt auch der Nachweis.
  for (const r of reports) await removeAttachment(orgId, "INVOICE", invoiceId, r.id, actor);
  return released;
}

/** Gibt die Zeiten einer stornierten Rechnung wieder frei. */
export async function releaseCancelledTimes(orgId: string, invoiceId: string, actor: string = "system"): Promise<number> {
  const res = await recordedTx(orgId, async (tx) => {
    const ids = (await tx.timeEntry.findMany({ where: { orgId, invoiceId }, select: { id: true } })).map((t) => t.id);
    return recordChanges(tx, { orgId, actor, action: "RELEASE" }, { table: "TIME_ENTRY", where: { id: { in: ids }, orgId } }, () =>
      tx.timeEntry.updateMany({ where: { orgId, invoiceId, invoice: { is: { status: "CANCELLED" } } }, data: { invoiceId: null } }),
    );
  });
  if (res.count === 0) throw new ValidationError("Nur nach dem Storno der Rechnung lassen sich die Zeiten wieder freigeben.");
  return res.count;
}
