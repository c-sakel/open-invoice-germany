/**
 * Klaer-Aktionen setzen eine blockierte Buchungsaufgabe zurueck: wieder offen (PENDING), ohne Grund, Wartezeit und
 * Versuchszaehler, optional mit Ausweichdatum (`null` loescht es, ohne Angabe bleibt es). Der naechste Lauf versucht sie
 * sofort. Nur innerhalb einer Transaktion unter Org-Sperre aufrufen; erledigte Aufgaben (POSTED/SKIPPED) bleiben unberuehrt.
 */
import type { Prisma } from "@/generated/prisma/client";

/** true, wenn die Aufgabe (BLOCKED oder PENDING dieser Firma) zurueckgesetzt wurde. */
export async function resetPostingTaskWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  taskId: string,
  opts: { bookingDateOverride?: Date | null } = {},
): Promise<boolean> {
  const res = await tx.postingTask.updateMany({
    where: { id: taskId, orgId, status: { in: ["BLOCKED", "PENDING"] } },
    data: {
      status: "PENDING",
      reasonCode: null,
      reasonText: null,
      retryAfter: null,
      attempts: 0,
      ...(opts.bookingDateOverride !== undefined ? { bookingDateOverride: opts.bookingDateOverride } : {}),
    },
  });
  return res.count > 0;
}

/** Fester Grundtext einer wieder geöffneten Aufgabe, deren von Hand gelöste oder bestätigte Buchung storniert wurde. */
export const REOPENED_AFTER_REVERSAL_TEXT = "Handbuchung storniert, neu von Hand buchen";

/**
 * Storno der Buchung einer von Hand gelösten oder bestätigten Aufgabe: Die Aufgabe wird wieder BLOCKED
 * (`MANUAL_REQUIRED`, fester Text), ohne Buchungsverweis und Lösung, damit der Vorgang unter "Buchungen klären", im
 * Monatsabschluss und in der Zeitnähe wieder erscheint. Nur innerhalb einer Transaktion unter Org-Sperre aufrufen.
 * true, wenn die Aufgabe (POSTED mit dieser Buchung) wieder offen ist.
 */
export async function reopenTaskAfterReversalWithinTx(tx: Prisma.TransactionClient, orgId: string, taskId: string, journalEntryId: string): Promise<boolean> {
  const res = await tx.postingTask.updateMany({
    where: { id: taskId, orgId, status: "POSTED", journalEntryId, resolution: { in: ["MANUAL", "CONFIRMED"] } },
    data: {
      status: "BLOCKED",
      reasonCode: "MANUAL_REQUIRED",
      reasonText: REOPENED_AFTER_REVERSAL_TEXT,
      retryAfter: null,
      attempts: 0,
      journalEntryId: null,
      postedAt: null,
      resolution: null,
      resolutionNote: null,
    },
  });
  return res.count > 0;
}
