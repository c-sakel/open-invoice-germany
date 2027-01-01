/**
 * Zod-Schemas — Validierung an jedem Boundary (API-Routes, Formulare).
 * Ersetzen zugleich die fehlenden Prisma-Enums (DB hält Strings).
 */
import { berlinCalendarDay } from "@/lib/berlin-time";
import { z } from "zod";
import { onlineProviderChoiceSchema } from "./online-payment";
import { syncFilterShape } from "@/domain/sync/updated-since";
// Fix-Runde 1, Befund 3: eine Quelle fuer das Groessenlimit je Anhang statt einer
// zweiten Konstante hier (galt zuvor doppelt gepflegt fuer src/lib/attachments/mime.ts).
import { MAX_ATTACHMENT_FILE_BYTES } from "@/lib/attachments/mime";
import { defaultCategoryForScheme } from "@/lib/tax";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { isValidCreditorId, isValidMandateReference, normalizeCreditorId } from "@/lib/sepa";
import { CARD_NETWORK_PATTERN, truncatePanInput } from "@/lib/payment-card";
import { parseRateMicros } from "@/domain/fx/decimal";
import { DOC_LANGUAGES } from "@/lib/i18n/doc";
import { BULK_CANCEL_MAX } from "./bulk-limits";
import { productStockFields } from "./stock";
import { OssCategorySchema } from "./oss";
import { taxRateSchema } from "./tax-rate";
import { EAS_CODES, validateEndpoint } from "@/lib/einvoice/eas";
import { MAX_UNIT_PRICE_MILLI_CENTS, milliCentsToCents } from "@/lib/money";
import { costCenterFilterSchema, costCenterIdSchema } from "./cost-center";
import { projectFilterSchema, projectIdSchema } from "./project";

/** Belegsprache (Phase 16b): de | en. */
export const DocLanguageSchema = z.enum(DOC_LANGUAGES);

/** ISO-4217-Waehrungscode: Eingabe wird getrimmt und in Grossbuchstaben normalisiert ("eur" -> "EUR"), danach genau 3 Buchstaben. */
export const currencyCodeSchema = z
  .string()
  .transform((s) => s.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Drei Buchstaben nach ISO 4217, z. B. EUR"));

/** Kurs als Dezimalstring (Punkt oder Komma, max. 6 Nachkommastellen) -> Integer-Micros, 1..2e9.
 *  Hier statt in schemas/fx.ts, weil fx.ts diese Datei importiert (kein Importzyklus). */
export const rateDecimalSchema = z
  .string()
  .trim()
  .regex(/^\d{1,4}([.,]\d{1,6})?$/, "Kurs: bis 4 Vorkomma- und 6 Nachkommastellen")
  .transform((s, ctx) => {
    try {
      return parseRateMicros(s);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: e instanceof Error ? e.message : "Kurs ungültig" });
      return z.NEVER;
    }
  });

/** IBAN-Eingabe (BT-84): Leerzeichen raus, Grossbuchstaben, MOD-97-10-Pruefsumme. Leer bleibt erlaubt.
 * Nur fuer Eingaben — Snapshot-Schemas festgeschriebener Belege bleiben bewusst ungeprueft. */
const ibanInput = z
  .string()
  .optional()
  .transform((s) => (s ? normalizeIban(s) : s))
  .refine((s) => !s || isValidIban(s), "Ungültige IBAN");

/** Glaeubiger-ID (BT-90): normalisiert, Pruefziffer. Leer bleibt erlaubt. */
export const creditorIdInput = z
  .string()
  .optional()
  .transform((s) => (s ? normalizeCreditorId(s) : s))
  .refine((s) => !s || isValidCreditorId(s), "Ungültige Gläubiger-ID (Format oder Prüfziffer).");

/** Lastschriftmandat am Kunden (Phase 18e). */
export const customerDirectDebitFields = {
  sepaMandateReference: z
    .string()
    .trim()
    .refine((v) => v === "" || isValidMandateReference(v), "Ungültige Mandatsreferenz (max. 35 Zeichen, A–Z a–z 0–9 + ? / - : ( ) . , ').")
    .nullable()
    .optional(),
  sepaMandateSignedAt: z.coerce.date().nullable().optional(),
  sepaDebitIban: ibanInput.nullable().optional(),
  sepaDebitAccountName: z.string().trim().max(70).nullable().optional(),
};

/** Paarpruefung Mandat: irgendein Feld gesetzt -> Mandatsreferenz UND IBAN Pflicht. */
export function customerDirectDebitProblems(v: {
  sepaMandateReference?: string | null;
  sepaDebitIban?: string | null;
  sepaMandateSignedAt?: Date | null;
  sepaDebitAccountName?: string | null;
}): { path: string; message: string }[] {
  const ref = v.sepaMandateReference?.trim();
  const iban = v.sepaDebitIban?.trim();
  const any = Boolean(ref || iban || v.sepaMandateSignedAt || v.sepaDebitAccountName?.trim());
  if (!any) return [];
  const out: { path: string; message: string }[] = [];
  if (!ref) out.push({ path: "sepaMandateReference", message: "Zum Lastschriftmandat gehört eine Mandatsreferenz." });
  if (!iban) out.push({ path: "sepaDebitIban", message: "Zum Lastschriftmandat gehört die IBAN des belasteten Kontos." });
  return out;
}

/** Kartennummer-Eingabe: leer -> null, sonst nur die letzten 4 Ziffern; Meldungen ohne Eingabewert. */
export const cardPanInputSchema = z.string().transform((raw, ctx) => {
  if (raw.trim() === "") return null;
  const r = truncatePanInput(raw);
  if (r.ok) return r.last4;
  const message =
    r.reason === "zu-lang"
      ? "Bitte nie die vollständige Kartennummer erfassen – nur die letzten 4 Ziffern."
      : r.reason === "zu-kurz"
        ? "Bitte mindestens die letzten 4 Ziffern der Kartennummer angeben."
        : "Die Kartennummer darf nur Ziffern (und Platzhalter wie *) enthalten.";
  ctx.addIssue({ code: "custom", message });
  return z.NEVER;
});

export const invoiceCardFields = {
  cardPanTruncated: cardPanInputSchema.nullable().optional(),
  cardNetwork: z.string().trim().regex(CARD_NETWORK_PATTERN, "Ungültiges Kartennetz.").nullable().optional(),
  cardHolderName: z.string().trim().max(70).nullable().optional(),
};

/** Lastschrift-Snapshot am Beleg (BG-19/BT-89..91); mandateSignedAt als YYYY-MM-DD. */
export const directDebitSnapshotSchema = z.object({
  creditorId: z.string().min(1),
  mandateReference: z.string().min(1),
  mandateSignedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  debtorIban: z.string().min(1),
  debtorAccountName: z.string().nullable(),
});
export type DirectDebitSnapshot = z.infer<typeof directDebitSnapshotSchema>;

// ── Enumerationen ────────────────────────────────────────────────────────
export const TaxScheme = z.enum([
  "REGULAR",
  "KLEINUNTERNEHMER",
  "DIFFERENZ",
  "REVERSE_CHARGE",
  "IG_LIEFERUNG",
  "IG_LEISTUNG",
  // Phase 12b — steuerfreie Ausfuhrlieferung ins Drittland
  // (§ 4 Nr. 1 Buchst. a i. V. m. § 6 UStG), Kategorie G.
  "AUSFUHR",
  // Dienstleistung an Empfaenger im Drittland: nicht im Inland steuerbar (§ 3a UStG),
  // Kategorie O (UNTDID 5305) / VATEX-EU-O. "G" bleibt Warenlieferungen vorbehalten.
  "NICHT_STEUERBAR",
]);
export type TaxScheme = z.infer<typeof TaxScheme>;

// UNTDID 5305. "O" (nicht steuerbar) wird vom Schema NICHT_STEUERBAR gewaehlt (siehe
// defaultCategoryForScheme).
export const TaxCategory = z.enum(["S", "AE", "K", "G", "E", "Z", "O"]);
export type TaxCategory = z.infer<typeof TaxCategory>;

// Phase 12c: keine Literal-Union mehr — die zulaessige Menge ist org-abhaengig und wird
// von assertAllowedTaxRates geprueft, nicht von Zod.
export const TaxRate = taxRateSchema;

// Positionstyp (Phase 4b) — HEADING/TEXT/SUBTOTAL tragen nie Betraege, gehen nie in
// Summen, XML oder Steuerberechnung (Lastenheft §8: kein Menge-0-Workaround).
export const LineType = z.enum(["ITEM", "HEADING", "TEXT", "SUBTOTAL"]);
export type LineType = z.infer<typeof LineType>;

export const CustomerType = z.enum(["BUSINESS", "CONSUMER"]);
// PARTIAL/DOWNPAYMENT/FINAL (Phase 5, §13-15 UStG): Teil-, Abschlags- und
// Schlussrechnung — jeweils eigenstaendige, festschreibbare Rechnungen (GoBD-Kette wie
// INVOICE/CREDIT_NOTE/CORRECTION), nur mit zusaetzlicher Quellreferenz (sourceType/
// sourceId, siehe unten) und ggf. Abzugsbloecke (FinalInvoiceDeduction).
export const InvoiceType = z.enum(["INVOICE", "CREDIT_NOTE", "CORRECTION", "PARTIAL", "DOWNPAYMENT", "FINAL"]);
export const DocType = z.enum(["ANGEBOT", "AUFTRAGSBESTAETIGUNG", "PROFORMA", "INVOICE", "CREDIT_NOTE", "DUNNING", "DELIVERY_NOTE", "CUSTOMER", "PRODUCT"]);
// Codes kommen aus der Tabelle PaymentMethod (Stammdaten je Organisation); die
// Pruefung auf Existenz/Zugehoerigkeit erfolgt in recordPayment, nicht hier.
export const PaymentMethod = z.string().min(1).max(40);

// ── Beleg-Snapshots (Phase 0) ────────────────────────────────────────────────
// Feldgenau identisch mit MapInput.org / MapInput.customer in src/lib/einvoice/mapper.ts.
// Ein Unit-Test prueft die Schluesselmengen gegeneinander.
export const SnapshotSource = z.enum(["FINALIZE", "CREATE", "MIGRATION", "INHERITED", "SENT"]);
export type SnapshotSource = z.infer<typeof SnapshotSource>;

export const sellerSnapshotSchema = z.object({
  legalName: z.string(),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  postalCode: z.string(),
  city: z.string(),
  country: z.string(),
  vatId: z.string().nullable(),
  taxNumber: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  electronicAddress: z.string().nullable(),
  // Phase 17a (BT-34): EAS-Code zur elektronischen Adresse. Optional — Alt-Snapshots kennen den
  // Schluessel nicht (dann EM, wie bisher); NULL = EM.
  electronicAddressScheme: z.string().nullable().optional(),
  iban: z.string().nullable(),
  bic: z.string().nullable(),
  bankName: z.string().nullable(),
  accountHolder: z.string().nullable(),
});
export type SellerSnapshot = z.infer<typeof sellerSnapshotSchema>;

