/** Meldungen zu regelmaessigen Ausgaben: Beleg oder Zahlung fehlt (einmal je Termin), Erinnerung an die Kuendigungsfrist. */
import { createNotification } from "@/domain/notifications/create";
import type { NotificationType } from "@/domain/notifications/settings";
import { formatIsoDayDe } from "@/lib/iso-day";
import { expenseTodos, listExpenses, syncExpenses, type OccurrenceState } from "./overview";

const MISSING_TEXT: Partial<Record<OccurrenceState, string>> = { MISSING_RECEIPT: "Beleg fehlt", MISSING_PAYMENT: "Zahlung fehlt", MISSING_BOTH: "Beleg und Zahlung fehlen" };

export async function processExpenses(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  await syncExpenses(orgId, now);
  if (!enabled.has("EXPENSE_MISSING") && !enabled.has("EXPENSE_REMINDER")) return;
  const { missing, reminders } = expenseTodos(await listExpenses(orgId, now));
  const send = async (type: "EXPENSE_MISSING" | "EXPENSE_REMINDER", id: string, title: string, key: string): Promise<void> => {
    const created = await createNotification({ orgId, type, title, link: `/buchhaltung/regelmaessig/${id}`, entityType: "RECURRING_EXPENSE", entityId: id, dedupeKey: `${type}:${id}:${key}`, at: now });
    if (created) byType[type] = (byType[type] ?? 0) + 1;
  };
  if (enabled.has("EXPENSE_MISSING")) {
    for (const { expense, occurrence } of missing) await send("EXPENSE_MISSING", expense.id, `${expense.name}: ${MISSING_TEXT[occurrence.state]} (Termin ${formatIsoDayDe(occurrence.due)})`, `${occurrence.due}:${occurrence.state}`);
  }
  if (enabled.has("EXPENSE_REMINDER")) {
    for (const e of reminders) await send("EXPENSE_REMINDER", e.id, `${e.name}: Kündigungsfrist prüfen`, e.remindOn ?? "");
  }
}
