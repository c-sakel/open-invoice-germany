/**
 * Zod-Schemas fuer `GET /api/v1/Report/oss` (Phase 16e): Eingabe (`ossQuerySchema`, geteilt mit
 * MCP) und Ausgabe `OssThreshold` (alle Betraege Integer-Cent).
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { OssCountModeSchema } from "@/schemas/oss";

export { ossQuerySchema, ossReturnQuerySchema } from "@/schemas/oss";

const ossYearSumSchema = z.object({
  year: z.number().int(),
  netEurCents: z.number().int(),
  percent: z.number().int(),
  documentCount: z.number().int(),
  skippedWithoutEur: z.number().int(),
  byCountry: z.array(z.object({ countryCode: z.string(), netEurCents: z.number().int() })),
});

export const ossThresholdSchema = z.object({
  thresholdCents: z.number().int(),
  warnPercent: z.number().int(),
  mode: OssCountModeSchema,
  level: z.enum(["OK", "WARN", "EXCEEDED"]),
  previousYearExceeded: z.boolean(),
  current: ossYearSumSchema,
  previous: ossYearSumSchema,
  notice: z.string(),
  /** Erster Tag im One-Stop-Shop, sobald er erreicht ist; sonst null. */
  ossSince: z.string().nullable(),
});

/** Ausgabe von `GET /api/v1/Report/ossReturn`: OSS-Meldung eines Quartals, alle Betraege in Cent, Saetze in Basispunkten. */
export const ossReturnSchema = z.object({
  year: z.number().int(),
  quarter: z.number().int(),
  dueOn: z.string(),
  ended: z.boolean(),
  nil: z.boolean(),
  rows: z.array(
    z.object({
      countryCode: z.string(),
      kind: z.enum(["SERVICE", "GOODS"]),
      rateBasisPoints: z.number().int(),
      rateType: z.enum(["STANDARD", "REDUCED"]),
      netCents: z.number().int(),
      taxCents: z.number().int(),
    }),
  ),
  corrections: z.array(
    z.object({
      year: z.number().int(),
      quarter: z.number().int(),
      countryCode: z.string(),
      beforeTaxCents: z.number().int(),
      afterTaxCents: z.number().int(),
      diffTaxCents: z.number().int(),
    }),
  ),
  balances: z.array(z.object({ countryCode: z.string(), taxCents: z.number().int() })),
  netCents: z.number().int(),
  taxCents: z.number().int(),
  correctionCents: z.number().int(),
  payableCents: z.number().int(),
  undecided: z.array(z.object({ id: z.string(), number: z.string(), day: z.string(), countryCode: z.string(), rateBasisPoints: z.number().int() })),
  notices: z.array(z.object({ code: z.string(), text: z.string() })),
  valuesSha256: z.string(),
  submission: z.object({ at: z.string(), by: z.string(), changed: z.boolean() }).nullable(),
});