const snapshotAddressSchema = z.object({
  type: z.enum(["BILLING", "SHIPPING", "OTHER"]),
  label: z.string().nullable(),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  postalCode: z.string(),
  city: z.string(),
  countryCode: z.string(),
});

export const buyerSnapshotSchema = z.object({
  name: z.string(),
  contactName: z.string().nullable(),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  postalCode: z.string(),
  city: z.string(),
  countryCode: z.string(),
  vatId: z.string().nullable(),
  email: z.string().nullable(),
  leitwegId: z.string().nullable(),
  // Phase 8a (§29): die AM BELEG gewaehlte Rechnungs-/Lieferadresse (CustomerAddress),
  // strukturiert zusaetzlich zu den flachen addressLine1-Feldern oben (die weiterhin die
  // fuer PDF/XML massgebliche Adresse tragen). Optional/ohne Default, damit buildBuyerSnapshot
  // dieses Feld nur setzt, wenn der Aufrufer eine Adresse mitgibt — Alt-Snapshots (Phase 0-7)
  // und Aufrufer ohne Adressauswahl bleiben unveraendert (Object.keys-Kompatibilitaet,
  // siehe test/unit/snapshot.test.ts "Schluesselmengen").
  address: snapshotAddressSchema.nullable().optional(),
  // Fix-Welle B2: die am Lieferschein gewaehlte Lieferadresse — EIGENER Schluessel, damit
  // die flachen addressLine1-Felder oben (BG-8, Rechnungsadresse des Kaeufers) auf dem
  // Kundenstamm/Default-BILLING bleiben, statt (wie zuvor faelschlich) die Lieferadresse
  // zu tragen. Nur bei Lieferscheinen mit gewaehlter Lieferadresse gesetzt.
  shippingAddress: snapshotAddressSchema.nullable().optional(),
  // Phase 8a (§31): Werte der Kunden-Zusatzfelder zum Snapshot-Zeitpunkt. Optional aus
  // demselben Grund wie `address`.
  customFields: z.record(z.string(), z.unknown()).optional(),
  // Fix-Welle (Abschluss-Review Phase 11b, Block 3): Kundennummer (Customer.customerNumber,
  // Phase 7 §34) fuers PDF-Meta "Ihre Kundennummer" — kein XML-Feld. Optional aus
  // demselben Grund wie `address`/`shippingAddress`/`customFields` (Object.keys-
  // Kompatibilitaet, siehe test/unit/snapshot.test.ts "Schluesselmengen": `buildBuyerSnapshot`
  // setzt das Feld nur, wenn der Aufrufer es mitgibt).
  customerNumber: z.string().nullable().optional(),
  // Phase 17a: zum Festschreiben aufgeloeste elektronische Adresse des Kaeufers (BT-49) und
  // Registrierungskennung (BT-47). Optional: Alt-Snapshots ohne Schluessel -> EM mit E-Mail.
  endpoint: z.object({ scheme: z.string(), id: z.string() }).nullable().optional(),
  legalRegistrationId: z.string().nullable().optional(),
});
export type BuyerSnapshot = z.infer<typeof buyerSnapshotSchema>;

// Phase 8a (§30): Snapshot des am Beleg gewaehlten Ansprechpartners (ContactPerson).
// NULL/kein Objekt = kein Ansprechpartner gewaehlt — anders als Seller/Buyer bewusst kein
// Pflichtfeld auf dem Beleg.
export const contactSnapshotSchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  role: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
});
export type ContactSnapshot = z.infer<typeof contactSnapshotSchema>;

// Feldgenau identisch mit dem JSON aus src/domain/invoice/finalize.ts (paymentMethodSnapshotJson).
export const paymentMethodSnapshotSchema = z.object({
  code: z.string(),
  name: z.string(),
  invoiceText: z.string().nullable(),
  untdidCode: z.string(),
  bankIban: z.string().nullable(),
  bankBic: z.string().nullable(),
  bankName: z.string().nullable(),
});
export type PaymentMethodSnapshot = z.infer<typeof paymentMethodSnapshotSchema>;

// taxBreakdownJson (Invoice.taxBreakdownJson) — Alt-Belege ohne Beleganpassung (Phase 4a)
// kennen baseNetCents/allowanceCents/chargeCents noch nicht: Default 0 bzw. netCents.
export const taxBreakdownEntrySchema = z
  .object({
    taxCategory: z.string(),
    taxRate: z.number(),
    netCents: z.number(),
    taxCents: z.number(),
    baseNetCents: z.number().optional(),
    allowanceCents: z.number().default(0),
    chargeCents: z.number().default(0),
  })
  .transform((e) => ({ ...e, baseNetCents: e.baseNetCents ?? e.netCents }));
export const taxBreakdownSchema = z.array(taxBreakdownEntrySchema);
export type TaxBreakdownEntrySnapshot = z.infer<typeof taxBreakdownEntrySchema>;

// ── Stammdaten ───────────────────────────────────────────────────────────
/** Phase 17a: EAS-Schemacode (BR-CL-25) — nur Codes der Liste. */
const easCodeSchema = z.string().refine((c) => EAS_CODES.includes(c), { message: "Unbekannter EAS-Schemacode." });

export const organizationFieldsSchema = z.object({
  legalName: z.string().min(1),
  ownerName: z.string().trim().max(120).optional(),
  addressLine1: z.string().min(1),
  addressLine2: z.string().optional(),
  postalCode: z.string().min(1),
  city: z.string().min(1),
  country: z.string().length(2).default("DE"),
  email: z.email().optional().or(z.literal("")),
  phone: z.string().optional(),
  website: z.string().optional(),
  taxNumber: z.string().optional(),
  vatId: z.string().optional(),
  kuIdNr: z.string().optional(),
  smallBusiness: z.boolean().default(false),
  defaultTaxScheme: TaxScheme.default("REGULAR"),
  iban: ibanInput,
  bic: z.string().optional(),
  bankName: z.string().optional(),
  // Phase 18e (BT-90): SEPA-Glaeubiger-ID.
  sepaCreditorId: creditorIdInput,
  // Fix (Kontoinhaber): leer = Firmenname (legalName) als Fallback in GiroCode/Fusszeile/
  // E-Rechnung (BT-85 PayeeFinancialAccount/Name), siehe mapper.ts/footer.ts.
  accountHolder: z.string().trim().max(120).nullable().optional(),
  electronicAddress: z.string().optional(),
  // Phase 17a (BT-34): EAS-Code zur E-Rechnung-Adresse; leer = EM (E-Mail).
  electronicAddressScheme: easCodeSchema.optional(),
});
export const organizationSchema = organizationFieldsSchema.superRefine((v, ctx) => {
  if (v.electronicAddress) {
    const problem = validateEndpoint(v.electronicAddressScheme ?? "EM", v.electronicAddress);
    if (problem) ctx.addIssue({ code: "custom", path: ["electronicAddress"], message: problem });
  } else if (v.electronicAddressScheme) {
    ctx.addIssue({ code: "custom", path: ["electronicAddress"], message: "Schema ohne Adresse: bitte auch die E-Rechnung-Adresse angeben." });
  }
});
export type OrganizationInput = z.infer<typeof organizationSchema>;

export const customerFieldsSchema = z.object({
  type: CustomerType.default("BUSINESS"),
  name: z.string().min(1),
  contactName: z.string().optional(),
  addressLine1: z.string().min(1),
  addressLine2: z.string().optional(),
  postalCode: z.string().min(1),
  city: z.string().min(1),
  countryCode: z.string().length(2).default("DE"),
  email: z.email().optional().or(z.literal("")),
  phone: z.string().optional(),
  vatId: z.string().optional(),
  leitwegId: z.string().optional(),
  peppolId: z.string().optional(),
  // Phase 17a (BT-49): EAS-Code zur Peppol-ID; Pflicht, sobald eine Peppol-ID gesetzt ist.
  peppolScheme: easCodeSchema.optional(),
  // Phase 17a (BT-47): Handelsregisternummer o. ae. — Ersatz fuer die USt-IdNr. bei Reverse Charge.
  legalRegistrationId: z.string().trim().max(100).optional(),
  // S1 (Fix-Welle Phase 7): null/fehlend = kein Kunden-Override (kaskadiert auf
  // Zahlungsmethode -> DocumentSettings.invoiceDueDays -> 14, siehe invoice/create.ts).
  defaultPaymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  defaultPaymentMethodId: z.string().optional(),
  // Phase 7, §34 — frei editierbar; bleibt leer -> assignCustomerNumber bei der Anlage.
  customerNumber: z.string().max(30).optional(),
  notes: z.string().optional(),
  // Phase 16d: bevorzugter Versandkanal fuer Mahnungen (Stufe "CUSTOMER" folgt diesem Wert); ohne Angabe unveraendert.
  deliveryChannel: z.enum(["EMAIL", "POST", "EMAIL_AND_POST"]).optional(),
  // Online-Zahlung: NULL/fehlt = Voreinstellung der Organisation, NONE = nie ein Bezahllink.
  onlinePaymentProvider: onlineProviderChoiceSchema.nullable().optional(),
  ...customerDirectDebitFields,
});
/** Paarpruefung Peppol-ID/Schema (Phase 17a); fuer create und gemergten PATCH-Zustand. */
export function customerEndpointProblems(v: { peppolId?: string | null; peppolScheme?: string | null }): { path: "peppolId" | "peppolScheme"; message: string }[] {
  const id = v.peppolId?.trim();
  if (!id) return [];
  if (!v.peppolScheme) return [{ path: "peppolScheme", message: "Zur Peppol-ID gehört ein Schemacode." }];
  const problem = validateEndpoint(v.peppolScheme, id);
  return problem ? [{ path: "peppolId", message: problem }] : [];
}
export const customerSchema = customerFieldsSchema.superRefine((v, ctx) => {
  for (const p of customerEndpointProblems(v)) ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
  for (const p of customerDirectDebitProblems(v)) ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
});
export type CustomerInput = z.infer<typeof customerSchema>;

/** Obergrenze des Langtexts einer Position; gilt auch fuer die Artikelbeschreibung, die dorthin uebernommen wird. */
export const LONG_TEXT_MAX = 5000;

