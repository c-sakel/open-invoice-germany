/**
 * Zod-Schemas der Auswertung (Anlagen, Abschreibungslauf, Wertabgabe, 10-Tage-Regel, USt-Jahreseinstellungen,
 * ZM-Zeitraum, Meldung markieren). Geld nur als Integer-Cent (hoechstens int4); Meldungen ohne Eingabeinhalt.
 */
import { z } from "zod";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";

export const ASSET_GROUPS = ["INTANGIBLE", "VEHICLE", "OFFICE", "OTHER"] as const;
export const ASSET_METHODS = ["LINEAR", "GWG", "POOL"] as const;
export const ASSET_SOURCES = ["LINE", "MANUAL", "OPENING"] as const;
export const ASSET_EVENT_KINDS = ["DEPRECIATION", "DISPOSAL", "CANCEL", "REVERSAL"] as const;
export const DISPOSAL_KINDS = ["SALE", "SCRAP"] as const;
export const REPORT_KINDS = ["USTVA", "ZM", "EUER", "SVZ"] as const;
export const TEN_DAY_DECISIONS = ["CONFIRMED", "REVOKED"] as const;
export const ZM_PERIODS = ["MONTH", "QUARTER"] as const;
export const FISCAL_VAT_PERIODS = ["MONTH", "QUARTER", "NONE"] as const;

export type AssetGroup = (typeof ASSET_GROUPS)[number];
export type AssetMethod = (typeof ASSET_METHODS)[number];
export type AssetSource = (typeof ASSET_SOURCES)[number];
export type AssetEventKind = (typeof ASSET_EVENT_KINDS)[number];
export type DisposalKind = (typeof DISPOSAL_KINDS)[number];
export type ReportKind = (typeof REPORT_KINDS)[number];
export type TenDayDecision = (typeof TEN_DAY_DECISIONS)[number];
export type ZmPeriod = (typeof ZM_PERIODS)[number];

const YEAR_MESSAGE = "Jahr: ganze Zahl von 2000 bis 2999";
const yearSchema = z.number(YEAR_MESSAGE).int(YEAR_MESSAGE).min(2000, YEAR_MESSAGE).max(2999, YEAR_MESSAGE);
/** Abfrageparameter kommen als Text; leere Eingabe ist ungueltig (nicht 0). */
const yearQuerySchema = z.coerce.number(YEAR_MESSAGE).pipe(yearSchema);

const ISO_DAY_MESSAGE = "Datum: Tag im Format JJJJ-MM-TT";
const isoDay = z
  .string(ISO_DAY_MESSAGE)
  .regex(/^\d{4}-\d{2}-\d{2}$/, ISO_DAY_MESSAGE)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, ISO_DAY_MESSAGE);

const CENTS_MESSAGE = "Betrag: ganze Cent von 1 bis 21474836,47 EUR";
const positiveCents = z.number(CENTS_MESSAGE).int(CENTS_MESSAGE).min(1, CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, CENTS_MESSAGE);
const NONNEG_CENTS_MESSAGE = "Betrag: ganze Cent von 0 bis 21474836,47 EUR";
const nonNegativeCents = z.number(NONNEG_CENTS_MESSAGE).int(NONNEG_CENTS_MESSAGE).min(0, NONNEG_CENTS_MESSAGE).max(MAX_JOURNAL_CENTS, NONNEG_CENTS_MESSAGE);

const REASON_MESSAGE = "Begründung: 10 bis 500 Zeichen";
const reasonSchema = z.string(REASON_MESSAGE).trim().min(10, REASON_MESSAGE).max(500, REASON_MESSAGE);

const IDEMPOTENCY_MESSAGE = "Idempotenz-Schlüssel: 8 bis 100 Zeichen aus A-Z a-z 0-9 _ . : -";
const idempotencyKeySchema = z.string(IDEMPOTENCY_MESSAGE).regex(/^[A-Za-z0-9_.:-]{8,100}$/, IDEMPOTENCY_MESSAGE);

const ID_MESSAGE = "Kennung: 1 bis 64 Zeichen";
const idSchema = z.string(ID_MESSAGE).min(1, ID_MESSAGE).max(64, ID_MESSAGE);

const NAME_MESSAGE = "Bezeichnung: 1 bis 120 Zeichen";
const nameSchema = z.string(NAME_MESSAGE).trim().min(1, NAME_MESSAGE).max(120, NAME_MESSAGE);

const LIFE_MESSAGE = "Nutzungsdauer: ganze Monate von 1 bis 600";
const usefulLifeSchema = z.number(LIFE_MESSAGE).int(LIFE_MESSAGE).min(1, LIFE_MESSAGE).max(600, LIFE_MESSAGE);

const HASH_MESSAGE = "Prüfsumme: 64 Hexadezimalzeichen";
const sha256Schema = z.string(HASH_MESSAGE).regex(/^[0-9a-f]{64}$/, HASH_MESSAGE);

