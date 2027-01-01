/**
 * Zod-Schemas fuer Bankzuordnung, Regeln, Kassenbuch und Belegverknuepfung. Geld nur als Integer-Cent
 * (int4-Grenze wie das Journal); Fehlermeldungen ohne Eingabeinhalt.
 */
import { z } from "zod";
import { MAX_JOURNAL_CENTS, AUTO_BOOK_HARD_MAX_CENTS } from "@/domain/accounting/constants";
import { TAX_CODE_LIST, type TaxCodeValue } from "@/domain/accounting/tax-code/codes";
import { allocationSaveSchema, fxSettled } from "@/schemas/accounting-incoming";
import { isValidIban, normalizeIban } from "@/lib/iban";

const CENTS_MESSAGE = "Betrag: ganze Cent von 0 bis 21474836,47 EUR";
const cents = z.number(CENTS_MESSAGE).int(CENTS_MESSAGE).min(0, CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, CENTS_MESSAGE);
const POSITIVE_MESSAGE = "Betrag: ganze Cent von 1 bis 21474836,47 EUR";
const positiveCents = z.number(POSITIVE_MESSAGE).int(POSITIVE_MESSAGE).min(1, POSITIVE_MESSAGE).max(MAX_JOURNAL_CENTS, POSITIVE_MESSAGE);

const ISO_DAY_MESSAGE = "Datum: Tag im Format JJJJ-MM-TT";
const isoDay = z
  .string(ISO_DAY_MESSAGE)
  .regex(/^\d{4}-\d{2}-\d{2}$/, ISO_DAY_MESSAGE)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, ISO_DAY_MESSAGE);

const TAX_CODE_MESSAGE = "Steuerschlüssel: ungültig";
const KNOWN_TAX_CODES: readonly string[] = TAX_CODE_LIST.map((t) => t.code);
const taxCode = z
  .string(TAX_CODE_MESSAGE)
  .refine((v) => KNOWN_TAX_CODES.includes(v), TAX_CODE_MESSAGE)
  .transform((v) => v as TaxCodeValue);

const ID_MESSAGE = "Kennung: 1 bis 64 Zeichen";
const id = z.string(ID_MESSAGE).trim().min(1, ID_MESSAGE).max(64, ID_MESSAGE);
const CATEGORY_MESSAGE = "Kategorie: 1 bis 60 Zeichen";
const categoryKey = z.string(CATEGORY_MESSAGE).trim().min(1, CATEGORY_MESSAGE).max(60, CATEGORY_MESSAGE);

const IDEMPOTENCY_MESSAGE = "Idempotenz-Schlüssel: 8 bis 100 Zeichen (A-Z a-z 0-9 _ . : -)";
export const bankIdempotencyKey = z.string(IDEMPOTENCY_MESSAGE).regex(/^[A-Za-z0-9_.:-]{8,100}$/, IDEMPOTENCY_MESSAGE);

const TEXT_MESSAGE = "Text: höchstens 200 Zeichen";
const optionalText = z.string(TEXT_MESSAGE).trim().max(200, TEXT_MESSAGE).optional();

const REASON_MESSAGE = "Begründung: 10 bis 500 Zeichen";
const reason = z.string(REASON_MESSAGE).trim().min(10, REASON_MESSAGE).max(500, REASON_MESSAGE);

/** IBAN (MOD 97) normalisiert oder null (Zuordnung entfernen). */
export const ledgerIbanSchema = z
  .string("IBAN: ungültig")
  .nullable()
  .transform((v) => (v === null ? null : normalizeIban(v)))
  .refine((v) => v === null || isValidIban(v), "IBAN: ungültig");

const incomingPaymentLine = z.object({
  target: z.literal("INCOMING_PAYMENT"),
  incomingInvoiceId: id,
  amountCents: positiveCents,
  skontoCents: cents.default(0),
  fxSettled,
});
const incomingPaidLine = z.object({
  target: z.literal("INCOMING_PAID"),
  incomingInvoiceId: id,
  amountCents: positiveCents,
  fxSettled,
});
const categoryLine = z.object({
  target: z.literal("CATEGORY"),
  categoryKey,
  taxCode: taxCode.optional(),
  amountCents: positiveCents,
  counterpartTransactionId: id.optional(),
  ruleId: id.optional(),
});
const cashLine = z.object({
  target: z.literal("CASH"),
  cashBookId: id,
  amountCents: positiveCents,
});

