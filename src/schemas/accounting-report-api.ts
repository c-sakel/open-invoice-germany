/**
 * Eingaben der Auswertungs-Schnittstellen (REST und MCP), soweit sie nicht schon in `accounting-report.ts` stehen: Rümpfe, deren
 * Idempotenz-Schlüssel aus dem Header (REST) bzw. dem Argument (MCP) kommt, Abfragen und das flache Eingabeformat des MCP-Werkzeugs
 * zum Anlegen eines Anlageguts. Gültig ist immer das Schema aus `accounting-report.ts` (die Dienste prüfen es erneut); Meldung
 * markieren, USt-Jahreseinstellungen, ZM-Zeitraum und Kontenplan gibt es nur in der Oberfläche und hier bewusst nicht.
 */
import { z } from "zod";
import { RESULT_PERIOD_PATTERN } from "@/domain/accounting/report/bwa/period";
import {
  ASSET_GROUPS,
  ASSET_METHODS,
  ASSET_SOURCES,
  assetCancelSchema,
  assetDisposeSchema,
  depreciationReverseSchema,
  depreciationRunSchema,
  fixedAssetCreateSchema,
  fixedAssetPatchSchema,
  reportPeriodKeySchema,
  reportYearQuerySchema,
  tenDayDecisionSchema,
  withdrawalSchema,
} from "./accounting-report";

const KEY_MESSAGE = "Idempotenz-Schlüssel: 8 bis 100 Zeichen aus A-Z a-z 0-9 _ . : -";
/** Idempotenz-Schlüssel (Pflicht, in REST aus dem Header). */
export const reportIdempotencyKey = z.string(KEY_MESSAGE).regex(/^[A-Za-z0-9_.:-]{8,100}$/, KEY_MESSAGE);
/** Nur im Rumpf der REST-Aufrufe: der Schlüssel kommt aus dem Header, im Rumpf ist er optional (und muss dann gleich sein). */
const keyOptional = { idempotencyKey: reportIdempotencyKey.optional() };

const ID_MESSAGE = "Kennung: 1 bis 64 Zeichen";
export const reportApiIdSchema = z.string(ID_MESSAGE).trim().min(1, ID_MESSAGE).max(64, ID_MESSAGE);

/** Berichte lesen: Jahr, optional Formularjahr. */
export { reportYearQuerySchema };

/** Sondervorauszahlung, Kurzauswertung, Anlagenspiegel: Jahr und optional Formularjahr. */
export const reportYearOnlyQuerySchema = reportYearQuerySchema;

/** BWA und GuV: Jahr und Zeitraum (`MM`, `Q1`..`Q4` oder `YEAR`, Standard ganzes Jahr). */
export const resultQuerySchema = z.object({ year: reportYearQuerySchema.shape.year, period: z.string().regex(RESULT_PERIOD_PATTERN, "Zeitraum: 01 bis 12, Q1 bis Q4 oder YEAR").default("YEAR") });

/** Kontenblatt: Konto, Jahr, Zeitraum und Seite. */
export const accountSheetQuerySchema = resultQuerySchema.extend({
  account: z.coerce.number("Konto: ganze Zahl").int("Konto: ganze Zahl").min(1).max(99_999_999),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

/** ZM: Jahr und Zeitraum (`MM` oder `Q1`..`Q4`); ein Formularjahr gibt es nicht (CSV-Version des Portals). */
export const zmQuerySchema = z.object({ year: reportYearQuerySchema.shape.year, period: reportPeriodKeySchema });
export type ZmQuery = z.infer<typeof zmQuerySchema>;

/** 10-Tage-Regel: Vorschläge eines Berichtsjahres. */
export const tenDayQuerySchema = z.object({ year: reportYearQuerySchema.shape.year });

// ── Rümpfe (REST; der Schlüssel kommt aus dem Header) ──

const [createLine, createManual, createOpening] = fixedAssetCreateSchema.options;
/** Anlagegut anlegen: drei Formen je `source` (LINE, MANUAL, OPENING); Nutzungsdauer nur und Pflicht bei LINEAR. */
export const fixedAssetCreateBodySchema = z.discriminatedUnion("source", [createLine.extend(keyOptional), createManual.extend(keyOptional), createOpening.extend(keyOptional)]);
export const fixedAssetPatchBodySchema = fixedAssetPatchSchema.extend(keyOptional);
export const assetDisposeBodySchema = assetDisposeSchema.extend(keyOptional);
export const assetCancelBodySchema = assetCancelSchema.extend(keyOptional);
export const depreciationRunBodySchema = depreciationRunSchema.extend(keyOptional);
/** Gegenbuchung einer AfA: die Ereignis-Id steht im Pfad. */
export const depreciationReverseBodySchema = depreciationReverseSchema.extend(keyOptional);
export const withdrawalBodySchema = withdrawalSchema.extend(keyOptional);
export const tenDayDecisionBodySchema = tenDayDecisionSchema.extend(keyOptional);

/** Vorschau der AfA: Jahr. */
export const depreciationPreviewQuerySchema = z.object({ year: reportYearQuerySchema.shape.year });

// ── MCP: flache Eingaben ──

/**
 * Flaches Eingabeformat des MCP-Werkzeugs `create_fixed_asset` (eine Vereinigung hat dort keine Rohform): alle Felder je
 * `source` optional, die Prüfung übernimmt `fixedAssetCreateSchema` (gleiche Meldungen wie REST).
 */
export const fixedAssetCreateMcpShape = {
  source: z.enum(ASSET_SOURCES).describe("LINE (aus einer Buchungszeile), MANUAL (manuell) oder OPENING (Altbestand)"),
  name: z.string().describe("Bezeichnung, 1 bis 120 Zeichen"),
  group: z.enum(ASSET_GROUPS).describe("INTANGIBLE | VEHICLE | OFFICE | OTHER"),
  method: z.enum(ASSET_METHODS).describe("LINEAR | GWG | POOL"),
  usefulLifeMonths: z.number().int().optional().describe("Nutzungsdauer in Monaten (1 bis 600), nur und Pflicht bei LINEAR"),
  acquisitionLineId: z.string().optional().describe("LINE: Id der Soll-Buchungszeile auf einem Anlagekonto"),
  acquisitionDate: z.string().optional().describe("Anschaffungstag JJJJ-MM-TT (LINE optional, MANUAL und OPENING Pflicht)"),
  costCents: z.number().int().optional().describe("MANUAL und OPENING: Anschaffungskosten in Cent"),
  ledgerAccountId: z.string().optional().describe("MANUAL und OPENING: Id des Anlagekontos"),
  takeoverMonth: z.string().optional().describe("OPENING: Übernahmemonat JJJJ-MM (Standard: Buchführungsbeginn)"),
  openingBookValueCents: z.number().int().optional().describe("OPENING: Restbuchwert zum Übernahmetag in Cent"),
  openingRemainingMonths: z.number().int().optional().describe("OPENING: Restmonate ab dem Übernahmemonat"),
  idempotencyKey: reportIdempotencyKey,
};

/** MCP: Anlagegut ändern (Stammtext); strenges Objekt wie der REST-Rumpf. */
export const fixedAssetPatchMcpSchema = fixedAssetPatchSchema.extend({ assetId: reportApiIdSchema });
export const assetDisposeMcpShape = { assetId: reportApiIdSchema, ...assetDisposeSchema.shape };
export const assetCancelMcpShape = { assetId: reportApiIdSchema, ...assetCancelSchema.shape };
export const depreciationReverseMcpShape = { eventId: reportApiIdSchema, ...depreciationReverseSchema.shape };
