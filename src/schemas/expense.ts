import { z } from "zod";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { isIsoDay } from "@/lib/iso-day";
import { costCenterIdSchema } from "./cost-center";

export const EXPENSE_INTERVALS = ["MONTHLY", "QUARTERLY", "YEARLY"] as const;
export type ExpenseInterval = (typeof EXPENSE_INTERVALS)[number];
export const EXPENSE_INTERVAL_LABELS: Readonly<Record<ExpenseInterval, string>> = { MONTHLY: "monatlich", QUARTERLY: "vierteljährlich", YEARLY: "jährlich" };

export const EXPENSE_STATUSES = ["ACTIVE", "PAUSED", "ENDED", "DISMISSED"] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

const day = z.string().refine(isIsoDay, "Bitte ein gültiges Datum eingeben.");
const id = z.string().min(1).max(64);

/** Woran der Lieferant erkannt wird: aus einem Beleg oder einer Bankzahlung (`source`), sonst nur der Name. */
export const expenseSourceSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("RECEIPT"), id }).strict(), z.object({ kind: z.literal("PAYMENT"), id }).strict()]);
export type ExpenseSource = z.infer<typeof expenseSourceSchema>;

export const expenseInputSchema = z
  .object({
    name: z.string().trim().min(1, "Bitte einen Namen eingeben.").max(120, "Name: höchstens 120 Zeichen"),
    interval: z.enum(EXPENSE_INTERVALS, "Bitte wählen, wie oft die Ausgabe kommt."),
    amountCents: z.number("Bitte einen Betrag eingeben.").int().min(1, "Bitte einen Betrag über 0 eingeben.").max(MAX_JOURNAL_CENTS, "Der Betrag ist zu hoch."),
    nextDue: day,
    receiptExpected: z.boolean().default(true),
    cancelNote: z.string().trim().max(500, "Notiz: höchstens 500 Zeichen").default(""),
    remindOn: day.nullable().default(null),
    /** Vorschlag fuer die zugehoerigen Belege; ohne Angabe unveraendert. */
    costCenterId: costCenterIdSchema.optional(),
  })
  .strict();
export type ExpenseInput = z.input<typeof expenseInputSchema>;