/** Geldeingang zu einer Einnahme ohne eigene Rechnung. */
const incomePaymentLine = z.object({
  target: z.literal("INCOME_PAYMENT"),
  incomeId: id,
  amountCents: positiveCents,
  skontoCents: cents.default(0),
});

export const bankAssignmentLineSchema = z.discriminatedUnion("target", [incomingPaymentLine, incomingPaidLine, categoryLine, cashLine, incomePaymentLine]);
export type BankAssignmentLineInput = z.infer<typeof bankAssignmentLineSchema>;

export const bankAssignSchema = z.object({
  expectedAllocatedCents: cents,
  idempotencyKey: bankIdempotencyKey,
  assignments: z.array(bankAssignmentLineSchema).min(1, "Mindestens 1 Zuordnung").max(20, "Höchstens 20 Zuordnungen"),
  text: optionalText,
});
export type BankAssignInput = z.infer<typeof bankAssignSchema>;

/** Beleg und Bankzahlung in einem Schritt (Belegseite); `allocation` = Kontierung aus dem Formular (ungebuchter Beleg). */
export const receiptPaymentSchema = z.object({
  transactionId: id,
  amountCents: positiveCents,
  skontoCents: cents,
  fxSettled,
  expectedAllocatedCents: cents,
  idempotencyKey: bankIdempotencyKey,
  allocation: allocationSaveSchema.optional(),
});
export type ReceiptPaymentInput = z.infer<typeof receiptPaymentSchema>;

/** Angezeigte Vorschlaege uebernehmen (hoechstens eine Seite); `onlySure` = Sammeluebernahme. */
export const acceptProposalsSchema = z.object({
  items: z
    .array(z.object({ transactionId: id, fingerprint: z.string("Vorschlag: ungültig").regex(/^[0-9a-f]{64}$/, "Vorschlag: ungültig") }))
    .min(1, "Bitte mindestens eine Zahlung auswählen.")
    .max(50, "Höchstens 50 Zahlungen auf einmal."),
  onlySure: z.boolean().default(false),
});

/** Rueckweg direkt nach dem Annehmen: die Zuordnungen, die die Annahme gemeldet hat. */
export const undoAcceptedSchema = z.object({
  items: z
    .array(z.object({ transactionId: id, matchIds: z.array(id).max(20), assignmentIds: z.array(id).max(20) }))
    .min(1, "Bitte mindestens eine Zahlung auswählen.")
    .max(50, "Höchstens 50 Zahlungen auf einmal."),
});

export const bankUndoAssignmentSchema = z.object({
  assignmentId: id,
  reason,
  idempotencyKey: bankIdempotencyKey,
});
export type BankUndoAssignmentInput = z.infer<typeof bankUndoAssignmentSchema>;

const ruleDirection = z.enum(["CRDT", "DBIT"], "Richtung: CRDT oder DBIT");

const ruleIban = z.string("IBAN: ungültig").transform(normalizeIban).refine(isValidIban, "IBAN: ungültig");
const optionalRuleIban = ruleIban.optional();
const ruleName = z.string("Name: 1 bis 80 Zeichen").trim().min(1, "Name: 1 bis 80 Zeichen").max(80, "Name: 1 bis 80 Zeichen");
const rulePriority = z.number("Priorität: 1 bis 1000").int("Priorität: 1 bis 1000").min(1, "Priorität: 1 bis 1000").max(1000, "Priorität: 1 bis 1000");
const ruleText = z.string("Text: 2 bis 100 Zeichen").trim().min(2, "Text: 2 bis 100 Zeichen").max(100, "Text: 2 bis 100 Zeichen");
const ruleEnabled = z.boolean("Aktiv: ja oder nein");

export const RULE_CONDITION_MESSAGE = "Regel: mindestens eine Bedingung angeben";
export const RULE_SPAN_MESSAGE = "Betragsspanne: Minimum darf das Maximum nicht überschreiten";

