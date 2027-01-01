/**
 * Zod-Schemas des Buchhaltungskerns (Einrichtung, Geschaeftsjahre, Journal-Abfrage, Buchungslauf).
 * Geld nur als Integer-Cent; Fehlermeldungen ohne Eingabeinhalt.
 */
import { z } from "zod";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";

export const ACCOUNTING_CHARTS = ["SKR03", "SKR04"] as const;
export const ACCOUNTING_TAXATIONS = ["SOLL", "IST"] as const;
export const FISCAL_COMPLETENESS = ["COMPLETE", "PARTIAL"] as const;
export const VAT_PERIODS = ["MONTH", "QUARTER", "NONE"] as const;
export const CREDITOR_MODES = ["COLLECTIVE", "PERSONAL"] as const;
export const LEDGER_KINDS = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE", "TAX", "PRIVATE", "MONEY"] as const;
export const CATEGORY_DIRECTIONS = ["INCOME", "EXPENSE", "PRIVATE", "TRANSFER", "TAX", "ASSET", "WITHDRAWAL"] as const;
export const JOURNAL_ORIGINS = [
  "INVOICE",
  "PAYMENT",
  "INCOME",
  "INCOME_PAYMENT",
  "TAX_TRANSFER",
  "IMPORT",
  "INCOMING",
  "INCOMING_PAYMENT",
  "BANK",
  "CASH",
  "ASSET",
  "MANUAL",
] as const;
export const JOURNAL_SIDES = ["D", "C"] as const;
export const POSTING_TASK_ORIGINS = ["INVOICE", "PAYMENT", "INCOME", "INCOME_PAYMENT"] as const;
export const POSTING_TASK_STATUSES = ["PENDING", "POSTED", "BLOCKED", "SKIPPED"] as const;
export const JOURNAL_EXPORT_KINDS = ["LEGACY", "JOURNAL"] as const;

export type AccountingChart = (typeof ACCOUNTING_CHARTS)[number];
export type AccountingTaxation = (typeof ACCOUNTING_TAXATIONS)[number];
export type FiscalCompleteness = (typeof FISCAL_COMPLETENESS)[number];
export type VatPeriod = (typeof VAT_PERIODS)[number];
export type CreditorMode = (typeof CREDITOR_MODES)[number];
export type LedgerKind = (typeof LEDGER_KINDS)[number];
export type CategoryDirection = (typeof CATEGORY_DIRECTIONS)[number];
export type JournalOrigin = (typeof JOURNAL_ORIGINS)[number];
export type JournalSide = (typeof JOURNAL_SIDES)[number];
export type PostingTaskStatus = (typeof POSTING_TASK_STATUSES)[number];

const YEAR_MESSAGE = "Jahr: ganze Zahl von 2000 bis 2999";
const yearSchema = z.number(YEAR_MESSAGE).int(YEAR_MESSAGE).min(2000, YEAR_MESSAGE).max(2999, YEAR_MESSAGE);

const ISO_DAY_MESSAGE = "Datum: Tag im Format JJJJ-MM-TT";
const isoDay = z
  .string(ISO_DAY_MESSAGE)
  .regex(/^\d{4}-\d{2}-\d{2}$/, ISO_DAY_MESSAGE)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, ISO_DAY_MESSAGE);

const ACCOUNT_MESSAGE = "Konto: ganze Zahl von 1 bis 99999999";
const accountNumber = z.number(ACCOUNT_MESSAGE).int(ACCOUNT_MESSAGE).min(1, ACCOUNT_MESSAGE).max(99_999_999, ACCOUNT_MESSAGE);

const CENTS_MESSAGE = "Betrag: ganze Cent von 0 bis 21474836,47 EUR";
const cents = z.number(CENTS_MESSAGE).int(CENTS_MESSAGE).min(0, CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, CENTS_MESSAGE);

const accountName = z.string("Kontobezeichnung: 1 bis 60 Zeichen").trim().min(1, "Kontobezeichnung: 1 bis 60 Zeichen").max(60, "Kontobezeichnung: 1 bis 60 Zeichen");

const fiscalYearInputSchema = z.object({
  year: yearSchema,
  taxation: z.enum(ACCOUNTING_TAXATIONS),
  completeness: z.enum(FISCAL_COMPLETENESS),
});

/**
 * Fehlendes Konto, das der Bediener nennt: Nummer und Bezeichnung immer; `systemKey` bindet es an ein Systemkonto der Vorlage
 * (Nummer dort nicht belegt), `kind` nur fuer eigene Konten ohne Schluessel (sonst aus Vorlage bzw. DATEV-Zuordnung).
 */
const missingAccountSchema = z.object({
  systemKey: z.string().trim().min(1).max(60).optional(),
  number: accountNumber,
  name: accountName,
  kind: z.enum(LEDGER_KINDS).optional(),
});

const openingBalanceSchema = z.object({
  accountNumber,
  cents,
  side: z.enum(JOURNAL_SIDES),
});