export const productSchema = z.object({
  name: z.string().min(1),
  description: z
    .string()
    .max(LONG_TEXT_MAX, `Beschreibung: höchstens ${LONG_TEXT_MAX} Zeichen`)
    .optional()
    .describe("Beschreibung; wird bei der Artikelauswahl im Editor und per productName (MCP) in den Langtext der Position übernommen"),
  // Frei vergebene Artikelnummer (Phase 4b) — wird als Snapshot in Positionen uebernommen,
  // kein Live-Bezug zum Produktstamm.
  articleNumber: z.string().max(60).optional(),
  unit: z.string().default("C62"),
  netPriceCents: z.number().int().describe("Preis je Einheit in Cent; netto, bei priceIncludesTax der Endpreis"),
  priceIncludesTax: z.boolean().optional().describe("true: Der Preis ist der Endpreis. Ohne Angabe beim Anlegen true für Kleinunternehmer (§ 19 UStG), sonst false; beim Ändern unverändert"),
  taxRate: TaxRate.default(19),
  taxCategory: TaxCategory.default("S"),
  differential: z.boolean().default(false),
  // Phase 16e: OSS-Kategorie; ohne Angabe DB-Default NONE (Create) bzw. unveraendert (Update).
  ossCategory: OssCategorySchema.optional().describe("OSS-Kategorie (NONE | GOODS_DISTANCE | ELECTRONIC_SERVICE); wird beim Anlegen einer Position als Snapshot übernommen"),
  ...productStockFields,
});
export type ProductInput = z.infer<typeof productSchema>;

// ── Rechnung ─────────────────────────────────────────────────────────────
// lineType default "ITEM" haelt bestehende Aufrufer (ohne das Feld) abwaertskompatibel.
export const invoiceLineBaseShape = {
    lineType: LineType.default("ITEM"),
    productId: z.string().optional(),
    description: z.string().min(1),
    // Rich-Text-Langbeschreibung (Markdown-Teilmenge, §9) — optionaler Zusatztext zur Position.
    descriptionLong: z.string().max(LONG_TEXT_MAX).optional(),
    // Artikelnummer-Snapshot zum Erfassungszeitpunkt (unabhaengig vom Produktstamm).
    articleNumber: z.string().max(60).optional(),
    quantityMilli: z.number().int(),
    unit: z.string().default("C62"),
    unitNetPriceCents: z.number().int(),
    // Phase 18f: Einzelpreis in tausendstel Cent (z. B. 0,002 EUR = 200); gesetzt -> fuehrend,
    // unitNetPriceCents muss dann die kaufmaennische Rundung davon sein.
    unitNetPriceMilliCents: z.number().int().min(0).max(MAX_UNIT_PRICE_MILLI_CENTS).nullable().optional(),
    // Phase 18f: Leistungszeitraum der Position (BG-26); nur beidseitig, Start <= Ende.
    servicePeriodStart: z.coerce.date().optional(),
    servicePeriodEnd: z.coerce.date().optional(),
    taxRate: TaxRate,
    discountPermille: z.number().int().min(0).max(1000).default(0),
    discountCents: z.number().int().nonnegative().default(0),
    // Phase 16e: OSS-Kategorie der Position; ohne Angabe aus dem Produkt (Snapshot beim Speichern).
    ossCategory: OssCategorySchema.optional(),
};

const refineInvoiceLine = (
  line: {
    lineType: z.infer<typeof LineType>;
    quantityMilli: number;
    unitNetPriceCents: number;
    unitNetPriceMilliCents?: number | null;
    servicePeriodStart?: Date;
    servicePeriodEnd?: Date;
    discountPermille: number;
    discountCents: number;
    taxRate: number;
  },
  ctx: z.RefinementCtx<typeof line>,
): void => {
    const milli = line.unitNetPriceMilliCents;
    if (milli !== null && milli !== undefined && line.lineType === "ITEM") {
      const expected = milliCentsToCents(milli);
      if (line.unitNetPriceCents !== expected) {
        ctx.addIssue({
          code: "custom",
          message: `Einzelpreis in Cent muss ${expected} sein (Rundung des Preises in tausendstel Cent)`,
          path: ["unitNetPriceCents"],
        });
      }
    }
    const { servicePeriodStart: periodStart, servicePeriodEnd: periodEnd } = line;
    if ((periodStart === undefined) !== (periodEnd === undefined)) {
      ctx.addIssue({ code: "custom", message: "Leistungszeitraum nur mit Beginn und Ende", path: [periodStart === undefined ? "servicePeriodStart" : "servicePeriodEnd"] });
    } else if (periodStart !== undefined && periodEnd !== undefined && periodStart.getTime() > periodEnd.getTime()) {
      ctx.addIssue({ code: "custom", message: "Leistungszeitraum: Beginn darf nicht nach dem Ende liegen", path: ["servicePeriodEnd"] });
    }
    if (line.lineType === "ITEM") {
      if (line.quantityMilli === 0) {
        ctx.addIssue({ code: "custom", message: "Menge darf nicht 0 sein", path: ["quantityMilli"] });
      }
      return;
    }
    // Nicht-ITEM (HEADING/TEXT/SUBTOTAL): keine Betraege — kein Menge-0-Workaround
    // fuers Rechnen (Lastenheft §8), diese Zeilen gehen nie in Summen/XML/Steuer.
    if (line.quantityMilli !== 0) {
      ctx.addIssue({ code: "custom", message: "Menge muss bei Nicht-Positionszeilen 0 sein", path: ["quantityMilli"] });
    }
    if (line.unitNetPriceCents !== 0) {
      ctx.addIssue({ code: "custom", message: "Einzelpreis muss bei Nicht-Positionszeilen 0 sein", path: ["unitNetPriceCents"] });
    }
    if (milli !== null && milli !== undefined && milli !== 0) {
      ctx.addIssue({ code: "custom", message: "Einzelpreis muss bei Nicht-Positionszeilen 0 sein", path: ["unitNetPriceMilliCents"] });
    }
    if (periodStart !== undefined || periodEnd !== undefined) {
      ctx.addIssue({ code: "custom", message: "Leistungszeitraum nur bei Positionszeilen", path: ["servicePeriodStart"] });
    }
    if (line.discountPermille !== 0) {
      ctx.addIssue({ code: "custom", message: "Rabatt muss bei Nicht-Positionszeilen 0 sein", path: ["discountPermille"] });
    }
    if (line.discountCents !== 0) {
      ctx.addIssue({ code: "custom", message: "Rabatt muss bei Nicht-Positionszeilen 0 sein", path: ["discountCents"] });
    }
    if (line.taxRate !== 0) {
      ctx.addIssue({ code: "custom", message: "Steuersatz muss bei Nicht-Positionszeilen 0 sein", path: ["taxRate"] });
    }
  };

export const invoiceLineInputSchema = z
  .object({ ...invoiceLineBaseShape, taxCategory: TaxCategory.default("S") })
  .superRefine(refineInvoiceLine);

/** Wie invoiceLineInputSchema, aber OHNE Default fuer die Kategorie: Boundaries mit
 *  Steuerschema leiten sie aus dem Schema ab (resolveLineCategories), explizite Werte bleiben. */
export const invoiceLineDerivableSchema = z
  .object({ ...invoiceLineBaseShape, taxCategory: TaxCategory.optional() })
  .superRefine(refineInvoiceLine);

/**
 * Abo-Zeile (Phase 18f): wie `invoiceLineDerivableSchema`, zusaetzlich Zeilen-Id (Bearbeiten
 * haelt die Id stabil), Abrechnungsart und Anzeigeeinheit des Verbrauchs. USAGE-Zeilen haben
 * Menge 0 — die Menge ergibt sich beim Lauf aus der Summe der offenen Verbraeuche.
 */
export const recurringLineInputSchema = z
  .object({
    ...invoiceLineBaseShape,
    taxCategory: TaxCategory.optional(),
    id: z.string().trim().min(1).max(64).optional(),
    // Bewusst ohne Default (Output-Typ bleibt fuer Bestandsaufrufer kompatibel); fehlend = FIXED.
    billing: z.enum(["FIXED", "USAGE"]).optional(),
    usageUnitLabel: z.string().trim().min(1).max(40).optional(),
  })
  .superRefine((line, ctx) => {
    if (line.billing !== "USAGE") {
      refineInvoiceLine(line, ctx);
      return;
    }
    if (line.lineType !== "ITEM") {
      ctx.addIssue({ code: "custom", message: "Verbrauchsabrechnung nur bei Positionszeilen", path: ["billing"] });
      return;
    }
    if (line.quantityMilli !== 0) {
      ctx.addIssue({ code: "custom", message: "Menge ergibt sich aus dem Verbrauch", path: ["quantityMilli"] });
    }
    // Restliche Preis-/Rabattregeln wie bei jeder Position (Menge 0 ist hier gewollt).
    refineInvoiceLine({ ...line, quantityMilli: 1 }, ctx);
  });
export type RecurringLineInput = z.infer<typeof recurringLineInputSchema>;

/** Fehlende Positions-Kategorien aus dem Steuerschema ableiten (gleiche Funktion wie Editor/MCP). */
export function resolveLineCategories<L extends { taxCategory?: z.infer<typeof TaxCategory> }>(
  lines: readonly L[],
  scheme: z.infer<typeof TaxScheme>,
): (L & { taxCategory: z.infer<typeof TaxCategory> })[] {
  const fallback = defaultCategoryForScheme(scheme);
  return lines.map((l) => ({ ...l, taxCategory: l.taxCategory ?? fallback }));
}

export type InvoiceLineInput = z.infer<typeof invoiceLineInputSchema>;

/**
 * Teil-Update eines Belegs: `null` leert das Feld, Weglassen laesst es unveraendert. Beim Anlegen bleibt
 * `null` unzulaessig (dort heisst "weggelassen", dass Kundenvorgabe bzw. Vorlage greifen).
 */
function clearable<Shape extends Record<string, z.ZodTypeAny>, K extends keyof Shape & string>(
  shape: Shape,
  keys: readonly K[],
): { [P in K]: z.ZodOptional<z.ZodNullable<Shape[P]>> } {
  return Object.fromEntries(keys.map((k) => [k, shape[k].nullable().optional()])) as unknown as { [P in K]: z.ZodOptional<z.ZodNullable<Shape[P]>> };
}