export const bankRuleSchema = z
  .object({
    name: ruleName,
    priority: rulePriority.default(100),
    direction: ruleDirection.optional(),
    accountIban: optionalRuleIban,
    counterpartyIban: optionalRuleIban,
    textContains: ruleText.optional(),
    amountMinCents: cents.optional(),
    amountMaxCents: cents.optional(),
    categoryKey,
    taxCode: taxCode.optional(),
    /** Regel aktiv (trifft); inaktive Regeln bleiben gespeichert, treffen aber nie. Autobuchung schaltet nur die Oberfläche. */
    enabled: ruleEnabled.default(true),
    /** Idempotenz-Schlüssel (REST/MCP Pflicht): Regel-Id serverseitig je Firma abgeleitet, Wiederholung = Replay. */
    idempotencyKey: bankIdempotencyKey.optional(),
  })
  .superRefine((v, ctx) => {
    const hasCondition =
      v.direction !== undefined ||
      v.accountIban !== undefined ||
      v.counterpartyIban !== undefined ||
      v.textContains !== undefined ||
      v.amountMinCents !== undefined ||
      v.amountMaxCents !== undefined;
    if (!hasCondition) ctx.addIssue({ code: "custom", path: ["name"], message: RULE_CONDITION_MESSAGE });
    if (v.amountMinCents !== undefined && v.amountMaxCents !== undefined && v.amountMinCents > v.amountMaxCents) {
      ctx.addIssue({ code: "custom", path: ["amountMinCents"], message: RULE_SPAN_MESSAGE });
    }
  });
export type BankRuleInput = z.infer<typeof bankRuleSchema>;

/**
 * Regel ändern (PATCH): fehlendes Feld = unverändert, `null` = Bedingung entfernen. Die IBAN-Bedingungen sind nicht
 * zurücklesbar (Gegenkonto nur als HMAC, eigene IBAN maskiert) und bleiben daher ohne Angabe bestehen. Bedingung und
 * Betragsspanne prüft der Dienst nach dem Zusammenführen.
 */
export const bankRuleUpdateSchema = z.object({
  name: ruleName.optional(),
  priority: rulePriority.optional(),
  direction: ruleDirection.nullable().optional(),
  accountIban: ruleIban.nullable().optional(),
  counterpartyIban: ruleIban.nullable().optional(),
  textContains: ruleText.nullable().optional(),
  amountMinCents: cents.nullable().optional(),
  amountMaxCents: cents.nullable().optional(),
  categoryKey: categoryKey.optional(),
  taxCode: taxCode.nullable().optional(),
  enabled: ruleEnabled.optional(),
  /** Idempotenz-Schlüssel (REST/MCP Pflicht): gleiche Änderung erneut = Replay, andere Änderung = Konflikt. */
  idempotencyKey: bankIdempotencyKey.optional(),
});
export type BankRuleUpdateInput = z.infer<typeof bankRuleUpdateSchema>;

const AUTOBOOK_MAX_MESSAGE = `Obergrenze: ganze Cent von 1 bis ${AUTO_BOOK_HARD_MAX_CENTS}`;
export const bankRuleAutoBookSchema = z
  .object({
    enabled: z.boolean("Autobuchung: ja oder nein"),
    maxCents: z.number(AUTOBOOK_MAX_MESSAGE).int(AUTOBOOK_MAX_MESSAGE).min(1, AUTOBOOK_MAX_MESSAGE).max(AUTO_BOOK_HARD_MAX_CENTS, AUTOBOOK_MAX_MESSAGE).optional(),
    confirm: z.literal(true, "Bestätigung erforderlich"),
  })
  .superRefine((v, ctx) => {
    if (v.enabled && v.maxCents === undefined) ctx.addIssue({ code: "custom", path: ["maxCents"], message: AUTOBOOK_MAX_MESSAGE });
  });
export type BankRuleAutoBookInput = z.infer<typeof bankRuleAutoBookSchema>;

