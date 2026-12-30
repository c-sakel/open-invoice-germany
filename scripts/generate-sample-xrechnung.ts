/**
 * Erzeugt Beispiel-E-Rechnungen (ohne DB) und schreibt sie als Datei.
 * Wird im CI vom offiziellen KoSIT-/EN-16931-Validator geprüft.
 *
 * Aufruf: npx tsx scripts/generate-sample-xrechnung.ts [ausgabepfad] [beispiel] [format]
 *   ausgabepfad  Default: tmp/sample-xrechnung.xml
 *   beispiel     Default: "base" (Bestandsregression, unveraendert) — siehe SAMPLE_NAMES
 *   format       "ubl" (Default) | "cii"
 *
 * Ohne Argumente bzw. mit nur ausgabepfad bleibt das Verhalten byte-identisch zum
 * bisherigen Skript (CI-Job xrechnung-kosit ruft es genau so auf).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { buildXRechnungUBL } from "@/lib/einvoice/xrechnung";
import { buildFacturXCII } from "@/lib/einvoice/cii";
import { validateXRechnung } from "@/lib/einvoice/en16931-core";
import { buildEInvoiceData, type MapInput } from "@/lib/einvoice/mapper";
import type { DirectDebitSnapshot } from "@/schemas";
import { computeLineNet } from "@/lib/pricing/line";
import { computeTaxBreakdown } from "@/lib/tax";
import type { DocumentAdjustments } from "@/lib/pricing/allocate";
import type { EInvoiceData } from "@/lib/einvoice/types";
import { toEurCents } from "@/domain/fx/convert";

type SampleDeduction = { number: string; issueDate: Date; netCents: number; taxCents: number; grossCents: number };

// Reine "base"-Regression: EXAKT das bisherige Literal (keine Rabatte/Skonto/
// Zahlungsmethode) — bleibt byte-identisch zum Verhalten vor Phase 4a.
const base: EInvoiceData = {
  number: "RE-2026-0001",
  type: "INVOICE",
  issueDate: new Date("2026-06-09"),
  dueDate: new Date("2026-06-23"),
  deliveryDate: new Date("2026-06-01"),
  currency: "EUR",
  buyerReference: "04011000-12345-86",
  paymentTerms: "Zahlbar innerhalb von 14 Tagen ohne Abzug.",
  notes: "Vielen Dank für Ihren Auftrag.",
  seller: {
    name: "Muster Handwerk GmbH",
    addressLine1: "Lindenstr. 5",
    postalCode: "21337",
    city: "Lüneburg",
    countryCode: "DE",
    vatId: "DE123456789",
    email: "info@muster-handwerk.de",
    phone: "+49 4131 999000",
    contactName: "Erika Muster",
  },
  buyer: {
    name: "Beispiel AG",
    addressLine1: "Hafenstr. 12",
    postalCode: "20457",
    city: "Hamburg",
    countryCode: "DE",
    vatId: "DE987654321",
    email: "buchhaltung@beispiel.de",
  },
  lines: [
    { id: "1", description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, lineNetCents: 28500, taxRate: 19, taxCategory: "S" },
    { id: "2", description: "Wartungspauschale", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 14900, lineNetCents: 14900, taxRate: 19, taxCategory: "S" },
  ],
  taxSubtotals: [{ taxCategory: "S", taxRate: 19, netCents: 43400, taxCents: 8246 }],
  netTotalCents: 43400,
  taxTotalCents: 8246,
  grossTotalCents: 51646,
  payableCents: 51646,
  iban: "DE02120300000000202051",
  bic: "BYLADEM1001",
  bankName: "Muster Bank",
};

// ── Phase 4a: fünf zusätzliche Beispiele, über den echten Mapper (buildEInvoiceData)
// aus rohen Positions-/Beleg-/Skonto-/Zahlungsmethoden-Angaben aufgebaut — derselbe
// Pfad wie bei einer echten Rechnung, damit die Beispiele die Produktionslogik prüfen.
const ORG: MapInput["org"] = {
  legalName: "Muster Handwerk GmbH",
  addressLine1: "Lindenstr. 5",
  addressLine2: null,
  postalCode: "21337",
  city: "Lüneburg",
  country: "DE",
  vatId: "DE123456789",
  taxNumber: null,
  email: "info@muster-handwerk.de",
  phone: "+49 4131 999000",
  electronicAddress: null,
  iban: "DE02120300000000202051",
  bic: "BYLADEM1001",
  bankName: "Muster Bank",
  accountHolder: null,
};
const CUSTOMER: MapInput["customer"] = {
  name: "Beispiel AG",
  contactName: null,
  addressLine1: "Hafenstr. 12",
  addressLine2: null,
  postalCode: "20457",
  city: "Hamburg",
  countryCode: "DE",
  vatId: "DE987654321",
  email: "buchhaltung@beispiel.de",
  leitwegId: null,
};

// Fix-Runde 1 (Befund B): Organisation OHNE IBAN — ohne gewaehlte Zahlungsmethode
// darf dabei KEIN PaymentMeans-Element entstehen (Altverhalten).
const ORG_NO_IBAN: MapInput["org"] = { ...ORG, iban: null, bic: null, bankName: null };

// Phase 12b (Task 6) — zwei weitere Kunden fuer die neuen Steuerschema-Fixtures:
// EU-Kunde (ig. Lieferung, BR-IC-02 verlangt eine Empfaenger-USt-IdNr.) und
// Schweizer Kunde (Ausfuhr, § 6 UStG setzt einen Drittland-Empfaenger voraus). Fix-Welle
// Final-Review (I3): BR-G-02/BR-G-03 verlangen eine AUSSTELLER-USt-IdNr. (ORG hat eine) —
// keine Regel der G-Familie verbietet eine Empfaenger-USt-IdNr., der fruehere Kommentar
// hier war falsch (siehe COMPLIANCE.md § 8).
const CUSTOMER_EU: MapInput["customer"] = { ...CUSTOMER, name: "Beispiel BV", addressLine1: "Keizersgracht 1", postalCode: "1015", city: "Amsterdam", countryCode: "NL", vatId: "NL123456789B01" };
const CUSTOMER_AU: MapInput["customer"] = { ...CUSTOMER, name: "Jane Example", addressLine1: "1 Sample Street", postalCode: "2000", city: "Sydney", countryCode: "AU", vatId: null };
const CUSTOMER_CH: MapInput["customer"] = { ...CUSTOMER, name: "Beispiel AG", addressLine1: "Bahnhofstr. 1", postalCode: "8001", city: "Zürich", countryCode: "CH", vatId: null };

// Phase 14a (Task 5) — Kunde mit abweichender Lieferanschrift (BG-13/BG-15): eigenes Label
// (BT-70), zweite Adresszeile (BT-76/LineTwo) und eigenes Land (BT-80 folgt der
// Lieferanschrift, nicht mehr dem Kaeuferland).
const CUSTOMER_WITH_SHIPPING: MapInput["customer"] = {
  ...CUSTOMER,
  shippingAddress: {
    type: "SHIPPING",
    label: "Lager Nord",
    addressLine1: "Industriestr. 9",
    addressLine2: "Halle 3",
    postalCode: "22525",
    city: "Hamburg",
    countryCode: "DE",
  },
};

interface SampleLine {
  description: string;
  quantityMilli: number;
  unit: string;
  unitNetPriceCents: number;
  taxRate: number;
  taxCategory: string;
  discountPermille?: number;
  discountCents?: number;
  // Phase 4b — Positionsblöcke (§8) + Langtext/Artikelnummer. Fehlt lineType, ist die
  // Zeile ein ITEM (Bestandsverhalten der uebrigen Beispiele bleibt unveraendert).
  lineType?: string;
  descriptionLong?: string | null;
  articleNumber?: string | null;
  // Phase 18f — exakter Einzelpreis (tausendstel Cent, BT-146 mit 5 Stellen) und Leistungszeitraum (BG-26).
  unitNetPriceMilliCents?: number;
  servicePeriodStart?: Date;
  servicePeriodEnd?: Date;
}

function buildSample(opts: {
  number: string;
  type?: string;
  org?: MapInput["org"];
  lines: SampleLine[];
  adjustments?: DocumentAdjustments;
  documentChargeReason?: string | null;
  skonto1?: { permille: number; days: number };
  skonto2?: { permille: number; days: number };
  /** Online-Bezahllink (Satz in BT-20). */
  payLinkUrl?: string;
  /** Verzugshinweis fuer Verbraucher (§ 286 Abs. 3 BGB, letzte Zeile von BT-20). */
  consumerDefaultNotice?: boolean;
  paymentMethod?: {
    code: string;
    name: string;
    invoiceText: string | null;
    untdidCode: string;
    bankIban: string | null;
    bankBic: string | null;
    bankName: string | null;
  };
  paidAmountCents?: number;
  /** Rundungsbetrag BT-114 (Cent, mit Vorzeichen; Gutschrift gespiegelt wie die Betraege). */
  roundingCents?: number;
  // Fix-Runde 1 (Befund A): Gutschrift — Betraege gespiegelt (negativ), quantityMilli
  // bleibt POSITIV (Bestandskonvention, siehe src/domain/invoice/cancel.ts).
  sign?: 1 | -1;
  precedingInvoiceNumber?: string;
  precedingInvoiceDate?: Date;
  // Phase 4b — Bestellnummer (BT-13).
  orderNumber?: string;
  // Phase 5 — Schlussrechnung: Abzugs-Snapshot (Σ Abschläge brutto = prepaidCents) und
  // die aggregierten Abzugszeilen (BG-3/BT-22/PDF-Block); Quellbeleg fürs PDF.
  prepaidCents?: number;
  deductions?: SampleDeduction[];
  sourceNumber?: string;
  sourceLabel?: string;
  // Phase 5 — Testjahr 2040 (Plan-Vorgabe), Default bleibt 2034 (Bestandsfixtures).
  issueDate?: Date;
  dueDate?: Date;
  deliveryDate?: Date;
  // Phase 12b (Task 6) — Steuerschema-Fixtures: abweichender Kunde (EU/Drittland),
  // Leistungszeitraum (BG-14) statt -datum, abweichender Hinweistext (§ 14a Abs. 6).
  customer?: MapInput["customer"];
  deliveryStart?: Date;
  deliveryEnd?: Date;
  notes?: string;
  // Phase 13b (Task 5) — Betreff (BT-22 mit Subjektcode BT-21 "AAI").
  subject?: string;
  // Phase 17a — abweichende Leitweg-ID/Buyer reference (BT-10); Default bleibt die Bestandsreferenz.
  buyerReference?: string;
  // Storno-Belege tragen keine Zahlungsbedingungen des Originals (B8).
  noPaymentTerms?: boolean;
  // Phase 16b — Belegwaehrung/-sprache und eingefrorener Kurs (BT-6/BT-111): die EUR-Betraege
  // werden wie beim Festschreiben je Steuersatz-Zeile umgerechnet (Vorzeichen bleibt erhalten).
  currency?: string;
  language?: string;
  fx?: { rateMicros: number; rateDate: Date; source: "BMF_MONTHLY" | "ECB_DAILY" | "MANUAL" };
  // Phase 18e — Karte (BG-18) und Lastschrift-Snapshot (BG-19); abweichende Zahlungsbedingung (BT-20).
  card?: { panTruncated: string; network: string; holderName: string };
  directDebitSnapshot?: DirectDebitSnapshot;
  paymentTerms?: string;
}): EInvoiceData {
  const sign = opts.sign ?? 1;
  const lines = opts.lines.map((l) => {
    const lineNetCents = computeLineNet({
      quantityMilli: l.quantityMilli,
      unitNetPriceCents: l.unitNetPriceCents,
      unitNetPriceMilliCents: l.unitNetPriceMilliCents,
      discountPermille: l.discountPermille,
      discountCents: l.discountCents,
    }).lineNetCents;
    return {
      ...l,
      unitNetPriceCents: l.unitNetPriceCents * sign,
      ...(l.unitNetPriceMilliCents !== undefined ? { unitNetPriceMilliCents: l.unitNetPriceMilliCents * sign } : {}),
      lineNetCents: lineNetCents * sign,
    };
  });
  // Phase 4b (§8): nur ITEM-Zeilen fliessen in die Steuerberechnung — HEADING/TEXT/
  // SUBTOTAL sind reine PDF-Gliederungszeilen (0-Betraege, kein eigenes Steuersatz-Bucket).
  const totals = computeTaxBreakdown(
    lines
      .filter((l) => (l.lineType ?? "ITEM") === "ITEM")
      .map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
    opts.adjustments,
  );

  const mapInput: MapInput = {
    number: opts.number,
    type: opts.type ?? "INVOICE",
    issueDate: opts.issueDate ?? new Date("2034-06-09"),
    dueDate: opts.dueDate ?? new Date("2034-07-09"),
    // M9 (Fix-Welle Final-Review): kein Default-Leistungsdatum, wenn stattdessen explizit
    // ein Leistungszeitraum (BG-14) gesetzt wurde — ein Beispielbeleg soll nicht gleichzeitig
    // ein Leistungsdatum 2034 UND einen Leistungszeitraum in einem anderen Jahr behaupten.
    deliveryDate: opts.deliveryDate ?? (opts.deliveryStart && opts.deliveryEnd ? null : new Date("2034-06-01")),
    deliveryStart: opts.deliveryStart ?? null,
    deliveryEnd: opts.deliveryEnd ?? null,
    currency: opts.currency ?? "EUR",
    language: opts.language ?? "de",
    fxRateMicros: opts.fx?.rateMicros ?? null,
    fxRateDate: opts.fx?.rateDate ?? null,
    fxRateSource: opts.fx?.source ?? null,
    taxTotalEurCents: opts.fx ? totals.breakdown.reduce((sum, b) => sum + toEurCents(b.taxCents, opts.fx!.rateMicros), 0) : null,
    netTotalEurCents: opts.fx ? toEurCents(totals.netTotalCents, opts.fx.rateMicros) : null,
    buyerReference: opts.buyerReference ?? "04011000-12345-86",
    orderNumber: opts.orderNumber ?? null,
    paymentTerms: opts.paymentTerms ?? (opts.skonto1 || opts.noPaymentTerms ? null : "Zahlbar innerhalb von 30 Tagen ohne Abzug."),
    notes: opts.notes ?? "Vielen Dank für Ihren Auftrag.",
    subject: opts.subject ?? null,
    payLinkUrl: opts.payLinkUrl ?? null,
    consumerDefaultNotice: opts.consumerDefaultNotice ?? false,
    netTotalCents: totals.netTotalCents,
    taxTotalCents: totals.taxTotalCents,
    grossTotalCents: totals.grossTotalCents,
    paidAmountCents: opts.paidAmountCents ?? 0,
    roundingCents: opts.roundingCents ?? 0,
    taxBreakdownJson: JSON.stringify(totals.breakdown),
    documentChargeReason: opts.documentChargeReason ?? null,
    skonto1Permille: opts.skonto1?.permille ?? null,
    skonto1Days: opts.skonto1?.days ?? null,
    skonto2Permille: opts.skonto2?.permille ?? null,
    skonto2Days: opts.skonto2?.days ?? null,
    paymentMethodSnapshotJson: opts.paymentMethod ? JSON.stringify(opts.paymentMethod) : null,
    cardPanTruncated: opts.card?.panTruncated ?? null,
    cardNetwork: opts.card?.network ?? null,
    cardHolderName: opts.card?.holderName ?? null,
    directDebitSnapshotJson: opts.directDebitSnapshot ? JSON.stringify(opts.directDebitSnapshot) : null,
    prepaidCents: opts.prepaidCents ?? 0,
    deductions: opts.deductions,
    sourceNumber: opts.sourceNumber ?? null,
    sourceLabel: opts.sourceLabel ?? null,
    org: opts.org ?? ORG,
    customer: opts.customer ?? CUSTOMER,
    lines: lines.map((l, i) => ({
      id: String(i + 1),
      description: l.description,
      quantityMilli: l.quantityMilli,
      unit: l.unit,
      unitNetPriceCents: l.unitNetPriceCents,
      ...(l.unitNetPriceMilliCents !== undefined ? { unitNetPriceMilliCents: l.unitNetPriceMilliCents } : {}),
      ...(l.servicePeriodStart && l.servicePeriodEnd ? { servicePeriodStart: l.servicePeriodStart, servicePeriodEnd: l.servicePeriodEnd } : {}),
      lineNetCents: l.lineNetCents,
      taxRate: l.taxRate,
      taxCategory: l.taxCategory,
      discountPermille: l.discountPermille,
      discountCents: l.discountCents,
      lineType: l.lineType,
      descriptionLong: l.descriptionLong,
      articleNumber: l.articleNumber,
    })),
  };
  const data = buildEInvoiceData(mapInput);
  if (opts.precedingInvoiceNumber) data.precedingInvoiceNumber = opts.precedingInvoiceNumber;
  if (opts.precedingInvoiceDate) data.precedingInvoiceDate = opts.precedingInvoiceDate;
  return data;
}