// ── Beleg-Rabatt/-Aufschlag + Skonto (Phase 4a) ─────────────────────────────
// Gemeinsame Felder fuer Rechnung, Geschaeftsdokument und deren Update-Varianten.
// Skonto-Ziel 2 ist nur zusammen mit Ziel 1 und mit laengerer Frist zulaessig
// (sonst ergibt "2. Skonto" keinen Sinn — Ziel 1 muesste immer die kuerzere,
// hoehere Skontostufe sein).
// Phase 8a (§28): documentDiscountPermille/documentDiscountCents bewusst OHNE `.default(0)`
// (wie `currency` oben) — Customer.defaultDiscountPermille soll bei CREATE greifen, wenn
// BEIDE Rabattfelder fehlen (Task-2-Facts). Mit `.default(0)` koennte die Domain "nicht
// gesetzt" nie von "explizit 0" unterscheiden. documentChargePermille/-Cents kennen keine
// Kundenvorgabe und behalten `.default(0)`. `.partial()` (updateInvoiceSchema/
// updateDocumentSchema) macht ohnehin alle Felder optional — dieser Wechsel aendert dort
// nichts am beobachtbaren Verhalten (input.xyz !== undefined wird bereits so ausgewertet).
const documentAdjustmentFields = {
  documentDiscountPermille: z.number().int().min(0).max(1000).optional(),
  documentDiscountCents: z.number().int().nonnegative().optional(),
  documentChargePermille: z.number().int().min(0).max(1000).default(0),
  documentChargeCents: z.number().int().nonnegative().default(0),
  documentChargeReason: z.string().max(500).optional(),
};

const skontoFields = {
  skonto1Permille: z.number().int().min(1).max(1000).optional(),
  skonto1Days: z.number().int().min(1).max(365).optional(),
  skonto2Permille: z.number().int().min(1).max(1000).optional(),
  skonto2Days: z.number().int().min(1).max(365).optional(),
  paymentMethodId: z.string().optional(),
};

interface SkontoTargets {
  skonto1Permille?: number | null;
  skonto1Days?: number | null;
  skonto2Permille?: number | null;
  skonto2Days?: number | null;
}

// `null` (nur beim Teil-Update) leert das Ziel und zaehlt hier wie "nicht angegeben".
function refineSkontoTargets<T extends SkontoTargets>(raw: T, ctx: z.RefinementCtx<T>): void {
  const input = {
    skonto1Permille: raw.skonto1Permille ?? undefined,
    skonto1Days: raw.skonto1Days ?? undefined,
    skonto2Permille: raw.skonto2Permille ?? undefined,
    skonto2Days: raw.skonto2Days ?? undefined,
  };
  const hasSkonto1 = input.skonto1Permille !== undefined || input.skonto1Days !== undefined;
  const hasSkonto2 = input.skonto2Permille !== undefined || input.skonto2Days !== undefined;

  if (hasSkonto1 && (input.skonto1Permille === undefined || input.skonto1Days === undefined)) {
    ctx.addIssue({ code: "custom", message: "Skonto 1 benötigt Prozentsatz UND Tage.", path: ["skonto1Days"] });
  }
  if (hasSkonto2) {
    if (input.skonto2Permille === undefined || input.skonto2Days === undefined) {
      ctx.addIssue({ code: "custom", message: "Skonto 2 benötigt Prozentsatz UND Tage.", path: ["skonto2Days"] });
    }
    if (!hasSkonto1 || input.skonto1Days === undefined) {
      ctx.addIssue({ code: "custom", message: "Skonto 2 ist nur zusammen mit Skonto 1 zulässig.", path: ["skonto2Days"] });
    } else if (input.skonto2Days !== undefined && input.skonto2Days <= input.skonto1Days) {
      ctx.addIssue({ code: "custom", message: "Die Frist von Skonto 2 muss länger sein als die von Skonto 1.", path: ["skonto2Days"] });
    }
    // G-Refine: Skonto 2 ist das SPAETERE, GUENSTIGERE Ziel — laengere Frist bei
    // niedrigerem Satz. Ohne diese Regel liesse sich ein Ziel 2 eintragen, das einen
    // hoeheren oder gleichen Skontosatz bei laengerer Frist gewaehrt (wirtschaftlich
    // widersinnig, verwirrt den Zahlungsvorschlag in detectSkonto).
    if (
      input.skonto1Permille !== undefined &&
      input.skonto2Permille !== undefined &&
      input.skonto2Permille >= input.skonto1Permille
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Der Prozentsatz von Skonto 2 muss niedriger sein als der von Skonto 1.",
        path: ["skonto2Permille"],
      });
    }
  }
}

// Gemeinsame Kopffelder fuer createInvoiceSchema/updateInvoiceSchema (Phase 4b: Betreff,
// Bestellnummer, interne Referenz, Ansprechpartner, Rechnungs-/Lieferadresse — analog
// den Feldern, die Quote seit Phase 3a traegt).
export const invoiceHeaderFields = {
  customerId: z.string().min(1),
  type: InvoiceType.default("INVOICE"),
  taxScheme: TaxScheme.default("REGULAR"),
  // Phase 7 Fix-Runde 1: ohne explizite Angabe greift DocumentSettings.defaultCurrency
  // (Selbstheilung), zuletzt "EUR" — bewusst KEIN `.default()`, sonst koennte die
  // Domain "nicht gesetzt" nicht von "EUR" unterscheiden.
  currency: currencyCodeSchema.optional(),
  issueDate: z.coerce.date().optional(),
  deliveryDate: z.coerce.date().optional(),
  deliveryStart: z.coerce.date().optional(),
  deliveryEnd: z.coerce.date().optional(),
  dueDate: z.coerce.date().optional(),
  buyerReference: z.string().optional(),
  subject: z.string().max(200).optional(),
  orderNumber: z.string().max(100).optional(),
  internalReference: z.string().max(100).optional(),
  // Rein intern, nie auf dem Beleg; die einzigen Angaben, die auch nach dem Festschreiben aenderbar bleiben.
  costCenterId: costCenterIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  // Fix-Welle (K2): explizit als null sendbar — der Client sendet null, wenn das Feld
  // im Editor geleert wurde, damit der Server die Referenz aktiv entfernt statt sie
  // unveraendert zu lassen (Zod-Boundary, Domain siehe invoice/update.ts).
  contactPersonId: z.string().nullable().optional(),
  billingAddressId: z.string().nullable().optional(),
  shippingAddressId: z.string().nullable().optional(),
  notes: z.string().optional(),
  paymentTerms: z.string().optional(),
  headerText: z.string().max(5000).optional(),
  footerText: z.string().max(5000).optional(),
  internalNotes: z.string().optional(), // nur intern, nie im Beleg
  /** § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 S. 5 UStG — Hinweis auf die zweijaehrige
   *  Aufbewahrungspflicht des privaten Empfaengers bei Bauleistungen am Grundstueck. */
  consumerRetentionHint: z.boolean().optional(),
  /** § 286 Abs. 3 BGB: Verzugshinweis fuer Verbraucher; null = automatisch (Kundentyp und Einstellung). */
  consumerDefaultNotice: z.boolean().nullable().optional(),
  /** Phase 16b: Belegsprache; ohne Angabe die Sprache des Kunden (Snapshot am Beleg). */
  language: DocLanguageSchema.optional(),
  /** Phase 16b: Kurs je Beleg manuell (Einheiten Fremdwaehrung je 1 EUR, z. B. "1,25"); null loescht. */
  fxOverrideRate: rateDecimalSchema.nullable().optional(),
  ...documentAdjustmentFields,
  ...skontoFields,
  // Phase 18e: Kartenzahlung (BG-18), nur gekuerzte Nummer.
  ...invoiceCardFields,
};

export const createInvoiceSchema = z
  .object({
    ...invoiceHeaderFields,
    lines: z.array(invoiceLineDerivableSchema).min(1),
  })
  .superRefine(refineSkontoTargets)
  .transform((v) => ({ ...v, lines: resolveLineCategories(v.lines, v.taxScheme) }));
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;

/** Kopffelder, die ein Teil-Update der Rechnung mit `null` leeren kann (auch fuer die OpenAPI-Beschreibung). */
export const invoiceClearableFields = clearable(invoiceHeaderFields, [
  "deliveryDate",
  "deliveryStart",
  "deliveryEnd",
  "dueDate",
  "buyerReference",
  "subject",
  "orderNumber",
  "internalReference",
  "notes",
  "paymentTerms",
  "headerText",
  "footerText",
  "internalNotes",
  "documentChargeReason",
  "skonto1Permille",
  "skonto1Days",
  "skonto2Permille",
  "skonto2Days",
  "paymentMethodId",
]);

/** Zusatzfelder einer Position beim Teil-Update der Rechnung. */
export const invoiceUpdateLineExtra = {
  recurringInvoiceId: z
    .string()
    .nullable()
    .optional()
    .describe("Herkunft der Position (Id des Abos) unverändert zurücksenden; nur Werte, die der Entwurf schon trägt. Ohne Angabe geht die Herkunft verloren"),
};
const invoiceUpdateLineSchema = z
  .object({ ...invoiceLineBaseShape, ...invoiceUpdateLineExtra, taxCategory: TaxCategory.optional() })
  .superRefine(refineInvoiceLine);

// Partial-Update (Phase 4b, src/domain/invoice/update.ts) — nur fuer DRAFT-Rechnungen.
// .partial() auf ...invoiceHeaderFields statt createInvoiceSchema.partial(), weil
// createInvoiceSchema bereits ein ZodEffects (superRefine) ist und .partial() nur auf
// ZodObject existiert.
export const updateInvoiceSchema = z
  .object({
    ...invoiceHeaderFields,
    lines: z.array(invoiceUpdateLineSchema).min(1).optional(),
  })
  .partial()
  // zod 4: .partial() behaelt Defaults -> ein Update ohne Schema/Aufschlag wuerde sie auf
  // REGULAR/0 zuruecksetzen. Beim Teil-Update gilt "nicht gesetzt = unveraendert".
  .extend({
    taxScheme: TaxScheme.optional(),
    documentChargePermille: z.number().int().min(0).max(1000).optional(),
    documentChargeCents: z.number().int().nonnegative().optional(),
    ...invoiceClearableFields,
  })
  // Fix-Runde 1: `type` (INVOICE/CREDIT_NOTE/CORRECTION) ist beim Bearbeiten eines
  // Entwurfs NICHT aenderbar — die Rechnungsart wird bei der Anlage festgelegt (§14
  // UStG-Belegcharakter haengt daran). .omit NACH .partial(), weil createInvoiceSchema
  // (die Quelle von invoiceHeaderFields) bereits ein ZodEffects ist und .omit nur auf
  // einem ZodObject existiert — updateInvoiceSchema baut sein eigenes ZodObject neu auf.
  .omit({ type: true })
  .superRefine(refineSkontoTargets)
  // Kategorie nur ableiten, wenn das Schema im Body steht; sonst loest die Domain gegen
  // das gespeicherte Schema auf (invoice/update.ts) — daher bleibt taxCategory hier optional.
  .transform((v) => (v.taxScheme !== undefined && v.lines ? { ...v, lines: resolveLineCategories(v.lines, v.taxScheme) } : v));
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;

