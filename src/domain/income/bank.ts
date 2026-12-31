/** Einnahme und Bankumsatz: Geldeingang als Zahlung uebernehmen und Zahlungen beider Herkuenfte zuruecknehmen. */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { incomeReasonSchema } from "@/schemas/income";
import type { PaymentCreatedBy } from "@/domain/invoice/payment";
import { getIncome } from "./read";
import { reverseIncomePayment } from "./payment";

/** Ordnet der Einnahme den freien Rest des Umsatzes zu, hoechstens den offenen Betrag. */
export async function payIncomeFromBank(orgId: string, incomeId: string, transactionId: string, actor: string, opts: { createdBy: PaymentCreatedBy; now?: Date }): Promise<{ paymentId: string }> {
  const income = await getIncome(orgId, incomeId);
  const t = await dbInternal.bankTransaction.findFirst({ where: { id: transactionId, orgId }, select: { amountCents: true, allocatedCents: true } });
  if (!t) throw new NotFoundError("Bankumsatz nicht gefunden.");
  const amountCents = Math.min(t.amountCents - t.allocatedCents, income.openCents);
  const r = await assignBankTransaction(orgId, transactionId, { expectedAllocatedCents: t.allocatedCents, idempotencyKey: randomUUID(), assignments: [{ target: "INCOME_PAYMENT", incomeId, amountCents }] }, actor, opts);
  return { paymentId: r.assignments[0]!.id };
}

/** Zahlung zuruecknehmen, gleich ob von Hand erfasst oder aus dem Bankabgleich (dort wird der Umsatz wieder offen). */
export async function takeBackIncomePayment(orgId: string, incomeId: string, paymentId: string, raw: unknown, actor: string, opts: { now?: Date } = {}): Promise<void> {
  const { reason } = incomeReasonSchema.parse(raw);
  const a = await dbInternal.bankAssignment.findFirst({ where: { orgId, incomeId, incomePaymentId: paymentId, kind: "ASSIGN" }, select: { id: true, transactionId: true } });
  if (a === null) {
    await reverseIncomePayment(orgId, incomeId, paymentId, { reason }, actor, opts);
    return;
  }
  await undoBankAssignment(orgId, a.transactionId, { assignmentId: a.id, reason, idempotencyKey: randomUUID() }, actor, opts);
}
