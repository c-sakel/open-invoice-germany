/**
 * Projekt an Rechnung, Dokument, Fahrt oder Aufgabe setzen, auch nach dem Festschreiben, Versand oder Buchen. Erlaubt, weil die
 * Angabe rein intern ist: sie steht nicht auf dem Beleg und ändert weder Betrag noch Buchung. Bei Belegen steht jede Änderung mit
 * altem und neuem Wert im verketteten Änderungsprotokoll. Eingangsbelege laufen über `updateIncomingInvoice`.
 */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockRow } from "@/lib/db-lock";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { NotFoundError } from "@/domain/errors";
import { projectIdSchema } from "@/schemas/project";
import { assertProjectAssignable } from "./manage";
import { recordedChange } from "@/domain/audit/record";

export async function setInvoiceProject(orgId: string, invoiceId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const next = projectIdSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockRow(tx, "Invoice", invoiceId, orgId);
      const row = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, select: { projectId: true } });
      if (!row) throw new NotFoundError("Rechnung nicht gefunden.");
      if (row.projectId === next) return;
      if (next !== null) await assertProjectAssignable(tx, orgId, next);
      await tx.invoice.update({ where: { id: invoiceId }, data: { projectId: next }, select: { id: true } });
      const diff = { from: row.projectId, to: next };
      await appendChangeLog(tx, { orgId, entity: "INVOICE", entityId: invoiceId, action: "PROJECT", actor, at: now, diff });
      await logActivity(tx, { orgId, entityType: "INVOICE", entityId: invoiceId, type: "PROJECT", actor, at: now, data: diff });
    }),
  );
}

/** Angebot, Auftragsbestätigung oder Proforma. */
export async function setQuoteProject(orgId: string, quoteId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const next = projectIdSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockRow(tx, "Quote", quoteId, orgId);
      const row = await tx.quote.findFirst({ where: { id: quoteId, orgId }, select: { projectId: true } });
      if (!row) throw new NotFoundError("Dokument nicht gefunden.");
      if (row.projectId === next) return;
      if (next !== null) await assertProjectAssignable(tx, orgId, next);
      await tx.quote.update({ where: { id: quoteId }, data: { projectId: next }, select: { id: true } });
      const diff = { from: row.projectId, to: next };
      await appendChangeLog(tx, { orgId, entity: "QUOTE", entityId: quoteId, action: "PROJECT", actor, at: now, diff });
      await logActivity(tx, { orgId, entityType: "QUOTE", entityId: quoteId, type: "PROJECT", actor, at: now, data: diff });
    }),
  );
}

/** Fahrt oder Reise; auch eine schon gebuchte, denn der Eigenbeleg bleibt gleich. */
export async function setTravelProject(orgId: string, entryId: string, raw: unknown, actor: string = "system"): Promise<void> {
  const next = projectIdSchema.parse(raw);
  await recordedChange({ orgId, actor, action: "PROJECT" }, { table: "TRAVEL_ENTRY", where: { id: entryId, orgId } }, async (tx) => {
    const row = await tx.travelEntry.findFirst({ where: { id: entryId, orgId }, select: { projectId: true } });
    if (!row) throw new NotFoundError("Eintrag nicht gefunden.");
    if (row.projectId === next) return;
    if (next !== null) await assertProjectAssignable(tx, orgId, next);
    await tx.travelEntry.updateMany({ where: { id: entryId, orgId }, data: { projectId: next } });
  });
}