// ── Teil-, Abschlags- und Schlussrechnungen (Phase 5, §13-15 UStG) ──────────
// mode bestimmt, welches der optionalen Felder Pflicht ist (per superRefine geprueft,
// analog refineSkontoTargets oben): PERCENT/NET_AMOUNT/GROSS_AMOUNT brauchen permille
// bzw. amountCents, POSITIONS lineIds, QUANTITIES quantities.
export const createPartialInvoiceSchema = z
  .object({
    sourceType: z.enum(["QUOTE", "DELIVERY_NOTE"]),
    sourceId: z.string().min(1),
    mode: z.enum(["PERCENT", "NET_AMOUNT", "GROSS_AMOUNT", "POSITIONS", "QUANTITIES"]),
    permille: z.number().int().min(1).max(1000).optional(),
    amountCents: z.number().int().positive().optional(),
    lineIds: z.array(z.string().min(1)).min(1).optional(),
    quantities: z
      .array(z.object({ sourceLineId: z.string().min(1), quantityMilli: z.number().int().positive() }))
      .min(1)
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "PERCENT" && v.permille === undefined) {
      ctx.addIssue({ code: "custom", message: "permille ist bei mode PERCENT erforderlich", path: ["permille"] });
    }
    if ((v.mode === "NET_AMOUNT" || v.mode === "GROSS_AMOUNT") && v.amountCents === undefined) {
      ctx.addIssue({ code: "custom", message: "amountCents ist bei mode NET_AMOUNT/GROSS_AMOUNT erforderlich", path: ["amountCents"] });
    }
    if (v.mode === "POSITIONS" && v.lineIds === undefined) {
      ctx.addIssue({ code: "custom", message: "lineIds ist bei mode POSITIONS erforderlich", path: ["lineIds"] });
    }
    if (v.mode === "QUANTITIES" && v.quantities === undefined) {
      ctx.addIssue({ code: "custom", message: "quantities ist bei mode QUANTITIES erforderlich", path: ["quantities"] });
    }
  });
export type CreatePartialInvoiceInput = z.infer<typeof createPartialInvoiceSchema>;

export const createDownpaymentInvoiceSchema = z
  .object({
    sourceType: z.literal("QUOTE"),
    sourceId: z.string().min(1),
    mode: z.enum(["PERCENT", "AMOUNT"]),
    permille: z.number().int().min(1).max(1000).optional(),
    amountCents: z.number().int().positive().optional(),
    // Nur bei mode AMOUNT relevant: amountCents als Brutto- statt Nettobetrag lesen
    // (Rueckrechnung je Steuersatz-Bucket, src/lib/pricing/partial.ts#splitByTaxRate).
    amountIsGross: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "PERCENT" && v.permille === undefined) {
      ctx.addIssue({ code: "custom", message: "permille ist bei mode PERCENT erforderlich", path: ["permille"] });
    }
    if (v.mode === "AMOUNT" && v.amountCents === undefined) {
      ctx.addIssue({ code: "custom", message: "amountCents ist bei mode AMOUNT erforderlich", path: ["amountCents"] });
    }
  });
export type CreateDownpaymentInvoiceInput = z.infer<typeof createDownpaymentInvoiceSchema>;

export const createFinalInvoiceSchema = z.object({
  sourceType: z.literal("QUOTE"),
  sourceId: z.string().min(1),
});
export type CreateFinalInvoiceInput = z.infer<typeof createFinalInvoiceSchema>;

// ── Geschäftsdokumente (Angebot / Auftragsbestätigung / Proforma) ────────────
export const DocumentKind = z.enum(["ANGEBOT", "AUFTRAGSBESTAETIGUNG", "PROFORMA"]);
export type DocumentKind = z.infer<typeof DocumentKind>;

// Status des Angebots/der Auftragsbestätigung selbst. Die Umwandlung in eine Rechnung
// wird ueber Quote.convertedToInvoiceId nachgehalten, nicht mehr ueber den Status
// (vgl. Backfill-Migration phase3a_documents: vormals "CONVERTED" -> "ACCEPTED").
export const QuoteStatus = z.enum(["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED"]);
export type QuoteStatus = z.infer<typeof QuoteStatus>;

const documentTextFields = {
  language: DocLanguageSchema.optional(),
  subject: z.string().max(200).optional(),
  headerText: z.string().max(5000).optional(),
  footerText: z.string().max(5000).optional(),
  deliveryTerms: z.string().max(2000).optional(),
  paymentTerms: z.string().max(2000).optional(),
  customerReference: z.string().max(200).optional(),
  // Fix-Welle (K2): siehe invoiceHeaderFields — explizit als null sendbar.
  contactPersonId: z.string().nullable().optional(),
  billingAddressId: z.string().nullable().optional(),
};

export const documentObjectSchema = z.object({
  kind: DocumentKind,
  customerId: z.string().min(1),
  taxScheme: TaxScheme.default("REGULAR"),
  // Phase 7 Fix-Runde 1: siehe invoiceHeaderFields — Fallback DocumentSettings.defaultCurrency.
  currency: currencyCodeSchema.optional(),
  validUntil: z.coerce.date().optional(),
  notes: z.string().optional(),
  internalNotes: z.string().optional(),
  // Rein intern, nie auf dem Beleg; auch nach dem Versand aenderbar.
  projectId: projectIdSchema.optional(),
  ...documentTextFields,
  ...documentAdjustmentFields,
  lines: z.array(invoiceLineDerivableSchema).min(1),
});
export const createDocumentSchema = documentObjectSchema.transform((v) => ({ ...v, lines: resolveLineCategories(v.lines, v.taxScheme) }));
export type CreateDocumentInput = z.infer<typeof createDocumentSchema>;

/** Kopffelder, die ein Teil-Update eines Angebots/einer Auftragsbestaetigung mit `null` leeren kann. */
export const documentClearableFields = clearable(documentObjectSchema.shape, [
  "validUntil",
  "notes",
  "internalNotes",
  "subject",
  "headerText",
  "footerText",
  "deliveryTerms",
  "paymentTerms",
  "customerReference",
  "documentChargeReason",
]);

// Kategorie nur bei gesetztem Schema ableiten; sonst loest document/update.ts gegen das gespeicherte Schema auf.
export const updateDocumentSchema = documentObjectSchema.omit({ kind: true }).partial().extend({
  taxScheme: TaxScheme.optional(),
  documentChargePermille: z.number().int().min(0).max(1000).optional(),
  documentChargeCents: z.number().int().nonnegative().optional(),
  ...documentClearableFields,
  lines: z.array(invoiceLineDerivableSchema).min(1).optional(),
}).transform((v) => (v.taxScheme !== undefined && v.lines ? { ...v, lines: resolveLineCategories(v.lines, v.taxScheme) } : v));
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>;

export const convertDocumentSchema = z.object({
  fromType: z.enum(["QUOTE", "INVOICE"]),
  fromId: z.string().min(1),
  toKind: z.enum(["AUFTRAGSBESTAETIGUNG", "INVOICE", "DELIVERY_NOTE"]),
  /** nur fuer DELIVERY_NOTE: Mengen je Quellposition (Default = Restmenge) */
  quantities: z.array(z.object({ sourceLineId: z.string().min(1), quantityMilli: z.number().int().nonnegative() })).optional(),
  deliveryDate: z.coerce.date().optional(),
});
export type ConvertDocumentInput = z.infer<typeof convertDocumentSchema>;

/** Body von POST /api/documents/[id]/convert und /api/invoices/[id]/delivery-note —
 *  fromType/fromId kommen dort aus der URL, nicht aus dem Body (Fix-Runde 1, Befund 2). */
export const convertDocumentBodySchema = convertDocumentSchema.omit({ fromType: true, fromId: true });
export type ConvertDocumentBodyInput = z.infer<typeof convertDocumentBodySchema>;

export const documentStatusActionSchema = z.object({
  action: z.enum(["MARK_SENT", "MARK_ACCEPTED", "MARK_REJECTED", "MARK_DELIVERED", "MARK_CREATED", "CANCEL", "ARCHIVE", "UNARCHIVE"]),
  note: z.string().max(1000).optional(),
});
export type DocumentStatusActionInput = z.infer<typeof documentStatusActionSchema>;

// ── Teilgutschrift ───────────────────────────────────────────────────────────
export const partialCreditSchema = z.object({
  notes: z.string().optional(),
  lines: z
    .array(
      z.object({
        description: z.string().min(1),
        quantityMilli: z.number().int().refine((v) => v !== 0, "Menge darf nicht 0 sein"),
        unit: z.string().default("C62"),
        unitNetPriceCents: z.number().int(),
        /** Einzelpreis in tausendstel Cent; `unitNetPriceCents` ist dann dessen Rundung. */
        unitNetPriceMilliCents: z.number().int().nullish(),
        discountPermille: z.number().int().min(0).max(1000).optional(),
        discountCents: z.number().int().min(0).optional(),
        taxRate: TaxRate,
        /** Ohne Angabe die Kategorie, die die Rechnung zu diesem Steuersatz ausweist. */
        taxCategory: TaxCategory.optional(),
        /** Position der Rechnung, die gutgeschrieben wird. */
        sourceLineId: z.string().min(1).max(64).optional(),
      }),
    )
    .min(1),
  /** Phase 16b: Kurs fuer die Gutschrift, nur wenn das Original (Altbeleg) keinen Kurs-Snapshot hat. */
  fxOverrideRate: rateDecimalSchema.optional(),
});
// ── Storno ──────────────────────────────────────────────────────────────────
export const cancelInvoiceSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  /** Phase 16b: Kurs fuer den Storno, nur wenn das Original (Altbeleg) keinen Kurs-Snapshot hat. */
  fxOverrideRate: rateDecimalSchema.optional(),
});
export type CancelInvoiceInput = z.infer<typeof cancelInvoiceSchema>;

// Phase 18c: Sammel-Storno (je Beleg ein eigener Storno, siehe src/domain/invoice/bulk-cancel.ts).
export { BULK_CANCEL_MAX };
const bulkIds = z.array(z.string().trim().min(1).max(64)).min(1).max(BULK_CANCEL_MAX);
export const bulkCancelSchema = z.object({ ids: bulkIds, reason: z.string().trim().min(1, "Bitte einen Grund angeben.").max(500) });
export const bulkCancelPreviewSchema = z.object({ ids: bulkIds });

/** Sammelversand und Sammel-PDF der Rechnungsliste (hoechstens 50, wie beim Sammel-Storno). */
export const bulkSendPreviewSchema = z.object({ ids: bulkIds });
/** `to` und `logCount` stammen aus der Vorschau: Weicht der Stand ab, wird diese Rechnung nicht gesendet. */
export const bulkSendSchema = z.object({
  items: z
    .array(z.object({ id: z.string().trim().min(1).max(64), to: z.string().trim().min(1).max(320), logCount: z.number().int().min(0) }))
    .min(1)
    .max(BULK_CANCEL_MAX),
});
/** Mehrere Rechnungen als bezahlt markieren (Liste): je Rechnung der volle offene Betrag, siehe src/domain/invoice/bulk-payment.ts. */
export const bulkPaymentSchema = z.object({ ids: bulkIds, paidOn: z.iso.date("Bitte ein gültiges Datum angeben."), method: PaymentMethod });
export type BulkPaymentInput = z.infer<typeof bulkPaymentSchema>;

