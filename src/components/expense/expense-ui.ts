import type { ExpenseOccurrence, ExpenseView } from "@/domain/expense/overview";
import { formatIsoDayDe } from "@/lib/iso-day";

export const STATE_TEXT: Readonly<Record<ExpenseOccurrence["state"], string>> = {
  UPCOMING: "kommt noch",
  WAITING: "wird erwartet",
  DONE: "erledigt",
  SKIPPED: "fällt aus",
  MISSING_RECEIPT: "Beleg fehlt",
  MISSING_PAYMENT: "Zahlung fehlt",
  MISSING_BOTH: "Beleg und Zahlung fehlen",
};

export const statusText = (e: Pick<ExpenseView, "status" | "nextDue">): string =>
  e.status === "PAUSED" ? "pausiert" : e.status === "ENDED" ? "beendet" : e.nextDue ? `nächster Termin ${formatIsoDayDe(e.nextDue)}` : "";
