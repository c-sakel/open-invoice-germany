/**
 * Eingaben der Bank- und Kassenschnittstellen (REST und MCP), soweit sie nicht schon in `bank-accounting.ts` stehen:
 * Abfragen, Pfad-Ids und die Rümpfe, deren Kennung (Umsatz, Kassenbuch, Zuordnung) aus dem Pfad kommt. Feste Meldungen.
 */
import { z } from "zod";
import { berlinParts } from "@/lib/berlin-time";
import { bankAssignSchema, bankIdempotencyKey, bankUndoAssignmentSchema, cashCountSchema, cashEntrySchema, cashReverseSchema, ownReceiptSchema } from "./bank-accounting";

const ID_MESSAGE = "Kennung: 1 bis 64 Zeichen";
export const bankApiIdSchema = z.string(ID_MESSAGE).trim().min(1, ID_MESSAGE).max(64, ID_MESSAGE);

/** Nur im Rumpf der Aufrufe mit Pfad-Kennung: der Schlüssel kommt aus dem Header (REST) bzw. dem Argument (MCP). */
const keyOptional = { idempotencyKey: bankIdempotencyKey.optional() };

const LIMIT_MESSAGE = "Limit: ganze Zahl von 1 bis 100";
export const missingReceiptQuerySchema = z.object({
  cursor: z.string("Cursor: ungültig").min(1, "Cursor: ungültig").max(600, "Cursor: ungültig").optional(),
  limit: z.coerce.number(LIMIT_MESSAGE).int(LIMIT_MESSAGE).min(1, LIMIT_MESSAGE).max(100, LIMIT_MESSAGE).optional(),
});

const BOOL_MESSAGE = "Wert: true oder false";
export const bankRuleListQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"], BOOL_MESSAGE)
    .transform((v) => v === "true")
    .optional(),
});

const HITS_LIMIT_MESSAGE = "Limit: ganze Zahl von 1 bis 200";
export const bankRuleHitQuerySchema = z.object({
  ruleId: bankApiIdSchema.optional(),
  transactionId: bankApiIdSchema.optional(),
  limit: z.coerce.number(HITS_LIMIT_MESSAGE).int(HITS_LIMIT_MESSAGE).min(1, HITS_LIMIT_MESSAGE).max(200, HITS_LIMIT_MESSAGE).optional(),
});

const YEAR_MESSAGE = "Jahr: ganze Zahl von 2000 bis 2999";
const MONTH_MESSAGE = "Monat: ganze Zahl von 1 bis 12";
/** Monat des Kassenbuchs; ohne Angabe der laufende Berliner Monat. */
export const cashMonthQuerySchema = z
  .object({
    year: z.coerce.number(YEAR_MESSAGE).int(YEAR_MESSAGE).min(2000, YEAR_MESSAGE).max(2999, YEAR_MESSAGE).optional(),
    month: z.coerce.number(MONTH_MESSAGE).int(MONTH_MESSAGE).min(1, MONTH_MESSAGE).max(12, MONTH_MESSAGE).optional(),
  })
  .transform((q) => {
    const now = berlinParts(new Date());
    return { year: q.year ?? now.year, month: q.month ?? now.month };
  });

/** Zuordnung eines Umsatzes: Rumpf = `bankAssignSchema` ohne Pflicht-Schlüssel (kommt aus dem Header). */
export const bankAssignBodySchema = bankAssignSchema.extend(keyOptional);
/** Rücknahme: die Zuordnung steht im Pfad. */
export const bankUndoBodySchema = bankUndoAssignmentSchema.omit({ assignmentId: true }).extend(keyOptional);
/** Beleg an eine Bankzuordnung des Umsatzes verknüpfen. */
export const bankReceiptLinkBodySchema = z.object({ assignmentId: bankApiIdSchema, incomingInvoiceId: bankApiIdSchema, ...keyOptional });

export const cashEntryBodySchema = cashEntrySchema.omit({ cashBookId: true }).extend(keyOptional);
export const cashReceiptLinkBodySchema = z.object({ incomingInvoiceId: bankApiIdSchema, ...keyOptional });
export const cashReverseBodySchema = cashReverseSchema.omit({ cashEntryId: true }).extend(keyOptional);
export const cashCountBodySchema = cashCountSchema.omit({ cashBookId: true }).extend(keyOptional);
/** Eigenbeleg: der Schlüssel kommt aus dem Header (REST) bzw. dem Argument (MCP). */
export const ownReceiptBodySchema = ownReceiptSchema.extend(keyOptional);