/** Server-Action `cancelAction` (Storno-Dialog): Formularfelder -> validierte Eingabe. */
export const cancelActionSchema = z.object({
  id: z.string().trim().min(1),
  reason: z.string().trim().max(500).optional(),
  sendAfter: z.boolean(),
  /** Phase 16b: Kurs nur fuer Fremdwaehrungs-Altbelege ohne Kurs-Snapshot (gleiche Grenzen wie REST). */
  fxOverrideRate: rateDecimalSchema.optional(),
});
export type CancelActionInput = z.infer<typeof cancelActionSchema>;

export function parseCancelFormData(formData: FormData): CancelActionInput {
  const reason = formData.get("reason");
  const send = formData.get("sendAfter");
  const fx = formData.get("fxOverrideRate");
  return cancelActionSchema.parse({
    id: formData.get("id"),
    reason: typeof reason === "string" && reason.trim() !== "" ? reason : undefined,
    sendAfter: send === "1" || send === "on" || send === "true",
    fxOverrideRate: typeof fx === "string" && fx.trim() !== "" ? fx : undefined,
  });
}

export type PartialCreditInput = z.infer<typeof partialCreditSchema>;

export const recordPaymentSchema = z.object({
  amountCents: z.number().int().positive(),
  paidAt: z.coerce.date().optional(),
  method: PaymentMethod.default("TRANSFER"),
  reference: z.string().optional(),
  isSkonto: z.boolean().default(false),
  // true: erkannter Skontoabzug wird sofort als zweite Zahlung gebucht (recordPayment).
  applySkonto: z.boolean().default(false),
  // Phase 8b (§42): freie Notiz zur Zahlung (z. B. "per Scheck, Kunde meldete sich").
  note: z.string().max(500).optional(),
});
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

// Phase 18d: Zahlung beim atomaren Anlegen + Festschreiben. Ohne Betrag: offener Betrag nach dem
// Festschreiben (volle Zahlung). Kein Skonto-Abzug (isSkonto/applySkonto werden in der Domain fest gesetzt).
export const atomicPaymentSchema = recordPaymentSchema
  .pick({ paidAt: true, method: true, reference: true, note: true })
  .extend({ amountCents: z.number().int().positive().optional() });
export type AtomicPaymentInput = z.infer<typeof atomicPaymentSchema>;

function refinePaymentNeedsFinalize(v: { finalize: boolean; payment?: unknown }, ctx: z.RefinementCtx): void {
  if (v.payment && !v.finalize) {
    ctx.addIssue({ code: "custom", path: ["payment"], message: "payment nur zusammen mit finalize: true." });
  }
}

/** Body von POST /api/v1/Invoice (Route + OpenAPI); `createInvoiceSchema` bleibt unveraendert. */
export const createInvoiceRequestSchema = z
  .object({
    ...invoiceHeaderFields,
    lines: z.array(invoiceLineDerivableSchema).min(1),
    finalize: z.boolean().default(false),
    payment: atomicPaymentSchema.optional(),
  })
  .superRefine(refineSkontoTargets)
  .superRefine(refinePaymentNeedsFinalize)
  .transform((v) => ({ ...v, lines: resolveLineCategories(v.lines, v.taxScheme) }));
export type CreateInvoiceRequestInput = z.infer<typeof createInvoiceRequestSchema>;

// Query von GET /api/invoices/[id]/skonto-check (Phase 4a) — reine Vorschau ohne Schreiben.
export const skontoCheckQuerySchema = z.object({
  amountCents: z.coerce.number().int().positive(),
  paidAt: z.coerce.date().optional(),
});
export type SkontoCheckQuery = z.infer<typeof skontoCheckQuerySchema>;

// ── Rechnungsliste: Filter/Suche (Phase 8b, §40) ─────────────────────────────
export const InvoiceListStatusFilter = z.enum(["all", "draft", "open", "due", "overdue", "partial", "paid", "cancelled", "credit"]);
export type InvoiceListStatusFilter = z.infer<typeof InvoiceListStatusFilter>;

export const invoiceListFilterSchema = z.object({
  status: InvoiceListStatusFilter.default("all"),
  // Ruling (Task-1-Facts): zusaetzlich `type`, damit T4 eine eigene Gutschriften-
  // Navigation (CREDIT_NOTE) ohne separate Domain-Funktion bauen kann.
  type: InvoiceType.optional(),
  customerId: z.string().min(1).optional(),
  // Rechnungen mit mindestens einer Position dieses Artikels.
  productId: z.string().min(1).optional(),
  costCenterId: costCenterFilterSchema.optional(),
  projectId: projectFilterSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  minCents: z.coerce.number().int().optional(),
  maxCents: z.coerce.number().int().optional(),
  number: z.string().optional(),
  paymentMethodId: z.string().min(1).optional(),
  eInvoice: z.boolean().optional(),
  currency: currencyCodeSchema.optional(),
  q: z.string().max(100).optional(),
  // Phase 13d, Task 4: kehrt zurueck (Fix-Welle M3 hatte das Feld entfernt, solange es in
  // keiner *FilterConditions-Funktion aufloeste) — jetzt eine Tag-Id, `listInvoices`
  // loest sie VOR dem count/findMany ueber `docIdsForTag` in eine zusaetzliche
  // `id: { in: [...] }`-Bedingung auf (src/domain/invoice/list.ts). Eine leere
  // Zuordnungsmenge ergibt bewusst eine leere Ergebnisliste, nie einen ignorierten Filter.
  tag: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  sort: z.enum(["issueDate_desc", "issueDate_asc", "dueDate_asc", "gross_desc", "number_desc"]).default("issueDate_desc"),
  ...syncFilterShape,
});
export type InvoiceListFilter = z.infer<typeof invoiceListFilterSchema>;

