/**
 * Offene Zeiten abrechnen: ein Rechnungsentwurf je Kunde, je Zeit eine Position. Entwurf und Verknuepfung entstehen in einer
 * Transaktion; `invoiceId` wird nur gesetzt, solange es leer ist, also steht jede Zeit hoechstens auf einer Rechnung.
 *
 * „Entwurf verwerfen“ loescht nur einen Entwurf ohne Nummer, der aus Zeiten entstanden ist und an dem sonst nichts haengt; die
 * Zeiten sind dann wieder offen. Nach einem Storno gibt „Wieder freigeben“ sie frei.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { defaultTaxRate } from "@/lib/editor/constants";
import { effectiveTaxScheme } from "@/lib/small-business";
import { appendChangeLog } from "@/domain/audit";
import { loadDocumentSettings } from "@/domain/document/settings";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { germanDay } from "@/domain/travel/calc";
import { createInvoiceSchema } from "@/schemas";
import { hoursMilli } from "./calc";

export async function billOpenTimes(orgId: string, customerId: string, actor: string, options: { now?: Date } = {}): Promise<{ invoiceId: string; count: number }> {
  const now = options.now ?? new Date();
  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true, defaultTaxScheme: true } });
  if (!org) throw new NotFoundError("Firma nicht gefunden.");
  const settings = await loadDocumentSettings(orgId);
  const taxScheme = effectiveTaxScheme(org);
  const taxRate = taxScheme === "REGULAR" ? defaultTaxRate(settings.taxRates) : 0;

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const entries = await tx.timeEntry.findMany({ where: { orgId, customerId, billable: true, invoiceId: null }, orderBy: [{ day: "asc" }, { createdAt: "asc" }] });
      const first = entries[0];
      const last = entries.at(-1);
      if (!first || !last) throw new ValidationError("Für diesen Kunden gibt es keine offenen Zeiten mehr.");
      const input = createInvoiceSchema.parse({
        customerId,
        taxScheme,
        currency: "EUR",
        ...(first.day === last.day ? { deliveryDate: first.day } : { deliveryStart: first.day, deliveryEnd: last.day }),
        lines: entries.map((e) => ({
          description: `${germanDay(e.day)}: ${e.activity}`,
          quantityMilli: hoursMilli(e.minutes),
          unit: "HUR",
          unitNetPriceCents: e.rateCents,
          taxRate,
        })),
      });
      const invoice = await createDraftInvoiceWithinTx(tx, orgId, input, { actor, now, changeLogExtra: { timeEntries: entries.length } });
      const claimed = await tx.timeEntry.updateMany({ where: { id: { in: entries.map((e) => e.id) }, orgId, invoiceId: null }, data: { invoiceId: invoice.id } });
      if (claimed.count !== entries.length) throw new ValidationError("Eine Zeit wurde inzwischen schon abgerechnet. Bitte die Seite neu laden.");
      return { invoiceId: invoice.id, count: entries.length };
    }, { timeout: 60_000, maxWait: 10_000 }),
  );
}

export async function discardTimeDraft(orgId: string, invoiceId: string, actor: string, options: { now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date();
  return withChangeLogRetry(() =>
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
        tx.documentAttachment.count({ where: ref }),
        tx.emailLog.count({ where: ref }),
      ]);
      if (relations + files + mails + Object.values(others).reduce((s, n) => s + n, 0) > 0) {
        throw new ValidationError("Am Entwurf hängen schon Anhänge oder andere Belege. Bitte zuerst dort entfernen.");
      }
      await tx.documentTag.deleteMany({ where: ref });
      // Zeiten werden durch den Fremdschluessel frei (SetNull); Bedingung noch einmal im Loeschbefehl.
      const gone = await tx.invoice.deleteMany({ where: { id: invoiceId, orgId, status: "DRAFT", number: null } });
      if (gone.count !== 1) throw new ValidationError("Der Entwurf wurde inzwischen geändert. Bitte die Seite neu laden.");
      await appendChangeLog(tx, { orgId, entity: "INVOICE", entityId: invoiceId, action: "DELETE_PRE_FINALIZE", actor, at: now, diff: { grossTotalCents: invoice.grossTotalCents, timeEntries } });
      return timeEntries;
    }),
  );
}

/** Gibt die Zeiten einer stornierten Rechnung wieder frei. */
export async function releaseCancelledTimes(orgId: string, invoiceId: string): Promise<number> {
  const res = await dbInternal.timeEntry.updateMany({ where: { orgId, invoiceId, invoice: { is: { status: "CANCELLED" } } }, data: { invoiceId: null } });
  if (res.count === 0) throw new ValidationError("Nur nach dem Storno der Rechnung lassen sich die Zeiten wieder freigeben.");
  return res.count;
}
