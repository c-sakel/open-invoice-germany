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
