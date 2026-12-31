/**
 * Zod-Schemas der Eingangsseite (Kontierung, Buchen, Zahlungen, Gegenbuchung). Geld nur als Integer-Cent
 * (int4-Grenze wie das Journal); Fehlermeldungen ohne Eingabeinhalt.
 */
import { z } from "zod";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { MAX_RATE_MICROS } from "@/domain/fx/decimal";
import { TAX_CODE_LIST, type TaxCodeValue } from "@/domain/accounting/tax-code/codes";

const CENTS_MESSAGE = "Betrag: ganze Cent von 0 bis 21474836,47 EUR";
const cents = z.number(CENTS_MESSAGE).int(CENTS_MESSAGE).min(0, CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, CENTS_MESSAGE);

const ISO_DAY_MESSAGE = "Datum: Tag im Format JJJJ-MM-TT";
const isoDay = z
  .string(ISO_DAY_MESSAGE)
  .regex(/^\d{4}-\d{2}-\d{2}$/, ISO_DAY_MESSAGE)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, ISO_DAY_MESSAGE);

const INCOMING_TAX_CODES = TAX_CODE_LIST.filter((t) => t.side === "IN").map((t) => t.code);
const TAX_CODE_MESSAGE = "Steuerschlüssel: ungültig für Eingangsrechnungen";
const incomingTaxCode = z
  .string(TAX_CODE_MESSAGE)
  .refine((v) => (INCOMING_TAX_CODES as readonly string[]).includes(v), TAX_CODE_MESSAGE)
  .transform((v) => v as TaxCodeValue);

const accountNumber = z
  .number("Konto: ganze Zahl von 1 bis 99999999")
  .int("Konto: ganze Zahl von 1 bis 99999999")
  .min(1, "Konto: ganze Zahl von 1 bis 99999999")
  .max(99_999_999, "Konto: ganze Zahl von 1 bis 99999999");

export const INCOMING_BOOKING_MODES = ["OPEN", "PAID"] as const;
export type IncomingBookingMode = (typeof INCOMING_BOOKING_MODES)[number];

export const allocationLineSchema = z.object({
  categoryKey: z.string("Kategorie: 1 bis 60 Zeichen").trim().min(1, "Kategorie: 1 bis 60 Zeichen").max(60, "Kategorie: 1 bis 60 Zeichen"),
  netCents: cents,
  taxCode: incomingTaxCode,
  taxCents: cents.optional(),
  text: z.string("Text: höchstens 200 Zeichen").trim().max(200, "Text: höchstens 200 Zeichen").optional(),
});
export type AllocationLineInput = z.infer<typeof allocationLineSchema>;

export const allocationSaveSchema = z.object({
  lines: z.array(allocationLineSchema).min(1, "Mindestens 1 Zeile").max(50, "Höchstens 50 Zeilen"),
});
export type AllocationSaveInput = z.infer<typeof allocationSaveSchema>;

export const incomingBookSchema = z
  .object({
    mode: z.enum(INCOMING_BOOKING_MODES),
    moneyAccountNumber: accountNumber.optional(),
    bookingDate: isoDay.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "PAID" && v.moneyAccountNumber === undefined) {
      ctx.addIssue({ code: "custom", path: ["moneyAccountNumber"], message: "Geldkonto: bei Buchung als bezahlt Pflicht" });
    }
  });
export type IncomingBookInput = z.infer<typeof incomingBookSchema>;

const RATE_MESSAGE = "Kurs: Fremdwährung je Euro, größer als 0 und höchstens 2000";
/** Kurs eines Belegs in Fremdwährung: Einheiten der Fremdwährung je EUR in Micros (1,0840 = 1084000); ohne Angabe gilt der Vorschlag, null entfernt ihn. */
export const incomingFxRateSchema = z.object({
  rateMicros: z.number(RATE_MESSAGE).int(RATE_MESSAGE).min(1, RATE_MESSAGE).max(MAX_RATE_MICROS, RATE_MESSAGE).nullable().optional(),
});

/** Beleg in Fremdwährung: Mit dieser Zahlung ist er vollständig bezahlt, der Unterschied wird als Kursdifferenz gebucht. */
export const fxSettled = z.boolean("Kursdifferenz: ja oder nein").optional();

const IDEMPOTENCY_MESSAGE = "Idempotenz-Id: UUID";

export const incomingPaymentSchema = z
  .object({
    amountCents: cents,
    skontoCents: cents.default(0),
    fxSettled,
    paidAt: isoDay,
    moneyAccountNumber: accountNumber,
    note: z.string("Notiz: höchstens 200 Zeichen").trim().max(200, "Notiz: höchstens 200 Zeichen").optional(),
    /** Vom Aufrufer erzeugte UUID (Dialog, Idempotency-Key): gleiche Daten -> bisheriges Ergebnis, andere -> IDEMPOTENCY_CONFLICT. */
    idempotencyKey: z
      .uuid(IDEMPOTENCY_MESSAGE)
      .transform((v) => v.toLowerCase())
      .optional(),
  })
  .refine((v) => v.amountCents + v.skontoCents > 0, { path: ["amountCents"], message: "Betrag plus Skonto muss größer als 0 sein" });
export type IncomingPaymentInput = z.infer<typeof incomingPaymentSchema>;

const REASON_MESSAGE = "Begründung: 10 bis 500 Zeichen";
export const reverseReasonSchema = z.object({
  reason: z.string(REASON_MESSAGE).trim().min(10, REASON_MESSAGE).max(500, REASON_MESSAGE),
});
export type ReverseReasonInput = z.infer<typeof reverseReasonSchema>;
