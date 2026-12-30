/**
 * Zod-Schemas fuer Angebotslinks, Online-Entscheidung und die zugehoerigen
 * Dokument-Einstellungen (Phase 3b, Task 2). Domain-Funktionen parsen ihre
 * Eingabe selbst (Lastenheft 50/55) — kein Bypass ueber Route oder MCP.
 */
import { z } from "zod";
import { MAX_TAX_RATES } from "@/lib/tax-rate";
import { OssCountModeSchema } from "./oss";
import { taxRateSchema } from "./tax-rate";

/** Automatik nach Online-Annahme eines Angebots. */
export const OnQuoteAccept = z.enum(["NONE", "ORDER_CONFIRMATION", "INVOICE"]);
export type OnQuoteAccept = z.infer<typeof OnQuoteAccept>;

// Phase 7, Task 1: 3-stelliger Grossbuchstaben-Waehrungscode (ISO 4217, keine Validierung
// gegen eine Codeliste — genuegt fuer §33-Zwecke).
const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, "Waehrung muss aus drei Grossbuchstaben bestehen (ISO 4217)");

/** § 19 UStG: Umsatz ausserhalb des Programms je Kalenderjahr (Cent, hoechstens 10 Jahre). */
export const kuExternalRevenueSchema = z
  .record(z.string().regex(/^20\d\d$/, "Jahr im Format 20JJ"), z.number().int().min(0).max(2_147_483_647))
  .refine((r) => Object.keys(r).length <= 10, "Hoechstens 10 Jahre");

// Phase 12c, §33 — org-eigene Liste erlaubter Steuersaetze (Prozentwerte mit hoechstens
// zwei Nachkommastellen, 1..30 Eintraege). KEIN `.transform` (Ruling): ein ZodPipe wird von `partialInputShape`
// (src/mcp/tools/partial-input.ts, unwrappt nur ZodDefault) und zod-to-openapi nur
// unsauber abgebildet. Sortierung/Deduplizierung uebernimmt normalizeTaxRates,
// aufgerufen in saveDocumentSettings.
export const taxRatesSchema = z.array(taxRateSchema).min(1).max(MAX_TAX_RATES, `Höchstens ${MAX_TAX_RATES} Steuersätze`);

/** Dedupliziert und sortiert aufsteigend — reine Funktion, kein Zod-Transform (s. o.). */
export function normalizeTaxRates(rates: readonly number[]): number[] {
  return Array.from(new Set(rates)).sort((a, b) => a - b);
}