const PERIOD_MESSAGE = "Zeitraum: Monat 01 bis 12 oder Quartal Q1 bis Q4";
/** Zeitraumschluessel einer Voranmeldung/Meldung: `MM` oder `Q1`..`Q4`. */
export const reportPeriodKeySchema = z.string(PERIOD_MESSAGE).regex(/^(0[1-9]|1[0-2]|Q[1-4])$/, PERIOD_MESSAGE);

/** Berichte lesen: Berichtsjahr, optional abweichendes Formularjahr (Standard = Berichtsjahr). */
export const reportYearQuerySchema = z.object({ year: yearQuerySchema, formYear: yearQuerySchema.optional() });
export type ReportYearQuery = z.infer<typeof reportYearQuerySchema>;

export const vatPeriodQuerySchema = reportYearQuerySchema.extend({ period: reportPeriodKeySchema });
export type VatPeriodQuery = z.infer<typeof vatPeriodQuerySchema>;

const TAKEOVER_MESSAGE = "Übernahmemonat: Format JJJJ-MM";

const assetCommon = {
  name: nameSchema,
  group: z.enum(ASSET_GROUPS),
  method: z.enum(ASSET_METHODS),
  usefulLifeMonths: usefulLifeSchema.optional(),
  idempotencyKey: idempotencyKeySchema,
};

/** Anlagegut anlegen: aus einer Buchungszeile, manuell oder als Altbestand. Nutzungsdauer nur (und Pflicht) bei LINEAR. */
export const fixedAssetCreateSchema = z
  .discriminatedUnion("source", [
    z.object({
      source: z.literal("LINE"),
      acquisitionLineId: idSchema,
      acquisitionDate: isoDay.optional(),
      ...assetCommon,
    }).strict(),
    z.object({
      source: z.literal("MANUAL"),
      acquisitionDate: isoDay,
      costCents: positiveCents,
      ledgerAccountId: idSchema,
      ...assetCommon,
    }).strict(),
    // Altbestand: echtes Anschaffungsdatum und echte Anschaffungskosten, Restbuchwert zum Übernahmetag (Buchführungsbeginn bzw.
    // 1. des Übernahmemonats), Restmonate ab dem Übernahmemonat.
    z.object({
      source: z.literal("OPENING"),
      costCents: positiveCents,
      takeoverMonth: z.string(TAKEOVER_MESSAGE).regex(/^\d{4}-(0[1-9]|1[0-2])$/, TAKEOVER_MESSAGE).optional(),
      openingBookValueCents: positiveCents,
      openingRemainingMonths: z.number("Restmonate: ganze Monate von 1 bis 600").int("Restmonate: ganze Monate von 1 bis 600").min(1, "Restmonate: ganze Monate von 1 bis 600").max(600, "Restmonate: ganze Monate von 1 bis 600"),
      ledgerAccountId: idSchema,
      acquisitionDate: isoDay,
      ...assetCommon,
    }).strict(),
  ])
  .superRefine((v, ctx) => {
    if (v.method === "LINEAR" && v.usefulLifeMonths === undefined) {
      ctx.addIssue({ code: "custom", path: ["usefulLifeMonths"], message: "Nutzungsdauer: bei linearer Abschreibung erforderlich" });
    }
    if (v.source === "OPENING" && v.openingBookValueCents > v.costCents) {
      ctx.addIssue({ code: "custom", path: ["openingBookValueCents"], message: "Restbuchwert: höchstens die Anschaffungskosten" });
    }
    if (v.method !== "LINEAR" && v.usefulLifeMonths !== undefined) {
      ctx.addIssue({ code: "custom", path: ["usefulLifeMonths"], message: "Nutzungsdauer: nur bei linearer Abschreibung" });
    }
  });
export type FixedAssetCreateInput = z.infer<typeof fixedAssetCreateSchema>;

