/**
 * Kostenstelle einer Rechnung oder Einnahme setzen, auch nach dem Festschreiben bzw. Buchen. Erlaubt, weil die Angabe rein
 * intern ist: sie steht nicht auf dem PDF, nicht in der E-Rechnung und ändert weder Betrag noch Buchung. Jede Änderung steht
 * mit altem und neuem Wert im verketteten Änderungsprotokoll. Eingangsbelege laufen über `updateIncomingInvoice`.
 */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockRow } from "@/lib/db-lock";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { NotFoundError } from "@/domain/errors";
import { INCOME_ENTITY } from "@/domain/income/types";
import { costCenterIdSchema } from "@/schemas/cost-center";
import { assertAssignable } from "./manage";

export async function setInvoiceCostCenter(orgId: string, invoiceId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const next = costCenterIdSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockRow(tx, "Invoice", invoiceId, orgId);
      const row = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, select: { costCenterId: true } });
      if (!row) throw new NotFoundError("Rechnung nicht gefunden.");
      if (row.costCenterId === next) return;
      if (next !== null) await assertAssignable(tx, orgId, next);
      await tx.invoice.update({ where: { id: invoiceId }, data: { costCenterId: next }, select: { id: true } });
      const diff = { from: row.costCenterId, to: next };
      await appendChangeLog(tx, { orgId, entity: "INVOICE", entityId: invoiceId, action: "COST_CENTER", actor, at: now, diff });
      await logActivity(tx, { orgId, entityType: "INVOICE", entityId: invoiceId, type: "COST_CENTER", actor, at: now, data: diff });
    }),
  );
}

export async function setIncomeCostCenter(orgId: string, incomeId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const next = costCenterIdSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockRow(tx, "ExternalIncome", incomeId, orgId);
      const row = await tx.externalIncome.findFirst({ where: { id: incomeId, orgId }, select: { costCenterId: true } });
      if (!row) throw new NotFoundError("Einnahme nicht gefunden.");
      if (row.costCenterId === next) return;
      if (next !== null) await assertAssignable(tx, orgId, next);
      await tx.externalIncome.update({ where: { id: incomeId }, data: { costCenterId: next }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: incomeId, action: "COST_CENTER", actor, at: now, diff: { from: row.costCenterId, to: next } });
    }),
  );
}