export const documentSettingsInputSchema = z.object({
  onQuoteAccept: OnQuoteAccept.default("NONE"),
  /** Gueltigkeitsdauer neu erzeugter Angebotslinks in Tagen (Default, ueberschreibbar je Link). */
  shareLinkDays: z.coerce.number().int().min(1).max(365).default(30),
  /** Ob die IP-Adresse des Entscheiders beim Annehmen/Ablehnen gespeichert wird. */
  storeAcceptIp: z.boolean().default(false),
  // Phase 7, Task 1 (§33) — weitere org-weite Dokument-Defaults.
  /** Ob eine Rechnung nach dem Versand automatisch festgeschrieben wird. */
  autoFinalizeOnSend: z.boolean().default(false),
  /** Default-Waehrung neuer Belege. */
  defaultCurrency: currencyCode.default("EUR"),
  /** Default-Gueltigkeitsdauer neuer Angebote in Tagen. */
  quoteValidityDays: z.coerce.number().int().min(0).max(365).default(30),
  /** Ob neu erzeugte Angebote standardmaessig einen Freigabelink erhalten. */
  shareLinkDefaultOn: z.boolean().default(true),
  /** Ob Lieferscheine standardmaessig Preise zeigen. */
  dnShowPrices: z.boolean().default(false),
  /** Ob Lieferscheine standardmaessig Artikelnummern zeigen. */
  dnShowArticleNumber: z.boolean().default(true),
  /** Ob Lieferscheine standardmaessig die Lieferadresse zeigen. */
  dnShowDeliveryAddress: z.boolean().default(true),
  /** Default-Zahlungsziel neuer Rechnungen in Tagen. */
  invoiceDueDays: z.coerce.number().int().min(0).max(365).default(14),
  /** Ob der Zahlungsbedingungs-Freitext standardmaessig auf dem Beleg erscheint. */
  showPaymentTermsText: z.boolean().default(true),
  /** Ob das Lieferdatum bei Festschreibung automatisch aufgefrischt wird. */
  autoDeliveryDate: z.boolean().default(true),
  /** Ob das Rechnungsdatum bei Festschreibung automatisch auf "heute" gesetzt wird. */
  refreshIssueDateOnFinalize: z.boolean().default(true),
  /** Ob beim Anlegen der zuletzt verwendete Beleg als Vorlage angeboten wird. */
  offerLastDocument: z.boolean().default(true),
  /** Ob neue Rechnungen standardmaessig als E-Rechnung markiert werden. */
  eInvoiceDefault: z.boolean().default(true),
  /** Default-Zahlungsmethode neuer Belege (PaymentMethod.id), NULL = keine Vorauswahl. */
  defaultPaymentMethodId: z.string().nullable().default(null),
  /** Ob der Leistungszeitraum-Text bei Dauerrechnungen automatisch eingefuegt wird. */
  recurringInsertPeriodText: z.boolean().default(true),
  /** Default fuer RecurringInvoice.autoFinalize bei neuen Dauerauftraegen. */
  recurringAutoFinalizeDefault: z.boolean().default(false),
  /** Default fuer RecurringInvoice.autoSend bei neuen Dauerauftraegen. */
  recurringAutoSendDefault: z.boolean().default(false),
  // Phase 12c, §33 — Prozentwerte mit hoechstens zwei Nachkommastellen (z. B. 25.5 fuer Finnland).
  taxRates: taxRatesSchema.default([19, 7, 0]),
  /**
   * Phase 16b: Kursquelle fuer Fremdwaehrungsbelege (§ 16 Abs. 6 UStG). `BMF_MONTHLY` = amtlicher
   * Monatsdurchschnitt (Standard); `ECB_DAILY` = EZB-Tageskurs, nur mit Gestattung des Finanzamts.
   */
  fxRateSource: z.enum(["BMF_MONTHLY", "ECB_DAILY"]).default("BMF_MONTHLY"),
  /** Phase 16e: Zaehlmodus der OSS-Schwelle (§ 3c Abs. 4 UStG) und Warnschwelle in Prozent. */
  ossCountMode: OssCountModeSchema.default("ALL_EU_B2C"),
  ossWarnPercent: z.number().int().min(1).max(99).default(80),
  /**
   * Nur Eingabe, wird nie gespeichert: Bestaetigung, dass das Finanzamt die Umrechnung mit dem
   * EZB-Tageskurs gestattet hat. Ein Wechsel der Kursquelle auf ECB_DAILY braucht `true`
   * (`saveDocumentSettings`, gilt fuer Oberflaeche, REST und MCP gleich).
   */
  fxEcbConfirmed: z.boolean().optional(),
  /** Phase 17a: qualifizierte USt-IdNr.-Pruefung ueber VIES (EU-Kommission) freigeschaltet. */
  viesCheckEnabled: z.boolean().default(true),
  /** Phase 17a: USt-IdNr. beim Festschreiben einer innergemeinschaftlichen Rechnung automatisch pruefen. */
  viesCheckOnFinalize: z.boolean().default(false),
  /** § 19 UStG: Warnschwelle in Prozent der jeweiligen Umsatzgrenze. */
  kuWarnPercent: z.number().int().min(1).max(99).default(80),
  /** § 19 UStG: Jahr der Aufnahme der Taetigkeit; im selben Jahr gilt die Grenze von 25.000 EUR. */
  kuBusinessStartYear: z.number().int().min(2000).max(2099).nullable().default(null),
  /** § 19 UStG: Umsatz ausserhalb des Programms je Kalenderjahr in Cent. */
  kuExternalRevenue: kuExternalRevenueSchema.default({}),
  /** § 286 Abs. 3 BGB: Verzugshinweis auf Rechnungen an Verbraucher (Voreinstellung fuer neue Belege). */
  consumerDefaultNotice: z.boolean().default(false),
});
export type DocumentSettingsInput = z.infer<typeof documentSettingsInputSchema>;

export const createShareLinkInputSchema = z.object({
  /** Ueberschreibt DocumentSettings.shareLinkDays fuer diesen einen Link. */
  expiresInDays: z.coerce.number().int().min(1).max(365).optional(),
});
export type CreateShareLinkInput = z.infer<typeof createShareLinkInputSchema>;

// W1: E-Mail ist optional — ein leerer String (aus dem Formular, wo das Feld nicht
// `required` ist) wird VOR der Validierung zu `undefined`, damit er nicht als
// "ungueltige E-Mail-Adresse" abgelehnt wird. Ein tatsaechlich angegebener Wert muss
// weiterhin eine gueltige Adresse sein.
const deciderEmail = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().trim().pipe(z.email("Ungültige E-Mail-Adresse")).optional(),
);

export const decideOfferInputSchema = z.object({
  decision: z.enum(["ACCEPTED", "REJECTED"]),
  name: z.string().trim().min(1, "Name fehlt").max(200),
  email: deciderEmail,
  comment: z.string().trim().max(2000).optional(),
});
export type DecideOfferInput = z.infer<typeof decideOfferInputSchema>;