export const cashBookSchema = z.object({
  name: z.string("Name: 1 bis 60 Zeichen").trim().min(1, "Name: 1 bis 60 Zeichen").max(60, "Name: 1 bis 60 Zeichen"),
  /** Optionale Kontonummer eines vorhandenen Geldkontos; ohne Angabe gilt das Kassenkonto der Buchungsregeln (fehlt es: CASH_ACCOUNT_MISMATCH). */
  accountNumber: z
    .number("Konto: ganze Zahl von 1 bis 99999999")
    .int("Konto: ganze Zahl von 1 bis 99999999")
    .min(1, "Konto: ganze Zahl von 1 bis 99999999")
    .max(99_999_999, "Konto: ganze Zahl von 1 bis 99999999")
    .optional(),
  /** Idempotenz-Schlüssel (REST/MCP Pflicht): Kassenbuch-Id serverseitig je Firma abgeleitet, Wiederholung = Replay. */
  idempotencyKey: bankIdempotencyKey.optional(),
});
export type CashBookInput = z.infer<typeof cashBookSchema>;

const PARTS_MESSAGE = "Aufteilung: zwei bis zehn Teile";
export const cashPartSchema = z.object({ categoryKey, taxCode: taxCode.optional(), amountCents: positiveCents });
export type CashPart = z.infer<typeof cashPartSchema>;

export const cashEntrySchema = z.object({
  cashBookId: id,
  date: isoDay,
  direction: z.enum(["IN", "OUT"], "Richtung: IN oder OUT"),
  amountCents: positiveCents,
  /** Entweder eine Kategorie fuer den ganzen Betrag oder `parts` (prueft der Dienst). */
  categoryKey: categoryKey.optional(),
  taxCode: taxCode.optional(),
  /** Aufgeteilter Eintrag: zwei bis zehn Teile, zusammen genau `amountCents`. */
  parts: z.array(cashPartSchema).min(2, PARTS_MESSAGE).max(10, PARTS_MESSAGE).optional(),
  receiptId: id.optional(),
  text: z.string("Text: 1 bis 200 Zeichen").trim().min(1, "Text: 1 bis 200 Zeichen").max(200, "Text: 1 bis 200 Zeichen"),
  idempotencyKey: bankIdempotencyKey,
});
export type CashEntryInput = z.infer<typeof cashEntrySchema>;

export const cashReverseSchema = z.object({
  cashEntryId: id,
  reason,
  idempotencyKey: bankIdempotencyKey,
});
export type CashReverseInput = z.infer<typeof cashReverseSchema>;

export const cashCountSchema = z.object({
  cashBookId: id,
  date: isoDay,
  countedCents: cents,
  differenceCategoryKey: categoryKey.optional(),
  note: optionalText,
  idempotencyKey: bankIdempotencyKey,
});
export type CashCountInput = z.infer<typeof cashCountSchema>;

export const receiptLinkSchema = z
  .object({
    assignmentId: id.optional(),
    cashEntryId: id.optional(),
    incomingInvoiceId: id,
    idempotencyKey: bankIdempotencyKey,
  })
  .refine((v) => (v.assignmentId === undefined) !== (v.cashEntryId === undefined), {
    path: ["assignmentId"],
    message: "Genau eine Zuordnung oder ein Kassenbucheintrag angeben",
  });
export type ReceiptLinkInput = z.infer<typeof receiptLinkSchema>;

export const ownReceiptSchema = z.object({
  date: isoDay,
  amountCents: positiveCents,
  payee: z.string("Empfänger: 1 bis 100 Zeichen").trim().min(1, "Empfänger: 1 bis 100 Zeichen").max(100, "Empfänger: 1 bis 100 Zeichen"),
  reason,
  /**
   * Zweck des Belegs (erscheint auf dem PDF). Pflicht ohne Verknüpfung; mit Verknüpfung gilt die Kategorie der Buchung
   * (eine abweichende Angabe lehnt der Dienst ab). Ein Eigenbeleg trägt keinen Steuerschlüssel (nie Vorsteuer, § 15 UStG):
   * es gibt kein Feld `taxCode` (eine Angabe wird nicht übernommen).
   */
  categoryKey: categoryKey.optional(),
  /** Optional sofort verknüpfen: Bankzuordnung (Kategorie) oder Kassenbucheintrag, höchstens eines von beiden (Dienst prüft). */
  assignmentId: id.optional(),
  cashEntryId: id.optional(),
  idempotencyKey: bankIdempotencyKey,
});
export type OwnReceiptInput = z.infer<typeof ownReceiptSchema>;
