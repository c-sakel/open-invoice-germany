/**
 * Verbindung zum Buchungslauf: Aufgabe anlegen (oder nach Aufhebung wieder oeffnen) und direkt buchen.
 * Ohne eingeschaltete Buchhaltung passiert nichts; der spaetere Aufbau (backfill) bucht nach.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { reverseJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { enqueuePostingWithinTx } from "@/domain/accounting/posting/enqueue";
import { findActiveEntry } from "@/domain/accounting/posting/inputs";
import { processPostingTask } from "@/domain/accounting/posting/runner";

type Tx = Prisma.TransactionClient;
type Origin = "INCOME" | "INCOME_PAYMENT";

export async function queueIncomePostingWithinTx(tx: Tx, orgId: string, origin: Origin, originId: string, actor: string): Promise<void> {
  if (await enqueuePostingWithinTx(tx, { orgId, origin, originId, createdBy: actor })) return;
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true } });
  if (!settings?.enabled) return;
  await tx.postingTask.updateMany({
    where: { orgId, origin, originId },
    data: { status: "PENDING", reasonCode: null, reasonText: null, retryAfter: null, attempts: 0, journalEntryId: null, postedAt: null, bookingDateOverride: null, resolution: null, resolutionNote: null },
  });
}

/** Bucht die Aufgabe sofort (fuer eine direkte Rueckmeldung); wirft nie, Offenes uebernimmt der regelmaessige Lauf. */
export async function runIncomePosting(orgId: string, origin: Origin, originId: string, actor: string, now: Date): Promise<void> {
  const task = await dbInternal.postingTask.findUnique({ where: { orgId_origin_originId: { orgId, origin, originId } }, select: { id: true, status: true } });
  if (task?.status === "PENDING") await processPostingTask(orgId, task.id, { actor, now });
}

/** Storniert die aktive Buchung einer Einnahme (Gegenbuchung im Journal) und nimmt eine offene Aufgabe zurueck. */
export async function cancelIncomePostingWithinTx(tx: Tx, orgId: string, origin: Origin, originId: string, reason: string, actor: string, now: Date): Promise<string | null> {
  const active = await findActiveEntry(tx, orgId, origin, originId);
  const reversal = active === null ? null : (await reverseJournalEntryWithinTx(tx, orgId, active, { actor, now, reason })).id;
  await tx.postingTask.updateMany({
    where: { orgId, origin, originId },
    data: { status: "SKIPPED", reasonCode: "DISMISSED", reasonText: null, retryAfter: null, journalEntryId: null, postedAt: null, resolution: null, resolutionNote: null },
  });
  return reversal;
}
