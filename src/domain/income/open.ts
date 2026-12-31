/** Offener Betrag einer Einnahme (rein): Brutto minus gebuchte Korrekturen minus aktive Zahlungen samt Skonto. */
import type { Prisma } from "@/generated/prisma/client";

/** Aktive Zahlung: keine Gegenzeile und nicht zurueckgenommen. */
export const ACTIVE_INCOME_PAYMENT = { reversesPaymentId: null, reversedBy: { is: null } } as const satisfies Prisma.ExternalIncomePaymentWhereInput;

export const INCOME_OPEN_SELECT = {
  kind: true,
  status: true,
  grossCents: true,
  payments: { where: ACTIVE_INCOME_PAYMENT, select: { amountCents: true, skontoCents: true } },
  corrections: { where: { status: "CONFIRMED" }, select: { grossCents: true } },
} as const satisfies Prisma.ExternalIncomeSelect;

export type IncomeOpenRow = Prisma.ExternalIncomeGetPayload<{ select: typeof INCOME_OPEN_SELECT }>;

export function settledOf(row: IncomeOpenRow): number {
  return row.payments.reduce((s, p) => s + p.amountCents + p.skontoCents, 0);
}

export function openOf(row: IncomeOpenRow): number {
  if (row.status !== "CONFIRMED" || row.kind === "CREDIT_NOTE") return 0;
  return row.grossCents - row.corrections.reduce((s, c) => s + c.grossCents, 0) - settledOf(row);
}