// 1) Positionsrabatt (BG-27): 10 % auf eine einzelne Zeile.
const lineDiscount = () =>
  buildSample({
    number: "RE-2034-0002",
    lines: [
      { description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S", discountPermille: 100 },
      { description: "Wartungspauschale", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 14900, taxRate: 19, taxCategory: "S" },
    ],
  });

// 2) Belegrabatt über zwei Steuersätze (19 % und 7 %) — proportionale Verteilung.
const docDiscountTwoRates = () =>
  buildSample({
    number: "RE-2034-0003",
    lines: [
      { description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" },
      { description: "Fachliteratur", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 8000, taxRate: 7, taxCategory: "S" },
    ],
    adjustments: { discountPermille: 100 },
  });

// 3) Belegaufschlag (z. B. Express-Zuschlag) mit Freitext-Grund.
const charge = () =>
  buildSample({
    number: "RE-2034-0004",
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    adjustments: { chargePermille: 50 },
    documentChargeReason: "Express-Zuschlag",
  });

// 4) Skonto mit zwei Zielen (BT-20 #SKONTO#-Syntax).
const skontoTwoTerms = () =>
  buildSample({
    number: "RE-2034-0005",
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    skonto1: { permille: 20, days: 7 },
    skonto2: { permille: 10, days: 14 },
  });

// 5) Barzahlung (CASH, UNTDID 4461 = 10) — KEIN PayeeFinancialAccount (BR-DE-23).
const cash = () =>
  buildSample({
    number: "RE-2034-0006",
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    paymentMethod: { code: "CASH", name: "Barzahlung", invoiceText: "Zahlung bar bei Übergabe.", untdidCode: "10", bankIban: null, bankBic: null, bankName: null },
  });

// 6) Gutschrift mit Belegrabatt (Fix-Runde 1, Befund A): −100,00 € (19 %) mit 10 %
// Belegrabatt -> LineExtension 100,00, AllowanceTotal 10,00, TaxExclusive 90,00.
const creditNoteDocDiscount = () =>
  buildSample({
    number: "GS-2034-0007",
    type: "CREDIT_NOTE",
    sign: -1,
    lines: [{ description: "Beratung vor Ort (Storno)", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
    adjustments: { discountPermille: 100 },
    precedingInvoiceNumber: "RE-2034-0002",
    precedingInvoiceDate: new Date("2034-06-09"),
  });

// 7) Rechnung ohne IBAN und ohne gewaehlte Zahlungsmethode (Fix-Runde 1, Befund B):
// KEIN PaymentMeans-Element im XML.
const noIban = () =>
  buildSample({
    number: "RE-2034-0008",
    org: ORG_NO_IBAN,
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
  });

// 8) Kartenzahlung (CARD, UNTDID 4461 = 48) — der Mapper kennt keine CardAccount-
// Zusatzgruppe (K2) und faellt daher auf Code 1 zurueck (kein PayeeFinancialAccount).
const cardFallback = () =>
  buildSample({
    number: "RE-2034-0009",
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    paymentMethod: { code: "CARD", name: "EC-/Debitkarte", invoiceText: "Zahlung per Karte.", untdidCode: "48", bankIban: null, bankBic: null, bankName: null },
  });

// 9) SEPA-Lastschrift (SEPA, UNTDID 4461 = 59) — trotz vorhandener IBAN faellt der
// Mapper auf Code 1 zurueck (K2), weil die PaymentMandate-Zusatzgruppe fehlt.
const sepaFallback = () =>
  buildSample({
    number: "RE-2034-0010",
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    paymentMethod: {
      code: "SEPA",
      name: "SEPA-Lastschrift",
      invoiceText: "Einzug per SEPA-Lastschrift.",
      untdidCode: "59",
      bankIban: "DE02120300000000202051",
      bankBic: "BYLADEM1001",
      bankName: "Muster Bank",
    },
  });

// 10) Positionsblöcke (Phase 4b, Task 4): HEADING/TEXT/SUBTOTAL bleiben PDF-only — im
// XML nur die drei ITEM-Zeilen, mit Artikelnummer (BT-155), Langtext (BT-154, als
// Klartext ohne Markdown-Marker) und Bestellnummer auf Kopfebene (BT-13). Lastenheft-
// Beispiel: Einrichtung (ITEM), Hosting (HEADING), Hosting 12 Monate + Domainverwaltung
// (ITEM), Zwischensumme Hosting (SUBTOTAL) — die Zwischensumme selbst geht NICHT ins XML.
const sections = () =>
  buildSample({
    number: "RE-2034-0011",
    orderNumber: "BEST-2034-4711",
    lines: [
      {
        description: "Einrichtung",
        descriptionLong: "**Einmalig:** Einrichtung inkl. Grundkonfiguration.",
        articleNumber: "ART-SETUP",
        quantityMilli: 1000,
        unit: "C62",
        unitNetPriceCents: 50000,
        taxRate: 19,
        taxCategory: "S",
      },
      { description: "Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "HEADING" },
      {
        description: "Hinweis",
        descriptionLong: "Gilt für die folgenden Hosting-Positionen.",
        quantityMilli: 0,
        unit: "C62",
        unitNetPriceCents: 0,
        taxRate: 0,
        taxCategory: "S",
        lineType: "TEXT",
      },
      { description: "Hosting 12 Monate", articleNumber: "ART-HOST", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 24000, taxRate: 19, taxCategory: "S" },
      { description: "Domainverwaltung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 6000, taxRate: 19, taxCategory: "S" },
      { description: "Zwischensumme Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "SUBTOTAL" },
    ],
  });

// 11) Storno einer Rechnung mit Positionsbloecken (Fix-Welle nach Abschluss-Review, K1):
// cancelInvoice uebernimmt lineType/descriptionLong/articleNumber unveraendert und
// negiert nur die ITEM-Betraege — HEADING/TEXT/SUBTOTAL bleiben 0-Betraege und duerfen
// im XML nicht auftauchen (§8). Gleiche Blockstruktur wie "sections", als Gutschrift.
const creditNoteSections = () =>
  buildSample({
    number: "GS-2034-0012",
    type: "CREDIT_NOTE",
    sign: -1,
    orderNumber: "BEST-2034-4711",
    lines: [
      {
        description: "Einrichtung",
        descriptionLong: "**Einmalig:** Einrichtung inkl. Grundkonfiguration.",
        articleNumber: "ART-SETUP",
        quantityMilli: 1000,
        unit: "C62",
        unitNetPriceCents: 50000,
        taxRate: 19,
        taxCategory: "S",
      },
      { description: "Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "HEADING" },
      {
        description: "Hinweis",
        descriptionLong: "Gilt für die folgenden Hosting-Positionen.",
        quantityMilli: 0,
        unit: "C62",
        unitNetPriceCents: 0,
        taxRate: 0,
        taxCategory: "S",
        lineType: "TEXT",
      },
      { description: "Hosting 12 Monate", articleNumber: "ART-HOST", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 24000, taxRate: 19, taxCategory: "S" },
      { description: "Domainverwaltung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 6000, taxRate: 19, taxCategory: "S" },
      { description: "Zwischensumme Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "SUBTOTAL" },
    ],
    precedingInvoiceNumber: "RE-2034-0011",
    precedingInvoiceDate: new Date("2034-06-09"),
  });

// ── Phase 5 (§13-15 UStG) — Teil-, Abschlags- und Schlussrechnungen. Testjahr 2040
// (Plan-Vorgabe), damit die Fixtures nicht mit den 2026er-/2034er-Beispielen kollidieren.

// 12) Abschlagsrechnung (DOWNPAYMENT, UNTDID 1001 386): 30 % Anzahlung auf ein Angebot
// über 10.000,00 € netto (19 %) — netto 3.000,00 / USt 570,00 / brutto 3.570,00
// (Lastenheft-Beispiel 10.10). InvoiceTypeCode MUSS 386 sein (kein 380).
const downpayment386 = () =>
  buildSample({
    number: "AR-2040-0001",
    type: "DOWNPAYMENT",
    issueDate: new Date("2040-02-01"),
    dueDate: new Date("2040-02-15"),
    deliveryDate: new Date("2040-02-01"),
    lines: [{ description: "Abschlag 30 % auf AN-2040-0003", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 300000, taxRate: 19, taxCategory: "S" }],
    sourceNumber: "AN-2040-0003",
    sourceLabel: "Angebot",
  });

// 13) Teilrechnung (PARTIAL, InvoiceTypeCode bleibt 380 — eine Teilrechnung ist rechtlich
// eine normale Rechnung): 40 % Teilleistung zu einem Angebot über 10.000,00 € netto (19 %).
const partialPercent = () =>
  buildSample({
    number: "RE-2040-0002",
    type: "PARTIAL",
    issueDate: new Date("2040-03-01"),
    dueDate: new Date("2040-03-15"),
    deliveryDate: new Date("2040-03-01"),
    lines: [{ description: "Teilleistung 40 % zu AN-2040-0004", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 400000, taxRate: 19, taxCategory: "S" }],
    sourceNumber: "AN-2040-0004",
    sourceLabel: "Angebot",
  });

// 14) Schlussrechnung (FINAL, 380) mit ZWEI abgesetzten Abschlagsrechnungen: Gesamtleistung
// 10.000,00 € netto (19 %) = 11.900,00 € brutto, je Abschlag 3.000,00 netto/570,00 USt/
// 3.570,00 brutto -> Σ Abzug 7.140,00, Restbetrag 4.760,00 (Lastenheft-Beispiel 10.10).
// BT-113 (PrepaidAmount) = 7.140,00, BT-115 (PayableAmount) = 4.760,00 (BR-CO-16), BG-3
// zweimal (je Abschlag ein cac:BillingReference/ram:InvoiceReferencedDocument), BT-22 mit
// der Abzugsaufstellung.
const finalTwoDownpayments = () =>
  buildSample({
    number: "RE-2040-0003",
    type: "FINAL",
    issueDate: new Date("2040-04-01"),
    dueDate: new Date("2040-04-15"),
    deliveryDate: new Date("2040-04-01"),
    lines: [{ description: "Beratung vor Ort (Gesamtleistung)", quantityMilli: 100000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
    prepaidCents: 714000,
    deductions: [
      { number: "AR-2040-0001", issueDate: new Date("2040-02-01"), netCents: 300000, taxCents: 57000, grossCents: 357000 },
      { number: "AR-2040-0002", issueDate: new Date("2040-03-01"), netCents: 300000, taxCents: 57000, grossCents: 357000 },
    ],
    sourceNumber: "AN-2040-0003",
    sourceLabel: "Angebot",
  });

// 14b) Schlussrechnung mit Skonto (2 % / 7 Tage) auf dem Zahlbetrag: BT-115 = 4.760,00 = Skonto-Basis,
// daher #SKONTO#TAGE=7#PROZENT=2.00# ohne BASISBETRAG (Skontobetrag 95,20).
const finalTwoDownpaymentsSkonto = () =>
  buildSample({
    number: "RE-2040-0004",
    type: "FINAL",
    issueDate: new Date("2040-04-01"),
    dueDate: new Date("2040-04-15"),
    deliveryDate: new Date("2040-04-01"),
    lines: [{ description: "Beratung vor Ort (Gesamtleistung)", quantityMilli: 100000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
    prepaidCents: 714000,
    deductions: [
      { number: "AR-2040-0001", issueDate: new Date("2040-02-01"), netCents: 300000, taxCents: 57000, grossCents: 357000 },
      { number: "AR-2040-0002", issueDate: new Date("2040-03-01"), netCents: 300000, taxCents: 57000, grossCents: 357000 },
    ],
    skonto1: { permille: 20, days: 7 },
    sourceNumber: "AN-2040-0003",
    sourceLabel: "Angebot",
  });

// Phase 12b (Task 6) — je eine Fixture fuer die bislang ungetesteten Steuerkategorien
// (AE/K/G/E) plus § 19. Testjahr 2041, damit die Beispiele nicht mit den 2034er-/
// 2040er-Fixtures kollidieren. Die Hinweistexte sind wortgleich zu SCHEME_NOTICE
// (src/domain/invoice/mandatory.ts) — einzige Quelle, siehe Abschluss-Review Punkt 1.

// 16) Reverse Charge (AE) — Bauleistung, § 13b UStG.
const reverseChargeAe = () =>
  buildSample({
    number: "RE-2041-0001",
    notes: "Steuerschuldnerschaft des Leistungsempfängers",
    lines: [{ description: "Bauleistung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 250000, taxRate: 0, taxCategory: "AE" }],
  });

// 17) Innergemeinschaftliche Lieferung (K) — EU-Kunde (NL), Leistungszeitraum (BG-14).
const igLieferungK = () =>
  buildSample({
    number: "RE-2041-0002",
    customer: CUSTOMER_EU,
    notes: "Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b i. V. m. § 6a UStG)",
    deliveryStart: new Date("2041-05-01"),
    deliveryEnd: new Date("2041-05-31"),
    lines: [{ description: "Warenlieferung", quantityMilli: 5000, unit: "C62", unitNetPriceCents: 40000, taxRate: 0, taxCategory: "K" }],
  });

// 18) Ausfuhrlieferung (G) — Drittlandkunde (CH), § 6 UStG.
const ausfuhrG = () =>
  buildSample({
    number: "RE-2041-0003",
    customer: CUSTOMER_CH,
    notes: "Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a i. V. m. § 6 UStG)",
    lines: [{ description: "Maschinenteil", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 180000, taxRate: 0, taxCategory: "G" }],
  });

// 18b) Drittland-Dienstleistung (NICHT_STEUERBAR, § 3a UStG) — Kategorie O, VATEX-EU-O. Hinweis
// EN 16931 BR-O-02: bei Kategorie O duerfen weder Verkaeufer-USt-IdNr. (BT-31) noch Kaeufer-
// USt-IdNr. (BT-48) ausgewiesen werden; BR-O-11..14: keine weiteren Kategorien im Beleg.
const nichtSteuerbarO = () =>
  buildSample({
    number: "RE-2042-0003",
    customer: CUSTOMER_AU,
    notes: "Nicht im Inland steuerbare Leistung (Leistungsort außerhalb Deutschlands, § 3a UStG)",
    lines: [{ description: "Webhosting 12 Monate", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 12000, taxRate: 0, taxCategory: "O" }],
  });

// 19) Kleinunternehmer (E) — § 19 UStG: idR keine USt-IdNr. -> BT-32 (Steuernummer)
// noetig, sonst BR-CO-26.
const kleinunternehmerE = () =>
  buildSample({
    number: "RE-2041-0004",
    org: { ...ORG, vatId: null, taxNumber: "12/345/67890" },
    notes: "Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer",
    lines: [{ description: "Beratung", quantityMilli: 4000, unit: "HUR", unitNetPriceCents: 6000, taxRate: 0, taxCategory: "E" }],
  });

// 20) Differenzbesteuerung (E, § 25a UStG) — Kategorie E statt S (BR-S-05-Fix, siehe
// src/lib/tax.ts#defaultCategoryForScheme).
const differenzE = () =>
  buildSample({
    number: "RE-2041-0005",
    notes: "Gebrauchtgegenstände/Sonderregelung (§ 25a UStG)",
    lines: [{ description: "Gebrauchtes Notebook", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 45000, taxRate: 0, taxCategory: "E" }],
  });

// 21) Phase 13b — Betreff als BT-22-Note mit Subjektcode BT-21 "AAI" (UNTDID 4451).
const betreffNote = () =>
  buildSample({
    number: "RE-2042-0001",
    subject: "Wartung Heizungsanlage, Objekt Lindenstr. 5",
    notes: "Vielen Dank für Ihren Auftrag.",
    lines: [{ description: "Wartung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 48000, taxRate: 19, taxCategory: "S" }],
  });

// 22) Phase 14a (Task 5) — Lieferanschrift (BG-13/BG-15): abweichende Lieferadresse mit
// Label (BT-70), zweiter Adresszeile (BT-76) und eigenem Land (BT-80).
const lieferanschriftBg15 = () =>
  buildSample({
    number: "RE-2042-0002",
    customer: CUSTOMER_WITH_SHIPPING,
    lines: [{ description: "Warenlieferung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 120000, taxRate: 19, taxCategory: "S" }],
  });

// 23) Storno nach Teilgutschrift: eine Summenzeile je Steuersatz (19 % und 7 %), nur der Restbetrag nach der Teilgutschrift, ohne Zahlungsbedingungen.
const creditNoteRestStorno = () =>
  buildSample({
    number: "GS-2042-0003",
    type: "CREDIT_NOTE",
    sign: -1,
    noPaymentTerms: true,
    lines: [
      { description: "Storno Rechnung RE-2042-0003 – Restbetrag nach Teilgutschrift", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 90000, taxRate: 19, taxCategory: "S" },
      { description: "Storno Rechnung RE-2042-0003 – Restbetrag nach Teilgutschrift", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 6000, taxRate: 7, taxCategory: "S" },
    ],
    precedingInvoiceNumber: "RE-2042-0003",
    precedingInvoiceDate: new Date("2042-06-09"),
  });

// 24) Phase 16b — Fremdwaehrung: USD-Rechnung, Kurs 1,1214 (BMF-Monatskurs), USt in EUR
// (BT-6 TaxCurrencyCode, BT-111 zweites TaxTotal). 112,14 USD netto = 100,00 EUR, USt 21,31 USD = 19,00 EUR.
const USD_FX = { rateMicros: 1121400, rateDate: new Date("2043-03-01"), source: "BMF_MONTHLY" as const };
const foreignCurrencyUsd = () =>
  buildSample({
    number: "RE-2043-0001",
    currency: "USD",
    fx: USD_FX,
    issueDate: new Date("2043-03-10"),
    dueDate: new Date("2043-04-09"),
    deliveryDate: new Date("2043-03-05"),
    lines: [{ description: "Software consulting", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 11214, taxRate: 19, taxCategory: "S" }],
  });

// 25) Phase 16b — Storno der USD-Rechnung (CreditNote): zweites TaxTotal positiv, derselbe Kurs.
const foreignCurrencyCreditNote = () =>
  buildSample({
    number: "GS-2043-0002",
    type: "CREDIT_NOTE",
    sign: -1,
    noPaymentTerms: true,
    currency: "USD",
    fx: USD_FX,
    issueDate: new Date("2043-03-20"),
    dueDate: new Date("2043-04-19"),
    deliveryDate: new Date("2043-03-05"),
    lines: [{ description: "Software consulting", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 11214, taxRate: 19, taxCategory: "S" }],
    precedingInvoiceNumber: "RE-2043-0001",
    precedingInvoiceDate: new Date("2043-03-10"),
  });

// 26) Phase 16b — englische Belegsprache, Reverse Charge (EUR, Kunde NL): BT-120 "Reverse charge",
// BT-121 unveraendert VATEX-EU-AE, BT-20 englisch.
const languageEnReverseCharge = () =>
  buildSample({
    number: "RE-2043-0003",
    language: "en",
    customer: CUSTOMER_EU,
    notes: "Reverse charge (Steuerschuldnerschaft des Leistungsempfängers)",
    skonto1: { permille: 20, days: 10 },
    issueDate: new Date("2043-03-10"),
    dueDate: new Date("2043-04-09"),
    deliveryDate: new Date("2043-03-05"),
    lines: [{ description: "Construction services", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 250000, taxRate: 0, taxCategory: "AE" }],
  });

// 28) Phase 17a — elektronische Adressen: B2G-Kaeufer mit Leitweg-ID (BT-49, Schema 0204,
// BT-10 = Leitweg-ID), Verkaeufer mit USt-IdNr. als Adresse (BT-34, Schema 9930).
const ORG_9930: MapInput["org"] = { ...ORG, electronicAddress: "DE123456789", electronicAddressScheme: "9930" };
const CUSTOMER_B2G: MapInput["customer"] = {
  ...CUSTOMER,
  leitwegId: "991-33333TEST-33",
  endpoint: { scheme: "0204", id: "991-33333TEST-33" },
};
const endpointLeitweg0204 = () =>
  buildSample({
    number: "RE-2043-0001",
    org: ORG_9930,
    customer: CUSTOMER_B2G,
    buyerReference: "991-33333TEST-33",
    lines: [{ description: "Beratungsleistung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 90000, taxRate: 19, taxCategory: "S" }],
  });

// 29) Phase 17a — BT-47: Kaeufer ohne USt-IdNr., aber mit Registrierungskennung (BR-AE-02), Kategorie AE.
const reverseChargeBt47 = () =>
  buildSample({
    number: "RE-2043-0002",
    customer: { ...CUSTOMER, vatId: null, legalRegistrationId: "HRB 12345" },
    notes: "Steuerschuldnerschaft des Leistungsempfängers",
    lines: [{ description: "Bauleistung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 250000, taxRate: 0, taxCategory: "AE" }],
  });

// 30) Phase 18e — Kartenzahlung mit Kartendaten (BG-18, Code 54): letzte 4 Ziffern, Netz, Inhaber.
const karte54 = () =>
  buildSample({
    number: "RE-2183-0001",
    issueDate: new Date("2183-03-02"),
    dueDate: new Date("2183-04-01"),
    deliveryDate: new Date("2183-03-01"),
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    paymentMethod: { code: "CARD", name: "Kreditkarte", invoiceText: "Zahlung per Karte.", untdidCode: "54", bankIban: null, bankBic: null, bankName: null },
    card: { panTruncated: "1234", network: "VISA", holderName: "Erika Beispiel" },
  });

// 31) Phase 18e — SEPA-Lastschrift mit Mandat (BG-19, Code 59), keine Methoden-IBAN (BG-17 verboten, BR-DE-25-b).
const lastschrift59 = () =>
  buildSample({
    number: "RE-2183-0002",
    issueDate: new Date("2183-03-02"),
    dueDate: new Date("2183-04-01"),
    deliveryDate: new Date("2183-03-01"),
    lines: [{ description: "Beratung vor Ort", quantityMilli: 3000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
    paymentMethod: { code: "SEPA", name: "SEPA-Lastschrift", invoiceText: "Einzug per SEPA-Lastschrift.", untdidCode: "59", bankIban: null, bankBic: null, bankName: null },
    paymentTerms: "Einzug per SEPA-Lastschrift zum Fälligkeitsdatum.",
    directDebitSnapshot: {
      creditorId: "DE98ZZZ09999999999",
      mandateReference: "MANDAT-2183-001",
      mandateSignedAt: "2183-01-15",
      debtorIban: "DE02120300000000202051",
      debtorAccountName: "Erika Beispiel",
    },
  });

// 32) Phase 18f — Verbrauchsabrechnung: Grundgebuehr (Cent-Preis), API-Aufrufe 10.000 x 0,00200 EUR mit
// Leistungszeitraum (BG-26) und Speicher 1,234 x 0,01234 EUR (-> 0,02 EUR); BT-146 mit 5 Nachkommastellen,
// BG-14 am Beleg, 19 %. Testjahr 2186.
const SUBCENT_PERIOD = { servicePeriodStart: new Date("2186-03-01"), servicePeriodEnd: new Date("2186-03-31") };
const SUBCENT_LINES: SampleLine[] = [
  { description: "Grundgebühr März", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 2900, taxRate: 19, taxCategory: "S" },
  { description: "API-Aufrufe März", quantityMilli: 10_000_000, unit: "C62", unitNetPriceCents: 0, unitNetPriceMilliCents: 200, taxRate: 19, taxCategory: "S", ...SUBCENT_PERIOD },
  { description: "Speicher März", quantityMilli: 1234, unit: "E34", unitNetPriceCents: 1, unitNetPriceMilliCents: 1234, taxRate: 19, taxCategory: "S", ...SUBCENT_PERIOD },
];
const SUBCENT_DATES = {
  issueDate: new Date("2186-04-02"),
  dueDate: new Date("2186-05-02"),
  deliveryStart: new Date("2186-03-01"),
  deliveryEnd: new Date("2186-03-31"),
};
const aboVerbrauchSubcent = () => buildSample({ number: "RE-2186-0001", ...SUBCENT_DATES, lines: SUBCENT_LINES });

// 33) Phase 18f — Storno dazu (CreditNote): Preise und Betraege positiv im XML, Zeitraeume uebernommen.
const aboVerbrauchSubcentStorno = () =>
  buildSample({
    number: "GS-2186-0001",
    type: "CREDIT_NOTE",
    sign: -1,
    noPaymentTerms: true,
    ...SUBCENT_DATES,
    issueDate: new Date("2186-04-10"),
    dueDate: new Date("2186-05-10"),
    lines: SUBCENT_LINES,
    precedingInvoiceNumber: "RE-2186-0001",
    precedingInvoiceDate: new Date("2186-04-02"),
  });

// 34) Sammelrechnung aus Abos: Bloecke "Wartung" und "Hosting" (HEADING/Positionen/SUBTOTAL), Leistungszeitraum
// je Position (BG-26) und am Beleg (BG-14), Verbrauch mit 5 Nachkommastellen. Testjahr 2208.
const P = (a: string, b: string) => ({ servicePeriodStart: new Date(a), servicePeriodEnd: new Date(b) });
const sammelrechnungAbo = () =>
  buildSample({
    number: "RE-2208-0001",
    issueDate: new Date("2208-04-02"),
    dueDate: new Date("2208-05-02"),
    deliveryStart: new Date("2208-01-01"),
    deliveryEnd: new Date("2208-03-31"),
    lines: [
      { description: "Wartung", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "HEADING" },
      { description: "Wartungsvertrag März", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 4900, taxRate: 19, taxCategory: "S", ...P("2208-03-01", "2208-03-31") },
      { description: "Zwischensumme Wartung", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "SUBTOTAL" },
      { description: "Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "HEADING" },
      { description: "Hosting Quartal", quantityMilli: 3000, unit: "C62", unitNetPriceCents: 1250, taxRate: 19, taxCategory: "S", ...P("2208-01-01", "2208-03-31") },
      { description: "API-Aufrufe März", quantityMilli: 10_000_000, unit: "C62", unitNetPriceCents: 0, unitNetPriceMilliCents: 200, taxRate: 19, taxCategory: "S", ...P("2208-03-01", "2208-03-31") },
      { description: "Zwischensumme Hosting", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "SUBTOTAL" },
    ],
  });

// Abo im Voraus: Leistungszeitraum am Beleg (BG-14) und je Position (BG-26), kein Leistungsdatum (BT-72). Testjahr 2262.
const aboImVoraus = () =>
  buildSample({
    number: "RE-2262-0001",
    issueDate: new Date("2262-11-25"),
    dueDate: new Date("2262-12-09"),
    deliveryStart: new Date("2262-11-25"),
    deliveryEnd: new Date("2263-11-24"),
    lines: [
      { description: "Leistungen", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineType: "HEADING" },
      { description: "Hosting Jahresbeitrag", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 12000, taxRate: 19, taxCategory: "S", ...P("2262-11-25", "2263-11-24") },
      { description: "Wartung Jahresbeitrag", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 6000, taxRate: 19, taxCategory: "S", ...P("2262-11-25", "2263-11-24") },
    ],
  });

// Online-Bezahllink: Satz am Ende von BT-20, nach den Skonto-Zeilen; BT-81 bleibt 58 mit BG-17.
const onlineZahlungBt20 = () =>
  buildSample({
    number: "RE-2220-0001",
    issueDate: new Date("2220-06-09"),
    dueDate: new Date("2220-07-09"),
    deliveryDate: new Date("2220-06-01"),
    skonto1: { permille: 20, days: 10 },
    payLinkUrl: "https://rechnung.example.invalid/zahlen/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
  });

// Zahlungsart ONLINE: BT-81 = 68 ohne BG-17 (Zahlungsempfaenger-Konto).
const online68 = () =>
  buildSample({
    number: "RE-2220-0002",
    issueDate: new Date("2220-06-09"),
    dueDate: new Date("2220-07-09"),
    deliveryDate: new Date("2220-06-01"),
    paymentMethod: { code: "ONLINE", name: "Online-Zahlung", invoiceText: null, untdidCode: "68", bankIban: null, bankBic: null, bankName: null },
    payLinkUrl: "https://rechnung.example.invalid/zahlen/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
  });

// Verbraucherrechnung mit Skonto und Verzugshinweis: der Satz steht als letzte Zeile in BT-20.
const verbraucherVerzugshinweis = () =>
  buildSample({
    number: "RE-2220-0003",
    issueDate: new Date("2220-06-09"),
    dueDate: new Date("2220-07-09"),
    deliveryDate: new Date("2220-06-01"),
    skonto1: { permille: 20, days: 10 },
    consumerDefaultNotice: true,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
  });

// Rundungsbetrag (BT-114) aus der Brutto-Eingabe: 1 x 9,99 brutto zu 19 % ergibt netto 8,39 und USt 1,59
// (BR-CO-17), Gesamtbetrag 9,98; der Rundungsbetrag +0,01 gleicht auf den Zahlbetrag 9,99 aus (BR-CO-16).
const bruttoRundung = (extra: { paidAmountCents?: number } = {}) =>
  buildSample({
    number: "RE-2239-0001",
    issueDate: new Date("2239-04-10"),
    dueDate: new Date("2239-05-10"),
    deliveryDate: new Date("2239-04-05"),
    roundingCents: 1,
    lines: [{ description: "Guthabenaufladung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 839, taxRate: 19, taxCategory: "S" }],
    ...extra,
  });

// Storno dazu: Gutschrift mit gespiegeltem Rundungsbetrag (-0,01), im XML positiv wie alle Betraege.
const bruttoRundungStorno = () =>
  buildSample({
    number: "GS-2239-0001",
    type: "CREDIT_NOTE",
    sign: -1,
    issueDate: new Date("2239-04-12"),
    dueDate: new Date("2239-04-12"),
    deliveryDate: new Date("2239-04-05"),
    precedingInvoiceNumber: "RE-2239-0001",
    precedingInvoiceDate: new Date("2239-04-10"),
    noPaymentTerms: true,
    roundingCents: -1,
    lines: [{ description: "Guthabenaufladung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 839, taxRate: 19, taxCategory: "S" }],
  });

// Freistehende Gutschrift aus Brutto-Eingabe (Betraege positiv wie per API angelegt): kein Rundungsbetrag,
// die Abweichung (9,98 statt 9,99) bleibt ausgewiesen.
const bruttoGutschriftOhneRundung = () =>
  buildSample({
    number: "GS-2239-0002",
    type: "CREDIT_NOTE",
    issueDate: new Date("2239-04-12"),
    dueDate: new Date("2239-04-12"),
    deliveryDate: new Date("2239-04-05"),
    noPaymentTerms: true,
    lines: [{ description: "Gutschrift Guthaben", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 839, taxRate: 19, taxCategory: "S" }],
  });

// Teilgutschrift ueber den vollen Gesamtbetrag einer Rechnung mit negativem Rundungsbetrag (1,04 - 0,01 = 1,03):
// die Gutschrift uebernimmt +0,01, Zahlbetrag 1,03.
const bruttoRundungTeilgutschrift = () =>
  buildSample({
    number: "GS-2239-0003",
    type: "CREDIT_NOTE",
    sign: -1,
    issueDate: new Date("2239-04-12"),
    dueDate: new Date("2239-04-12"),
    deliveryDate: new Date("2239-04-05"),
    precedingInvoiceNumber: "RE-2239-0004",
    precedingInvoiceDate: new Date("2239-04-10"),
    noPaymentTerms: true,
    roundingCents: 1,
    lines: [{ description: "Guthabenaufladung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 87, taxRate: 19, taxCategory: "S" }],
  });

// Steuersatz mit Nachkommastellen (Finnland 25,5 %) neben 19 %, mit Belegrabatt: BT-152/BT-119 als "25.5".
const satzMitKomma = () =>
  buildSample({
    number: "RE-2395-0001",
    issueDate: new Date("2395-04-10"),
    dueDate: new Date("2395-05-10"),
    deliveryDate: new Date("2395-04-05"),
    adjustments: { discountPermille: 100 },
    lines: [
      { description: "Guthabenaufladung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1999, taxRate: 25.5, taxCategory: "S" },
      { description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" },
    ],
  });

// Zahlungsmethode mit eigenem Konto (BT-84/BT-86), Kaeufer-Ansprechpartner (BT-56), Faelligkeit ohne
// Zahlungsbedingungstext (nur BT-9 erfuellt BR-CO-25).
const eigenesKonto = () =>
  buildSample({
    number: "RE-2402-0001",
    issueDate: new Date("2402-04-10"),
    dueDate: new Date("2402-05-10"),
    deliveryDate: new Date("2402-04-05"),
    noPaymentTerms: true,
    customer: { ...CUSTOMER, contactName: "Kim Beispiel" },
    paymentMethod: { code: "TRANSFER", name: "Überweisung", invoiceText: null, untdidCode: "58", bankIban: "DE89370400440532013000", bankBic: "COBADEFFXXX", bankName: "Zweitbank" },
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S" }],
  });

// Namensraum aller Beispiele. "base" bleibt die reine Bestandsregression.
const SAMPLES: Record<string, () => EInvoiceData> = {
  base: () => base,
  "line-discount": lineDiscount,
  "doc-discount-two-rates": docDiscountTwoRates,
  "satz-mit-komma": satzMitKomma,
  charge,
  "skonto-two-terms": skontoTwoTerms,
  cash,
  "credit-note-doc-discount": creditNoteDocDiscount,
  "no-iban": noIban,
  "card-48": cardFallback,
  "sepa-59": sepaFallback,
  sections,
  "credit-note-sections": creditNoteSections,
  "downpayment-386": downpayment386,
  "partial-percent": partialPercent,
  "final-two-downpayments": finalTwoDownpayments,
  "final-two-downpayments-skonto": finalTwoDownpaymentsSkonto,
  "reverse-charge-ae": reverseChargeAe,
  "ig-lieferung-k": igLieferungK,
  "ausfuhr-g": ausfuhrG,
  "nicht-steuerbar-o": nichtSteuerbarO,
  "kleinunternehmer-e": kleinunternehmerE,
  "differenz-e": differenzE,
  "betreff-note": betreffNote,
  "lieferanschrift-bg15": lieferanschriftBg15,
  "credit-note-rest-storno": creditNoteRestStorno,
  "foreign-currency-usd": foreignCurrencyUsd,
  "foreign-currency-credit-note": foreignCurrencyCreditNote,
  "language-en-reverse-charge": languageEnReverseCharge,
  "endpoint-leitweg-0204": endpointLeitweg0204,
  "reverse-charge-bt47": reverseChargeBt47,
  "karte-54": karte54,
  "lastschrift-59": lastschrift59,
  "abo-verbrauch-subcent": aboVerbrauchSubcent,
  "abo-verbrauch-subcent-storno": aboVerbrauchSubcentStorno,
  "sammelrechnung-abo": sammelrechnungAbo,
  "abo-im-voraus": aboImVoraus,
  "online-zahlung-bt20": onlineZahlungBt20,
  "online-68": online68,
  "verbraucher-verzugshinweis": verbraucherVerzugshinweis,
  "brutto-rundung-bt114": () => bruttoRundung(),
  "brutto-rundung-bt114-bezahlt": () => bruttoRundung({ paidAmountCents: 999 }),
  "brutto-rundung-bt114-storno": bruttoRundungStorno,
  "brutto-gutschrift-ohne-bt114": bruttoGutschriftOhneRundung,
  "brutto-rundung-bt114-teilgutschrift": bruttoRundungTeilgutschrift,
  "eigenes-konto-ansprechpartner": eigenesKonto,
};

export const SAMPLE_NAMES = Object.keys(SAMPLES);

function buildXml(data: EInvoiceData, format: string): string {
  return format === "cii" ? buildFacturXCII(data) : buildXRechnungUBL(data);
}

function main(): void {
  if (process.argv[2] === "--list") {
    console.log(SAMPLE_NAMES.join(" "));
    return;
  }
  const out = process.argv[2] ?? "tmp/sample-xrechnung.xml";
  const sampleName = process.argv[3] ?? "base";
  const format = process.argv[4] ?? "ubl";

  const factory = SAMPLES[sampleName];
  if (!factory) {
    console.error(`Unbekanntes Beispiel "${sampleName}". Bekannt: ${SAMPLE_NAMES.join(", ")}`);
    process.exit(1);
  }
  const data = factory();

  // EN-16931-Kernvalidierung (nur für UBL implementiert — die Rechenregeln sind
  // formatunabhängig, das XML-Cross-Check in en16931-core.ts liest UBL-Tags).
  if (format === "ubl") {
    const xml = buildXRechnungUBL(data);
    const report = validateXRechnung(data, xml);
    if (!report.valid) {
      console.error(`EN-16931-Kernvalidierung fehlgeschlagen (${sampleName}):\n- ` + report.errors.join("\n- "));
      process.exit(1);
    }
  }

  const xml = buildXml(data, format);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, xml, "utf8");
  console.log(`E-Rechnung geschrieben: ${out} (${sampleName}/${format}, EN-16931-Kernregeln ok)`);
}

main();