export const accountingSetupSchema = z.object({
  chart: z.enum(ACCOUNTING_CHARTS),
  bookkeepingStart: isoDay,
  years: z.array(fiscalYearInputSchema).min(1, "Mindestens ein Geschäftsjahr angeben").max(10, "Höchstens 10 Geschäftsjahre"),
  vatPeriod: z.enum(VAT_PERIODS),
  permanentExtension: z.boolean(),
  creditorMode: z.enum(CREDITOR_MODES),
  missingAccounts: z.array(missingAccountSchema).max(50, "Höchstens 50 Konten").default([]),
  openingBalances: z.array(openingBalanceSchema).max(20, "Höchstens 20 Eröffnungssalden").default([]),
});
export type AccountingSetupInput = z.infer<typeof accountingSetupSchema>;

/** Buchfuehrungsbeginn nach der Einrichtung aendern (nur vor der ersten Buchung). */
export const bookkeepingStartSchema = z.object({ bookkeepingStart: isoDay });

export const fiscalYearCreateSchema = fiscalYearInputSchema;
export type FiscalYearCreateInput = z.infer<typeof fiscalYearCreateSchema>;

export const fiscalYearCompleteSchema = z.object({
  reason: z.string("Begründung: 10 bis 500 Zeichen").trim().min(10, "Begründung: 10 bis 500 Zeichen").max(500, "Begründung: 10 bis 500 Zeichen"),
});
export type FiscalYearCompleteInput = z.infer<typeof fiscalYearCompleteSchema>;

export const journalListQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2999).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  origin: z.enum(JOURNAL_ORIGINS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).max(200).optional(),
});
export type JournalListQuery = z.infer<typeof journalListQuerySchema>;

export const postingRunSchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type PostingRunInput = z.infer<typeof postingRunSchema>;

const REASON_MESSAGE = "Begründung: 10 bis 500 Zeichen";
const reasonSchema = z.string(REASON_MESSAGE).trim().min(10, REASON_MESSAGE).max(500, REASON_MESSAGE);
const TEXT_MESSAGE = "Buchungstext: 1 bis 200 Zeichen";
const entryTextSchema = z.string(TEXT_MESSAGE).trim().min(1, TEXT_MESSAGE).max(200, TEXT_MESSAGE);
const IDEMPOTENCY_MESSAGE = "Idempotenz-Schlüssel: 8 bis 100 Zeichen aus A-Z a-z 0-9 _ . : -";
const idempotencyKeySchema = z.string(IDEMPOTENCY_MESSAGE).regex(/^[A-Za-z0-9_.:-]{8,100}$/, IDEMPOTENCY_MESSAGE);
const TAX_CODE_MESSAGE = "Steuerschlüssel: unbekannt";
const taxCodeSchema = z.string(TAX_CODE_MESSAGE).refine((v) => TAX_CODE_LIST.some((t) => t.code === v), TAX_CODE_MESSAGE);
const positiveCents = cents.min(1, "Betrag: mindestens 1 Cent");

const manualEntryBase = {
  date: isoDay,
  text: entryTextSchema,
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
};

/** Handbuchung: je Kategorie (Netto/Steuer ergibt sich aus dem Schluessel) oder als Kontenpaar ohne Steuer. */
export const manualEntrySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("CATEGORY"),
    categoryKey: z.string("Kategorie: 1 bis 60 Zeichen").trim().min(1, "Kategorie: 1 bis 60 Zeichen").max(60, "Kategorie: 1 bis 60 Zeichen"),
    flow: z.enum(["IN", "OUT"]),
    grossCents: positiveCents,
    taxCode: taxCodeSchema.optional(),
    moneyAccountNumber: accountNumber,
    ...manualEntryBase,
  }),
  z.object({
    mode: z.literal("ACCOUNTS"),
    debitAccount: accountNumber,
    creditAccount: accountNumber,
    amountCents: positiveCents,
    ...manualEntryBase,
  }),
]);
export type ManualEntryInput = z.infer<typeof manualEntrySchema>;

export const periodCloseSchema = z.object({ year: yearSchema, month: z.number("Monat: 1 bis 12").int("Monat: 1 bis 12").min(1, "Monat: 1 bis 12").max(12, "Monat: 1 bis 12") });
export type PeriodCloseInput = z.infer<typeof periodCloseSchema>;

/** Vergangene Monate von selbst abschliessen. */
export const autoCloseSchema = z.object({ enabled: z.boolean() }).strict();

export const periodReopenSchema = periodCloseSchema.extend({ reason: reasonSchema, supplement: z.boolean() });
export type PeriodReopenInput = z.infer<typeof periodReopenSchema>;

const taskResolveLineSchema = z.object({
  accountNumber,
  side: z.enum(JOURNAL_SIDES),
  amountCents: positiveCents,
  taxCode: taxCodeSchema.optional(),
  vatBaseCents: z.number("Bemessungsgrundlage: ganze Cent").int("Bemessungsgrundlage: ganze Cent")
    .min(-MAX_JOURNAL_CENTS, CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, CENTS_MESSAGE).optional(),
});

export const taskResolveSchema = z.object({
  reason: reasonSchema,
  lines: z.array(taskResolveLineSchema).min(2, "Mindestens 2 Zeilen").max(50, "Höchstens 50 Zeilen"),
});
export type TaskResolveInput = z.infer<typeof taskResolveSchema>;

export const taskDismissSchema = z.object({ reason: reasonSchema });
export type TaskDismissInput = z.infer<typeof taskDismissSchema>;