/** Stammtext eines Anlageguts; Betraege, Datum, Methode und Konto sind unveraenderlich. */
export const fixedAssetPatchSchema = z
  .object({
    name: nameSchema.optional(),
    inventoryNo: z.string("Inventarnummer: höchstens 60 Zeichen").trim().max(60, "Inventarnummer: höchstens 60 Zeichen").nullable().optional(),
    note: z.string("Notiz: höchstens 500 Zeichen").trim().max(500, "Notiz: höchstens 500 Zeichen").nullable().optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();
export type FixedAssetPatchInput = z.infer<typeof fixedAssetPatchSchema>;

export const assetDisposeSchema = z.object({
  date: isoDay,
  kind: z.enum(DISPOSAL_KINDS),
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
}).strict();
export type AssetDisposeInput = z.infer<typeof assetDisposeSchema>;

export const assetCancelSchema = z.object({ reason: reasonSchema, idempotencyKey: idempotencyKeySchema }).strict();
export type AssetCancelInput = z.infer<typeof assetCancelSchema>;

/** AfA-Lauf je Jahr: nur mit dem Hash der angezeigten Vorschau. */
export const depreciationRunSchema = z.object({ year: yearSchema, previewHash: sha256Schema, idempotencyKey: idempotencyKeySchema }).strict();
export type DepreciationRunInput = z.infer<typeof depreciationRunSchema>;

export const depreciationReverseSchema = z.object({
  year: yearSchema,
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
}).strict();
export type DepreciationReverseInput = z.infer<typeof depreciationReverseSchema>;

/** Unentgeltliche Wertabgabe: Bemessungsgrundlage netto gibt der Bediener an, Begruendung Pflicht. */
export const withdrawalSchema = z.object({
  categoryKey: z.string("Kategorie: 1 bis 60 Zeichen").trim().min(1, "Kategorie: 1 bis 60 Zeichen").max(60, "Kategorie: 1 bis 60 Zeichen"),
  date: isoDay,
  netCents: positiveCents,
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
}).strict();
export type WithdrawalInput = z.infer<typeof withdrawalSchema>;

/** 10-Tage-Regel: Entscheidung je Geldbuchung (bestaetigen oder widerrufen). */
export const tenDayDecisionSchema = z.object({
  journalEntryId: idSchema,
  targetYear: yearSchema,
  dueDate: isoDay,
  decision: z.enum(TEN_DAY_DECISIONS),
  reason: reasonSchema.optional(),
  idempotencyKey: idempotencyKeySchema,
}).strict();
export type TenDayDecisionInput = z.infer<typeof tenDayDecisionSchema>;

/**
 * Voranmeldungszeitraum, Dauerfrist und Sondervorauszahlung eines Jahres (nur Oberflaeche). Die Sondervorauszahlung in Cent,
 * aber nur volle Euro (USt 1 H Kz 38 hat keine Cent-Spalte). `reason` ist Pflicht, wenn die
 * Sondervorauszahlung nach einer markierten USt-Meldung des Jahres geaendert wird (abweichende Festsetzung).
 */
const SVZ_EURO_MESSAGE = "Sondervorauszahlung: volle Euro (Kennzahl 38 ohne Cent)";

export const fiscalYearVatSchema = z.object({
  vatPeriod: z.enum(FISCAL_VAT_PERIODS),
  permanentExtension: z.boolean("Dauerfristverlängerung: Ja oder Nein"),
  specialPrepaymentCents: nonNegativeCents.refine((v) => v % 100 === 0, SVZ_EURO_MESSAGE).optional(),
  reason: reasonSchema.optional(),
});
export type FiscalYearVatInput = z.infer<typeof fiscalYearVatSchema>;

export const zmPeriodSchema = z.object({ zmPeriod: z.enum(ZM_PERIODS) });
export type ZmPeriodInput = z.infer<typeof zmPeriodSchema>;

const SNAPSHOT_PERIOD_MESSAGE = "Zeitraum: 1 bis 20 Zeichen";
const snapshotPeriodKeySchema = z.string(SNAPSHOT_PERIOD_MESSAGE).min(1, SNAPSHOT_PERIOD_MESSAGE).max(20, SNAPSHOT_PERIOD_MESSAGE);

/**
 * Meldung als uebermittelt markieren (nur Oberflaeche): Bestaetigung und der angezeigte Werte-Hash sind Pflicht.
 * `formYear` nur fuer USt-VA und EÜR (wie beim angezeigten Bericht; Standard = Berichtsjahr).
 */
export const snapshotMarkSchema = z.object({
  kind: z.enum(REPORT_KINDS),
  year: yearSchema,
  periodKey: snapshotPeriodKeySchema,
  formYear: yearSchema.optional(),
  valuesSha256: sha256Schema,
  confirm: z.literal(true, "Bestätigung erforderlich"),
  idempotencyKey: idempotencyKeySchema,
});
export type SnapshotMarkInput = z.infer<typeof snapshotMarkSchema>;

/** Festgehaltene Meldungen auflisten (Abfrageparameter als Text; alle Felder optional). */
export const snapshotListQuerySchema = z.object({
  kind: z.enum(REPORT_KINDS).optional(),
  year: yearQuerySchema.optional(),
  periodKey: snapshotPeriodKeySchema.optional(),
});
export type SnapshotListQuery = z.infer<typeof snapshotListQuerySchema>;

/** Abweichung zwischen letzter festgehaltener Meldung und Neuberechnung (Abfrageparameter als Text). */
export const reportDeviationQuerySchema = z.object({
  kind: z.enum(REPORT_KINDS),
  year: yearQuerySchema,
  periodKey: snapshotPeriodKeySchema,
  formYear: yearQuerySchema.optional(),
});
export type ReportDeviationQuery = z.infer<typeof reportDeviationQuerySchema>;
