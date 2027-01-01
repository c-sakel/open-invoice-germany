/**
 * Eingaben der Einnahmen ohne eigene Rechnung (Maske, REST). Geld nur als Integer-Cent in Euro;
 * Fehlermeldungen ohne Eingabeinhalt.
 */
import { z } from "zod";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { INCOME_KINDS, INCOME_PAYMENT_METHODS, INCOME_TAX_SCHEMES } from "@/domain/income/types";
import { MAX_INCOMING_REST_BODY_BYTES } from "@/domain/incoming/limits";
import { OSS_KINDS } from "@/domain/oss/classify";
import { isValidIsoDay } from "@/schemas/incoming";
import { costCenterIdSchema } from "./cost-center";

const AMOUNT = "Betrag: von 0,00 bis 21.474.836,47 EUR";
const cents = z.number(AMOUNT).int(AMOUNT).min(0, AMOUNT).max(MAX_JOURNAL_CENTS, AMOUNT);
const positive = z.number(AMOUNT).int(AMOUNT).min(1, "Der Betrag muss größer als 0 sein.").max(MAX_JOURNAL_CENTS, AMOUNT);
const isoDay = z.string("Bitte ein Datum angeben.").refine(isValidIsoDay, "Bitte ein gültiges Datum angeben.");
const id = z.string().trim().min(1).max(64);
const text = (max: number) => z.string().trim().max(max, `Höchstens ${max} Zeichen.`).transform((v) => (v === "" ? null : v));

export const incomeLineSchema = z
  .object({
    /** Steuersatz in Prozent (19, 7, 0). */
    taxRate: z.number("Steuersatz fehlt.").min(0).max(100).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Steuersatz: höchstens zwei Nachkommastellen."),
    netCents: cents,
    taxCents: cents,
  })
  .strict();
export type IncomeLineInput = z.infer<typeof incomeLineSchema>;

export const incomeSaveSchema = z
  .object({
    kind: z.enum(INCOME_KINDS, "Art der Einnahme: ungültig."),
    number: text(100).nullable().default(null),
    issueDate: isoDay.nullable().default(null),
    deliveryDate: isoDay.nullable().default(null),
    deliveryEnd: isoDay.nullable().default(null),
    dueDate: isoDay.nullable().default(null),
    customerId: id.nullable().default(null),
    buyerName: text(200).nullable().default(null),
    buyerVatId: text(30).nullable().default(null),
    /** Land des Kaeufers (ISO, zwei Buchstaben); noetig fuer den One-Stop-Shop. */
    buyerCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Land: zwei Buchstaben, z. B. AT.").nullable().default(null),
    /** Umsatz mit der Steuer des Kaeuferlands (One-Stop-Shop): Ware oder Dienstleistung; null = deutsche Regeln. */
    ossKind: z.enum(OSS_KINDS, "One-Stop-Shop: GOODS oder SERVICE.").nullable().default(null),
    taxScheme: z.enum(INCOME_TAX_SCHEMES, "Steuerfall: ungültig.").nullable().default(null),
    lines: z.array(incomeLineSchema).max(5, "Höchstens 5 Steuersätze.").default([]),
    description: text(500).nullable().default(null),
    note: text(2_000).nullable().default(null),
    /** Nur bei Korrektur: die gebuchte Einnahme, die korrigiert wird. */
    correctsId: id.nullable().default(null),
    /** Ohne Angabe bleibt die Kostenstelle, wie sie ist. */
    costCenterId: costCenterIdSchema.optional(),
  })
  .strict();
export type IncomeSaveInput = z.input<typeof incomeSaveSchema>;
export type IncomeSaveData = z.output<typeof incomeSaveSchema>;

export const incomeConfirmSchema = z
  .object({
    /** Moegliche Dublette gesehen und trotzdem buchen. */
    acknowledgeDuplicate: z.boolean().default(false),
  })
  .strict();

const IDEMPOTENCY = "Idempotenz-Schlüssel: 8 bis 100 Zeichen (A-Z a-z 0-9 _ . : -)";
export const incomePaymentSchema = z
  .object({
    amountCents: positive,
    skontoCents: cents.default(0),
    paidAt: isoDay,
    method: z.enum(INCOME_PAYMENT_METHODS, "Zahlungsart: ungültig.").default("TRANSFER"),
    note: text(500).nullable().default(null),
    idempotencyKey: z.string(IDEMPOTENCY).regex(/^[A-Za-z0-9_.:-]{8,100}$/, IDEMPOTENCY).optional(),
  })
  .strict();
export type IncomePaymentInput = z.input<typeof incomePaymentSchema>;

const REASON = "Begründung: 10 bis 300 Zeichen";
export const incomeReasonSchema = z.object({ reason: z.string(REASON).trim().min(10, REASON).max(300, REASON) }).strict();

export const INCOME_LIST_FILTERS = ["all", "draft", "open", "overdue", "paid", "discarded"] as const;
export type IncomeListFilter = (typeof INCOME_LIST_FILTERS)[number];
export const INCOME_PAGE_SIZE = 25;

/** REST: Rechnung als Base64 hochladen. */
export const incomeUploadSchema = z
  .object({
    contentBase64: z.string().min(1).max(MAX_INCOMING_REST_BODY_BYTES),
    fileName: z.string().trim().min(1).max(200),
  })
  .strict();

export const incomeDiscardSchema = z.object({ discarded: z.boolean("discarded: true oder false.") }).strict();
