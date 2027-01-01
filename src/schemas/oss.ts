/**
 * OSS-Schwelle (Phase 16e, § 3c Abs. 4 UStG): Zaehlmodus, Produkt-/Positionskategorie und
 * Hinweistext. Gemeinsame Quelle fuer Einstellungen, Produkt, Beleg-Position, REST und MCP.
 */
import { z } from "zod";
import { dayKeySchema } from "./travel";

export const OssCountModeSchema = z.enum(["ALL_EU_B2C", "BY_PRODUCT"]);
export type OssCountMode = z.infer<typeof OssCountModeSchema>;

export const OssCategorySchema = z.enum(["NONE", "GOODS_DISTANCE", "ELECTRONIC_SERVICE"]);
export type OssCategory = z.infer<typeof OssCategorySchema>;

/** Kategorien, die im Zaehlmodus BY_PRODUCT in die Schwelle einfliessen. */
export const OSS_COUNTED_CATEGORIES: ReadonlySet<OssCategory> = new Set<OssCategory>(["GOODS_DISTANCE", "ELECTRONIC_SERVICE"]);

export const OSS_CATEGORY_LABELS: Record<OssCategory, string> = {
  NONE: "Keine (nicht OSS-relevant)",
  GOODS_DISTANCE: "Fernverkauf von Waren (§ 3c UStG)",
  ELECTRONIC_SERVICE: "Telekommunikation, Rundfunk, elektronische Leistung (§ 3a Abs. 5 UStG)",
};

export const OSS_NOTICE = "Hinweis zur Orientierung, keine steuerliche Beratung; maßgeblich sind Ihre Aufzeichnungen.";

export const ossQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2999).optional() });

/** Beginn der EU-Regelung (1. Juli 2021): früher gab es keinen One-Stop-Shop für Lieferungen und Dienstleistungen aller Art. */
export const OSS_FIRST_DAY = "2021-07-01";

export const ossSettingsSchema = z.object({
  since: dayKeySchema.refine((d) => d >= OSS_FIRST_DAY, "Den One-Stop-Shop gibt es erst seit dem 01.07.2021").nullable(),
  defaultKind: z.enum(["SERVICE", "GOODS"], "Bitte Dienstleistungen oder Waren wählen"),
});
export type OssSettingsInput = z.infer<typeof ossSettingsSchema>;

/** Antwort auf „Ist das die deutsche Steuer?“ für eine oder mehrere Rechnungen. */
export const ossDecisionSchema = z.object({
  invoiceIds: z.array(z.string().min(1).max(64)).min(1, "Keine Rechnung gewählt").max(500, "Höchstens 500 Rechnungen auf einmal"),
  decision: z.enum(["DOMESTIC", "OSS"]),
});
export type OssDecisionInput = z.infer<typeof ossDecisionSchema>;

export const ossQuarterSchema = z.object({
  year: z.number().int().min(2021, "Jahr ab 2021").max(2100),
  quarter: z.number().int().min(1, "Quartal 1 bis 4").max(4, "Quartal 1 bis 4"),
});
export type OssQuarterInput = z.infer<typeof ossQuarterSchema>;

/** Meldung als abgegeben markieren; der Hash stammt aus der angezeigten Meldung. */
export const ossMarkSchema = ossQuarterSchema.extend({ valuesSha256: z.string().regex(/^[0-9a-f]{64}$/, "Ungültige Anfrage") });

/** Zeitraum der OSS-Meldung als URL-Parameter (Seite, CSV, REST, MCP). */
export const ossReturnQuerySchema = z.object({
  year: z.coerce.number().int().min(2021, "Jahr ab 2021").max(2100),
  quarter: z.coerce.number().int().min(1, "Quartal 1 bis 4").max(4, "Quartal 1 bis 4"),
});