// ── Wiederkehrende Rechnungen / Abos ─────────────────────────────────────────
// Phase 8b (§43): DAY ergaenzt WEEKLY/MONTHLY/QUARTERLY/YEARLY — advanceDate() rechnet
// DAY als "+intervalCount Tage" (src/lib/recurring.ts).
export const RecurInterval = z.enum(["DAY", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"]);
export type RecurInterval = z.infer<typeof RecurInterval>;

/** Ein Abo braucht mindestens eine Position (ITEM); nur Ueberschrift/Text/Zwischensumme ergaebe 0-EUR-Rechnungen. */
const recurringLinesRule = (lines: ReadonlyArray<{ lineType: z.infer<typeof LineType> }>): boolean => lines.some((l) => l.lineType === "ITEM");
const RECURRING_LINES_MESSAGE = "Mindestens eine Position (kein reiner Text) erforderlich.";

const COLLECTIVE_HEADING_MESSAGE = "Blocküberschrift ist für Sammelrechnungen Pflicht.";
// Pruefung per refine statt regex: ein regex mit u-Flag landet in der OpenAPI-Datei als
// ungueltiges "pattern" (Flag im Musterstring), refine wird nicht exportiert.
const FORBIDDEN_HEADING_CHARS = /[\p{Cc}\p{Cf}]/u;
const invoiceHeadingSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((s) => !FORBIDDEN_HEADING_CHARS.test(s), { message: "Keine Steuer- oder Formatzeichen erlaubt." });
// Obergrenze 200 Zeichen: strenger als die Positionsbeschreibung (ohne Limit), passt in Zeile von PDF und XML.

/** Abrechnungsart eines Abos: im Voraus (Leistungszeitraum ab Stichtag) oder nachträglich (bis Stichtag). */
export const BillingTiming = z.enum(["ADVANCE", "ARREARS"]);
export type BillingTimingValue = z.infer<typeof BillingTiming>;

const recurringObjectSchema = z.object({
  customerId: z.string().min(1),
  title: z.string().min(1),
  interval: RecurInterval.default("MONTHLY"),
  intervalCount: z.number().int().min(1).max(48).default(1),
  // 1..31, 31 = Monatsletzter. Bei neuen Abos wird er aus dem Leistungsbeginn abgeleitet; ein abweichender Wert wird abgelehnt.
  anchorDay: z.number().int().min(1).max(31).optional(),
  // Ohne Angabe: ADVANCE, bei Verbrauchspositionen ARREARS (createRecurring).
  billingTiming: BillingTiming.optional(),
  startDate: z.coerce.date(),
  endDate: z.coerce.date().optional(),
  // Phase 8b (§43): harte Obergrenze der Laeufe zusaetzlich/alternativ zu endDate — nach
  // `issuedCount >= maxRuns` (nach dem jeweiligen Lauf) wechselt das Abo auf ENDED.
  maxRuns: z.number().int().positive().optional(),
  taxScheme: TaxScheme.default("REGULAR"),
  // Phase 7 Fix-Runde 1: siehe invoiceHeaderFields — Fallback DocumentSettings.defaultCurrency.
  currency: currencyCodeSchema.optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional()
    .describe("Zahlungsziel in Tagen; ohne Angabe gilt das des Kunden, dann der Zahlungsmethode, dann der Einstellungen."),
  // Ohne explizite Angabe greifen recurringAutoFinalizeDefault/recurringAutoSendDefault
  // (Phase 7, §33) — bewusst KEIN `.default()`, sonst koennte die Domain nicht mehr
  // unterscheiden, ob der Aufrufer bewusst false gewaehlt hat.
  autoFinalize: z.boolean().optional(),
  autoSend: z.boolean().optional(),
  // Phase 8b (§43): Vorlage fuer den automatischen Versand (autoSend) — ohne Angabe
  // greift weiterhin die Standardvorlage INVOICE (prefillEmail-Default).
  emailTemplateId: z.string().min(1).optional(),
  // Phase 8b (§43): ueberstimmt je Abo den Settings-Default (recurringInsertPeriodText).
  // Bewusst KEIN `.default()` — createRecurring() setzt den Settings-Default nur, wenn
  // der Aufrufer das Feld nicht selbst gesetzt hat (Task-1-Facts).
  showPeriodText: z.boolean().optional(),
  language: DocLanguageSchema.optional(),
  notes: z.string().optional(),
  // Sammelrechnung: mit anderen faelligen Abos des Kunden in einer Rechnung abrechnen; die
  // Blockueberschrift (oeffentlich, steht auf der Rechnung) ist dann Pflicht.
  collectiveBilling: z.boolean().optional(),
  invoiceHeading: invoiceHeadingSchema.optional(),
  lines: z.array(recurringLineInputSchema).min(1).refine(recurringLinesRule, { message: RECURRING_LINES_MESSAGE }),
});
export const createRecurringSchema = recurringObjectSchema
  .superRefine((v, ctx) => {
    if (v.collectiveBilling === true && v.invoiceHeading === undefined) {
      ctx.addIssue({ code: "custom", path: ["invoiceHeading"], message: COLLECTIVE_HEADING_MESSAGE });
    }
  })
  .transform((v) => ({ ...v, lines: resolveLineCategories(v.lines, v.taxScheme) }));
export type CreateRecurringInput = z.infer<typeof createRecurringSchema>;

// Fortsetzen mit Rueckstand: SKIP = versaeumte Zeitraeume ueberspringen, BILL = nachtraeglich abrechnen.
export const MissedPeriodsChoice = z.enum(["SKIP", "BILL"]);
export const updateRecurringStatusSchema = z.object({
  status: z.enum(["ACTIVE", "PAUSED", "ENDED"]),
  missedPeriods: MissedPeriodsChoice.optional(),
});
export type UpdateRecurringStatusInput = z.infer<typeof updateRecurringStatusSchema>;

// Phase 8b (Task 4, §43): Bearbeiten eines bestehenden Abos — alle Kopf-/Ablauffelder
// optional aendbar (Teil-Update), `customerId` bewusst NICHT enthalten (Kundenwechsel ist
// kein Anwendungsfall dieses Tasks — ein neues Abo anlegen statt den Kunden zu tauschen).
// `status` zusaetzlich enthalten, damit ein einzelner Aufruf Kopf+Status aendern kann
// (die bestehende `updateRecurringStatusSchema`-Route bleibt fuer den reinen Statuswechsel
// aus der Listenansicht erhalten).
export const updateRecurringSchema = z.object({
  title: z.string().min(1).optional(),
  interval: RecurInterval.optional(),
  intervalCount: z.number().int().min(1).max(48).optional(),
  anchorDay: z.number().int().min(1).max(31).nullable().optional(),
  billingTiming: BillingTiming.optional(),
  // Pflicht beim Wechsel der Abrechnungsart, wenn bereits Rechnungen erzeugt wurden (sonst 409 mit Luecke/Ueberlappung).
  acknowledgeTimingChange: z.boolean().optional(),
  // Pflicht beim Fortsetzen (PAUSED -> ACTIVE) mit Rueckstand, sonst 409 MISSED_PERIODS_REQUIRED.
  missedPeriods: MissedPeriodsChoice.optional(),
  // Fix-Runde 1 (Koordinator, Abo-Bearbeiten-UI): startDate ist nachtraeglich aenderbar —
  // siehe updateRecurringInvoice() fuer die Ruling-Behandlung von nextRunDate.
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().nullable().optional(),
  maxRuns: z.number().int().positive().nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  autoFinalize: z.boolean().optional(),
  autoSend: z.boolean().optional(),
  emailTemplateId: z.string().min(1).nullable().optional(),
  showPeriodText: z.boolean().optional(),
  language: DocLanguageSchema.optional(),
  notes: z.string().nullable().optional(),
  currency: currencyCodeSchema.optional(),
  collectiveBilling: z.boolean().optional(),
  invoiceHeading: invoiceHeadingSchema.nullable().optional(),
  status: z.enum(["ACTIVE", "PAUSED", "ENDED"]).optional(),
  // Kategorie optional: die Domain leitet sie aus dem Abo-Steuerschema ab (recurring/update.ts).
  lines: z.array(recurringLineInputSchema).min(1).refine(recurringLinesRule, { message: RECURRING_LINES_MESSAGE }).optional(),
});
export type UpdateRecurringInput = z.infer<typeof updateRecurringSchema>;

// ── Phase 1: Dokumentketten, Lieferschein, Vorlagen, Stammdaten ──────────────
export const DocRefType = z.enum(["QUOTE", "INVOICE", "RECURRING", "DELIVERY_NOTE", "DUNNING"]);
export const RelationType = z.enum(["CONVERTED_TO", "CORRECTS", "REVERSES", "GENERATED_BY", "PARTIAL_OF", "DOWNPAYMENT_OF", "FINAL_FOR", "DELIVERED_BY", "DUPLICATED_FROM"]);
// INVOICED wird nicht gespeichert, sondern aus DocumentRelation (DELIVERED_BY-Gegenrichtung
// bzw. Rechnungsbezug) abgeleitet — daher kein eigener Statuswert hier.
export const DeliveryNoteStatus = z.enum(["DRAFT", "CREATED", "SENT", "DELIVERED", "CANCELLED"]);
export type DeliveryNoteStatus = z.infer<typeof DeliveryNoteStatus>;
export const BillingState = z.enum(["NONE", "PARTIAL", "FULL"]);
export type BillingState = z.infer<typeof BillingState>;
export const TextTemplatePosition = z.enum(["HEAD", "FOOT", "TERMS_DELIVERY", "TERMS_PAYMENT"]);
export const EmailLogStatus = z.enum(["QUEUED", "SENT", "DELIVERED", "BOUNCED", "FAILED"]);
// AddressType lebt in ./customer (Phase 8a) und wird ueber "export * from './customer'"
// unten re-exportiert.

export const deliveryNoteLineInputSchema = z.object({
  description: z.string().min(1),
  articleNumber: z.string().optional(),
  productId: z.string().optional().describe("Artikel der Position; geht in die Rechnung über (Lagerbestand)"),
  quantityMilli: z.number().int().positive(),
  unit: z.string().min(1).default("C62"),
  sourceType: DocRefType.optional(),
  sourceId: z.string().optional(),
  sourceLineId: z.string().optional(),
  unitNetPriceCents: z.number().int().optional(),
  taxRate: TaxRate.optional(),
});
export const createDeliveryNoteSchema = z.object({
  customerId: z.string().min(1),
  sourceType: z.enum(["QUOTE", "INVOICE"]).optional(),
  sourceId: z.string().optional(),
  deliveryDate: z.coerce.date().optional(),
  shippingDate: z.coerce.date().optional(),
  // Phase 8a (§29/§30): ohne explizite Angabe greift die Default-Lieferadresse/der
  // Default-Ansprechpartner des Kunden (createDeliveryNoteWithinTx). Explizit `null`
  // sendbar (Fix-Welle-Muster K2), um eine Auswahl aktiv zu entfernen.
  shippingAddressId: z.string().nullable().optional(),
  contactPersonId: z.string().nullable().optional(),
  // Ohne explizite Angabe greifen die dnShow*-Org-Einstellungen (Phase 7, §33) — bewusst
  // KEIN Zod-`.default()` hier, sonst wuerde die Domain nie unterscheiden koennen, ob der
  // Aufrufer den Wert bewusst gesetzt hat.
  showPrices: z.boolean().optional(),
  showTax: z.boolean().optional(),
  showArticleNumber: z.boolean().optional(),
  showDescription: z.boolean().optional(),
  showDeliveryAddress: z.boolean().optional(),
  language: DocLanguageSchema.optional(),
  headerText: z.string().max(5000).optional(),
  footerText: z.string().max(5000).optional(),
  notes: z.string().optional(),
  internalNotes: z.string().optional(),
  lines: z.array(deliveryNoteLineInputSchema).min(1),
  // Phase 17b: true -> Entwurf (DRAFT ohne Nummer/Snapshot, reserviert keine Menge).
  draft: z.boolean().optional(),
});
export const updateDeliveryNoteSchema = createDeliveryNoteSchema
  .omit({ sourceType: true, sourceId: true, draft: true, lines: true })
  .partial()
  // `null` leert das Datum (Entwurf bearbeiten); beim Anlegen bleibt es optional.
  .extend({
    deliveryDate: z.coerce.date().nullable().optional(),
    shippingDate: z.coerce.date().nullable().optional(),
    lines: z.array(deliveryNoteLineInputSchema).min(1).optional(),
  })
  .strict();
export type UpdateDeliveryNoteInput = z.infer<typeof updateDeliveryNoteSchema>;
export type CreateDeliveryNoteInput = z.infer<typeof createDeliveryNoteSchema>;

// customerAddressInputSchema/contactPersonInputSchema (Phase 8a, §29/§30) leben in
// src/schemas/customer.ts, zusammen mit den uebrigen Kundendomain-Schemas.

// K2 — UNTDID-4461-Codes, die der Zahlungsmethoden-Snapshot annehmen darf: exportierbar
// ohne Zusatzgruppen (58/30/10/68/97/1/ZZZ) sowie Karte (48/54/55) und Lastschrift (59),
// die der Mapper mit console.warn auf Code 1 zurueckfallen laesst (kein CardAccount/
// PaymentMandate-Support). Verhindert, dass der Betreiber beliebige Codes eintraegt.
export const UNTDID_PAYMENT_MEANS_CODES = [
  "58", "30", "10", "68", "97", "1", "ZZZ", "48", "54", "55", "59",
] as const;
export const paymentMethodSchema = z.object({
  code: z.string().min(1).max(40).regex(/^[A-Z0-9_]+$/), name: z.string().min(1), description: z.string().optional(),
  paymentTermsDays: z.number().int().min(0).optional(), invoiceText: z.string().optional(), bankAccountRef: z.string().optional(),
  bankIban: ibanInput, bankBic: z.string().optional(), bankName: z.string().optional(),
  untdidCode: z.enum(UNTDID_PAYMENT_MEANS_CODES).default("ZZZ"), isActive: z.boolean().default(true), sortOrder: z.number().int().default(0),
  // Online-Zahlung: NULL/fehlt = keine Vorgabe (Kunde/Organisation entscheiden), NONE = nie ein Bezahllink.
  onlineProvider: onlineProviderChoiceSchema.nullable().optional(),
});
export type PaymentMethodInput = z.infer<typeof paymentMethodSchema>;
export const dunningStageSchema = z.object({
  order: z.number().int().min(0), name: z.string().min(1), daysAfterDue: z.number().int().min(0), newDueDays: z.number().int().min(0).default(14),
  feeCents: z.number().int().min(0).default(0), calculateInterest: z.boolean(), includeB2BFlatFee: z.boolean(),
  emailTemplateId: z.string().optional(), documentTemplateId: z.string().optional(), enabled: z.boolean().default(true),
});

// ── Phase 6: Mahnwesen — Stufen, Einstellungen, Prozessstatus ───────────────────
// Nur die Felder, die der Client bei Create/Update mitschickt — OHNE `order`: das
// bestimmt die Domain (create: naechste freie Nummer; update: kennt die bestehende).
// COMPLIANCE §12: Mahnkosten (feeCents) sind erst ab der zweiten Mahnstufe zulaessig
// (Stufe 0 = Zahlungserinnerung, Stufe 1 = 1. Mahnung sind kostenfrei) — das kann diese
// Feldschema-Stufe allein nicht pruefen, weil sie `order` nicht kennt. Die Pruefung
// erfolgt in dunningStageInputSchema (order bekannt) bzw. in stages.ts (Domain).
export const dunningStageFieldsSchema = z.object({
  name: z.string().min(1).max(80),
  daysAfterDue: z.number().int().min(0),
  newDueDays: z.number().int().min(1).max(365),
  feeCents: z.number().int().min(0),
  calculateInterest: z.boolean(),
  includeB2BFlatFee: z.boolean(),
  emailTemplateId: z.string().nullable().optional(),
  autoSend: z.boolean().default(false),
  enabled: z.boolean().default(true),
  // Phase 16d: Versandkanal der Stufe; ohne Angabe bleibt der Bestand unveraendert (Anlage: DB-Default CUSTOMER/true).
  channel: z.enum(["CUSTOMER", "EMAIL", "POST", "EMAIL_AND_POST"]).optional(),
  postFallback: z.boolean().optional(),
});
export type DunningStageFieldsInput = z.infer<typeof dunningStageFieldsSchema>;

// Vollstaendige Eingabe inkl. `order` — von der Domain (stages.ts) nach Ermittlung/
// Kenntnis der Stufennummer erneut geparst, damit die feeCents/order-Regel greift.
export const dunningStageInputSchema = dunningStageFieldsSchema
  .extend({ order: z.number().int().min(0) })
  .superRefine((v, ctx) => {
    if (v.feeCents > 0 && v.order < 2) {
      ctx.addIssue({
        code: "custom",
        path: ["feeCents"],
        message: "Mahnkosten (feeCents) sind erst ab der 2. Mahnstufe zulässig (order ≥ 2, COMPLIANCE §12).",
      });
    }
  });
export type DunningStageInput = z.infer<typeof dunningStageInputSchema>;

export const dunningStagesReorderSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
});
export type DunningStagesReorderInput = z.infer<typeof dunningStagesReorderSchema>;

