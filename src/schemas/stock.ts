import { z } from "zod";
import { gtinProblem, normalizeGtin } from "@/lib/gtin";

/** Warum sich der Bestand geaendert hat. SALE/CANCEL bucht nur das Programm beim Festschreiben bzw. Stornieren. */
export const StockReason = z.enum(["INITIAL", "RECEIPT", "ISSUE", "SALE", "CANCEL", "CORRECTION", "TRANSFER"]);
export type StockReason = z.infer<typeof StockReason>;

export const STOCK_REASON_LABELS: Record<StockReason, string> = {
  INITIAL: "Anfangsbestand",
  RECEIPT: "Zugang",
  ISSUE: "Abgang",
  SALE: "Verkauf",
  CANCEL: "Rückgabe",
  CORRECTION: "Gezählt",
  TRANSFER: "Umgelagert",
};

/** Groesste Menge einer Bewegung (1 Mio. Einheiten); die Spalte ist ein 32-Bit-Integer in 1/1000 Einheit. */
export const STOCK_MAX_MILLI = 1_000_000_000;
const amount = z.number().int().max(STOCK_MAX_MILLI, "Menge ist zu groß (höchstens 1.000.000).");

const base = {
  note: z.string().trim().max(200, "Notiz: höchstens 200 Zeichen").optional(),
  occurredAt: z.coerce.date().optional(),
  /** Schutz vor doppeltem Absenden: gleicher Schluessel, nur eine Buchung. */
  requestKey: z.string().min(8).max(100).optional(),
};

/** Handbuchung. `locationId`: null = ohne Ort, fehlend = Standardort des Artikels. Mengen in 1/1000 Einheit. */
export const stockBookingSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["RECEIPT", "ISSUE"]), quantityMilli: amount.positive("Bitte eine Menge größer als 0 eingeben."), locationId: z.string().nullable().optional(), ...base }).strict(),
  z.object({ type: z.literal("COUNT"), quantityMilli: amount.min(0, "Der gezählte Bestand kann nicht unter 0 liegen."), locationId: z.string().nullable().optional(), ...base }).strict(),
  z.object({ type: z.literal("TRANSFER"), quantityMilli: amount.positive("Bitte eine Menge größer als 0 eingeben."), locationId: z.string().nullable().optional(), toLocationId: z.string().nullable(), ...base }).strict(),
]);
export type StockBookingInput = z.infer<typeof stockBookingSchema>;

/** Code eines Lagerorts: kurz und auf jedem Handscanner lesbar (Code 128, Satz B, ohne Kleinbuchstaben). */
export const locationCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, "Bitte einen Code eingeben.")
  .max(20, "Code: höchstens 20 Zeichen")
  .regex(/^[A-Z0-9][A-Z0-9._-]*$/, "Code: nur Buchstaben A bis Z, Ziffern, Punkt, Unterstrich und Bindestrich.");

export const storageLocationSchema = z.object({
  name: z.string().trim().min(1, "Bitte einen Namen eingeben.").max(80, "Name: höchstens 80 Zeichen"),
  code: locationCodeSchema,
  note: z.string().trim().max(200, "Notiz: höchstens 200 Zeichen").nullable().optional(),
});
export type StorageLocationInput = z.infer<typeof storageLocationSchema>;

export const LOCATION_SERIES_MAX = 200;
/** Mehrere Orte auf einmal: "Regal A, Fach" 1 bis 12 ergibt "Regal A, Fach 1" (Code A-01) bis "Regal A, Fach 12". */
export const locationSeriesSchema = z
  .object({
    name: z.string().trim().min(1, "Bitte einen Namen eingeben.").max(70, "Name: höchstens 70 Zeichen"),
    codePrefix: z.string().trim().max(14, "Code: höchstens 14 Zeichen"),
    from: z.number().int().min(0).max(9999),
    to: z.number().int().min(0).max(9999),
  })
  .refine((v) => v.to >= v.from, { message: "Die Endnummer muss mindestens so groß sein wie die Startnummer.", path: ["to"] })
  .refine((v) => v.to - v.from < LOCATION_SERIES_MAX, { message: `Höchstens ${LOCATION_SERIES_MAX} Orte auf einmal.`, path: ["to"] });
export type LocationSeriesInput = z.infer<typeof locationSeriesSchema>;

/** Optionales EAN/GTIN-Feld am Artikel; leer = keine. Leerzeichen und Bindestriche entfernt `normalizeGtin` beim Speichern. */
export const gtinSchema = z
  .string()
  .max(30)
  .superRefine((v, ctx) => {
    const digits = normalizeGtin(v);
    const problem = digits === "" ? null : gtinProblem(digits);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/** Lagerfelder des Artikels (Formular, REST und MCP). Ohne Angabe bleibt der Bestand aus. */
export const productStockFields = {
  gtin: gtinSchema.nullable().optional().describe("EAN/GTIN (8, 12, 13 oder 14 Ziffern, Prüfziffer wird geprüft)"),
  trackStock: z.boolean().optional().describe("true: Lagerbestand führen; das Festschreiben einer Rechnung bucht den Abgang"),
  minStockMilli: z.number().int().min(0).max(STOCK_MAX_MILLI).nullable().optional().describe("Mindestbestand in 1/1000 Einheit; darunter gilt der Artikel als bald leer"),
  defaultLocationId: z.string().nullable().optional().describe("Standard-Lagerort; Verkäufe buchen von dort"),
};