export const dunningSettingsInputSchema = z.object({
  autoCreate: z.boolean().default(true),
  autoSend: z.boolean().default(false),
  baseInterestRateBp: z.number().int().min(0).max(2000).default(127),
  baseRateValidFrom: z.iso.date().nullable().optional(),
  gracePeriodDays: z.number().int().min(0).max(90).default(0),
});
export type DunningSettingsInput = z.infer<typeof dunningSettingsInputSchema>;

// Phase 14a, Task 2 — Basiszinssatz-Halbjahrestabelle (§ 288 Abs. 1 Satz 2 BGB).
// `validFrom` als reines Datum (keine Uhrzeit relevant, Halbjahresgrenzen sind Tage);
// `rateBp` wie DunningSettings.baseInterestRateBp begrenzt (0-20 %, grosszuegig ueber
// dem historisch je erreichten Basiszinssatz). `source` optional (z.B. Bundesbank-Beleg).
export const baseInterestRateInputSchema = z.object({
  validFrom: z.iso.date(),
  rateBp: z.number().int().min(0).max(2000),
  source: z.string().max(120).nullable().optional(),
});
export type BaseInterestRateInput = z.infer<typeof baseInterestRateInputSchema>;

// Phase 14a, Task 3 — Snapshot der Verzugszins-Abschnitte einer Mahnung
// (Dunning.interestSegmentsJson, R7/R8): `from`/`to` als ISO-Datetime (der Zinszeitraum
// ist invoiceDueDate -> Mahnungs-Erstellungszeitpunkt, Uhrzeit relevant — anders als
// BaseInterestRate.validFrom, das ein reines Kalenderdatum ist). Wird beim Lesen fuer das
// PDF ueber `safeParse` gegen Altdaten/Fehler abgesichert (Muster: parseSellerSnapshot).
export const interestSegmentSchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  days: z.number().int().min(0),
  baseRateBp: z.number().int().min(0),
  pointsBp: z.number().int().min(0),
  interestCents: z.number().int().min(0),
});
export const interestSegmentsSchema = z.array(interestSegmentSchema);
export type InterestSegment = z.infer<typeof interestSegmentSchema>;

export const DunningState = z.enum(["ACTIVE", "PAUSED", "STOPPED"]);
export type DunningState = z.infer<typeof DunningState>;

// pausedUntil ist nur bei state === PAUSED erlaubt (sonst muss es fehlen/NULL sein) —
// das Feld beschreibt, bis wann der Prozess pausiert; bei ACTIVE/STOPPED ergibt es
// keinen Sinn und würde beim naechsten Read veraltete Information vorspiegeln.
// S1 (Fix-Welle): bei state=PAUSED ist pausedUntil PFLICHT und muss in der Zukunft
// liegen — vorher war "PAUSED ohne Datum" gueltig, create.ts las das als SOFORT
// abgelaufen und erstellte die naechste Mahnung trotzdem (stiller No-Op genau im
// dokumentierten Anwendungsfall "Ratenzahlung vereinbart").
export const dunningStateInputSchema = z
  .object({
    state: DunningState,
    pausedUntil: z.iso.date().nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.state !== "PAUSED" && v.pausedUntil) {
      ctx.addIssue({
        code: "custom",
        path: ["pausedUntil"],
        message: "pausedUntil ist nur bei state=PAUSED zulässig.",
      });
    }
    if (v.state === "PAUSED") {
      if (!v.pausedUntil) {
        ctx.addIssue({
          code: "custom",
          path: ["pausedUntil"],
          message: "pausedUntil ist bei state=PAUSED Pflicht.",
        });
      } else {
        if (new Date(v.pausedUntil).getTime() <= berlinCalendarDay(new Date()).getTime()) {
          ctx.addIssue({
            code: "custom",
            path: ["pausedUntil"],
            message: "pausedUntil muss in der Zukunft liegen (nach heute).",
          });
        }
      }
    }
  });
export type DunningStateInput = z.infer<typeof dunningStateInputSchema>;

// Task 4: Filter fuer GET /api/dunning/overview (Query-String, daher alle Felder als
// String/optional — coerce fuer stageOrder).
export const dunningOverviewFilterSchema = z.object({
  customerId: z.string().min(1).optional(),
  state: DunningState.optional(),
  stageOrder: z.coerce.number().int().min(0).optional(),
});
export type DunningOverviewFilterInput = z.infer<typeof dunningOverviewFilterSchema>;
export const textTemplateSchema = z.object({ name: z.string().min(1), docType: DocType, position: TextTemplatePosition, body: z.string(), isDefault: z.boolean().default(false) });
export const emailTemplateSchema = z.object({ name: z.string().min(1), docType: DocType, subject: z.string().min(1), body: z.string(), signature: z.string().optional(), isDefault: z.boolean().default(false) });

// ── Phase 3a Task 5: Textvorlagen-Verwaltung, Statusaktionen, Restmengen-Query ───
export const textTemplateInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(120),
  docType: DocType,
  position: TextTemplatePosition,
  body: z.string().min(1).max(5000),
  isDefault: z.boolean().default(false),
  language: DocLanguageSchema.optional(),
});
export type TextTemplateInput = z.infer<typeof textTemplateInputSchema>;

export const textTemplatePickQuerySchema = z.object({
  docType: z.string().min(1),
  position: TextTemplatePosition,
  language: DocLanguageSchema.optional(),
});

export * from "./email";

// ── Phase 3b: Angebotsannahme — Einstellungen, Freigabe-Link, Entscheidung ──
// Die tatsaechlichen Schemas leben in ./quote-share (von den Domain-Funktionen direkt
// importiert); hier nur Re-Export fuer Aufrufer, die ueber den Sammelindex importieren
// (Task-2-Review, Auflage: quote-share.ts war zuvor nicht re-exportiert).
export * from "./quote-share";

// ── Phase 7: Belegeinstellungen, Briefpapier, Druckoptionen, Nummernkreise ──
export * from "./settings";

// ── Phase 8a: Kundendomain — Adressen, Ansprechpartner, Kundenfelder, Vorgaben ──
export * from "./customer";
export * from "./api-key";

// ── Phase 4b: Beleganhaenge ──────────────────────────────────────────────────
// Whitelist ohne ausfuehrbare Formate (Global Constraint §38). Magic-Bytes-Pruefung
// erfolgt zusaetzlich in src/lib/attachments/mime.ts (sniffMime) — dieses Schema prueft
// nur den vom Client behaupteten MIME-Typ und die Groessenobergrenze.
export const ATTACHMENT_MIME_WHITELIST = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.ms-excel",
] as const;

// 10 MB je Datei (Global Constraint §38) — aus src/lib/attachments/mime.ts uebernommen
// (eine Quelle, Fix-Runde 1). Die Obergrenze von 50 MB je Beleg wird von der
// Domain-Funktion addAttachment ueber die Summe bestehender Anhaenge geprueft, nicht hier.
export const MAX_ATTACHMENT_SIZE_BYTES = MAX_ATTACHMENT_FILE_BYTES;

// G6 (Fix-Welle): Steuerzeichen (inkl. CR/LF — Header-Injection in Content-Disposition/
// E-Mail-Anhangsnamen), Pfadtrenner und ".." sind im Dateinamen verboten — eine Stelle
// (dieses Schema), von der Domain (addAttachment) als einzigem Aufrufer genutzt.
const FORBIDDEN_FILENAME_CHARS = /[\x00-\x1f\x7f]|\/|\\|\.\./;

export const attachmentUploadSchema = z.object({
  filename: z
    .string()
    .min(1)
    .max(255)
    .refine((v) => !FORBIDDEN_FILENAME_CHARS.test(v), {
      message: "Dateiname enthält unzulässige Zeichen (Steuerzeichen, '/', '\\' oder '..').",
    }),
  mime: z.enum(ATTACHMENT_MIME_WHITELIST),
  sizeBytes: z.number().int().positive().max(MAX_ATTACHMENT_SIZE_BYTES),
});
export type AttachmentUploadInput = z.infer<typeof attachmentUploadSchema>;
export * from "./webhook";

// ── Phase 12d: Anfrageprotokoll der REST-API ────────────────────────────────
export * from "./api-log";

// ── Phase 13d: Tags ──────────────────────────────────────────────────────────
export * from "./tag";

// ── Phase 16a: Zahlungskorrektur (Gegenbuchung) ──────────────────────────────
export * from "./payment-correction";

// ── Kundenportal ─────────────────────────────────────────────────────────────
export * from "./portal";

// ── Bankabgleich ─────────────────────────────────────────────────────────────
export * from "./bank";
export * from "./incoming";

// ── Regeln nach Zahlungseingang ──────────────────────────────────────────────
export * from "./payment-rule";

// ── Online-Zahlung ───────────────────────────────────────────────────────────
export * from "./online-payment";

// ── DATEV-Export ─────────────────────────────────────────────────────────────
export * from "./datev";

// ── Eingangsrechnungen ───────────────────────────────────────────────────────
export * from "./incoming";
