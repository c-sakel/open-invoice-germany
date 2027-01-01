/**
 * Teilrechnung (§ 13 UStG): eine Rechnung ueber einen Teil einer Gesamtleistung, deren
 * Quelle ein Angebot/eine Auftragsbestaetigung (Quote, kind ANGEBOT/AUFTRAGSBESTAETIGUNG)
 * oder ein Lieferschein sein kann. Zwei grundsaetzlich verschiedene Eingabeformen:
 *
 *   - PERCENT/NET_AMOUNT/GROSS_AMOUNT: der Anteil wird je Steuersatz-Bucket der Quelle
 *     berechnet (`splitByTaxRate`, src/lib/pricing/partial.ts) und als EINE ITEM-Zeile
 *     je Bucket ausgewiesen ("Teilleistung ... zu <Quelle Nr.>").
 *   - POSITIONS/QUANTITIES: einzelne Positionen (voll) bzw. Teilmengen einzelner
 *     Positionen werden 1:1 aus der Quelle kopiert; die bereits abgerechnete Menge wird
 *     gegen `billedOfSource` geprueft (keine Doppelabrechnung).
 *
 * Laeuft komplett in einer Transaktion: Quelle laden+pruefen, Rechnung anlegen
 * (ueber `createDraftInvoiceWithinTx`, das bereits Kunde/Zahlungsmethode/ChangeLog
 * uebernimmt), Kopf-Felder (sourceType/sourceId/partialPermille/sourceLineId je Zeile)
 * nachtragen, Relation PARTIAL_OF setzen, Quelle ggf. auf ACCEPTED heben.
 */
import { lockRow } from "@/lib/db-lock";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { mulDivRoundHalfUp, roundHalfUp } from "@/lib/money";
import { computeTaxBreakdown, type TaxBreakdownEntry } from "@/lib/tax";
import { formatTaxPercent } from "@/lib/tax-rate";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { computeLineNet } from "@/lib/pricing/line";
import { splitByTaxRate, fitSplitsToRest, exceededBucket, type BilledNets, type TaxRateSplit } from "@/lib/pricing/partial";
import { PricingError } from "@/lib/pricing/errors";
import { cumulativeShare, type RateBucket } from "@/lib/pricing/allocate";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { linkDocuments } from "@/domain/relations";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { setQuoteStatusWithinTx } from "@/domain/document/status";
import { billedOfSource, billedQuantities, type PartialSourceType } from "@/domain/invoice/billed-quantities";
import { assertChainNotOverbilled, billedViaNotes, loadQuoteChains, lockQuoteChains, quotesOfInvoices } from "@/domain/invoice/chain-billing";
import { assertDeliverySourcesOpen } from "@/domain/invoice/delivery-billing";
import { shareLabel } from "@/domain/invoice/share-label";
import { activeQuoteInvoices, finalizedFinal, invoiceLabel } from "@/domain/invoice/quote-billing";
import { NotFoundError } from "@/domain/errors";
import { ratesOfLines } from "@/domain/settings/tax-rates";
import { parseOss } from "@/domain/product/oss-snapshot";
import { createPartialInvoiceSchema, type CreatePartialInvoiceInput } from "@/schemas";
import type { CreateInvoiceInput } from "@/schemas";
import { linePriceFields } from "@/domain/document/lines";

export class PartialInvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartialInvoiceError";
  }
}

const QUOTE_KINDS_ALLOWED = new Set(["ANGEBOT", "AUFTRAGSBESTAETIGUNG"]);
const QUOTE_STATUS_ALLOWED = new Set(["DRAFT", "SENT", "ACCEPTED"]);
const DELIVERY_NOTE_STATUS_ALLOWED = new Set(["CREATED", "SENT", "DELIVERED"]);

interface PartialSourceLine {
  id: string;
  description: string;
  descriptionLong?: string | null;
  articleNumber?: string | null;
  unit: string;
  quantityMilli: number;
  // B12 (Fix-Welle): DeliveryNoteLine.unitNetPriceCents/taxRate sind nullable
  // (preisloser Lieferschein ist der Normalfall, `showPrices` defaultet auf false) —
  // die Preis-/Steuerpruefung darf deshalb nicht beim Laden ALLER Quellzeilen
  // pauschal fehlschlagen, sondern erst dort, wo eine konkrete Zeile tatsaechlich
  // abgerechnet wird (`positionLinesForMode`/`assertAllLinesPriced`).
  unitNetPriceCents: number | null;
  /** Phase 18f: Einzelpreis in tausendstel Cent (Angebot; Lieferschein erbt ihn ueber die Quellzeile). */
  unitNetPriceMilliCents?: number | null;
  taxRate: number | null;
  taxCategory: string;
  lineNetCents: number;
  /** Phase 16e: OSS-Kategorie der Quellposition (Angebot); Lieferschein: null. */
  ossCategory?: string | null;
  /** Artikel der Quellposition (Lagerbestand); Anteilsrechnungen fuehren keinen. */
  productId?: string | null;
  // Fix-Welle (B1): Positionsrabatt der Quellzeile — ohne diese Felder wuerden
  // POSITIONS/QUANTITIES-Teilrechnungen einen Zeilenrabatt der Quelle stillschweigend
  // fallen lassen und den Kunden ueberhoeht abrechnen (Ruling Koordinator).
  discountPermille: number;
  discountCents: number;
}

interface PartialSource {
  customerId: string;
  number: string;
  status: string;
  taxScheme: string;
  language: string;
  subject: string | null;
  /** Bestellnummer des Kunden (Angebot: Kundenreferenz). */
  orderNumber: string | null;
  /** Projekt des Angebots; beim Lieferschein das seiner Quelle. */
  projectId: string | null;
  /** null: keine Quelle mit Waehrung (manueller Lieferschein) -> Kette Kunde > Einstellung > EUR. */
  currency: string | null;
  paymentTerms: string | null;
  // Fix-Runde 1 (Koordinator): Kopf-Felder der Quelle fuer Snapshot-Konsistenz
  // Angebot/Lieferschein -> Teilrechnung — billingAddressId nur bei QUOTE, shippingAddressId
  // nur bei DELIVERY_NOTE gesetzt (siehe loadPartialSource, "wenn vorhanden").
  contactPersonId: string | null;
  billingAddressId: string | null;
  shippingAddressId: string | null;
  sellerSnapshotJson: string | null;
  buyerSnapshotJson: string | null;
  contactSnapshotJson: string | null;
  // Fix-Runde 2: Anteilsbasis fuer PERCENT/NET_AMOUNT/GROSS_AMOUNT ist die
  // Gesamtleistung NACH Beleg-Rabatt/-Aufschlag der Quelle (Ruling Koordinator) —
  // ohne diese Felder wuerde eine 100 %-Teilrechnung mehr als grossTotalCents
  // ausweisen, sobald die Quelle einen Beleg-Rabatt/-Aufschlag traegt.
  documentDiscountPermille: number;
  documentDiscountCents: number;
  documentChargePermille: number;
  documentChargeCents: number;
  /** Feste Betraege des Belegs, der sie vereinbart (das Angebot, auch hinter einem Lieferschein), und wovon sie gelten. */
  fixed: FixedAdjustment;
  /** Je Position bereits berechnete Menge. */
  billedMilli: Map<string, number>;
  lines: PartialSourceLine[];
}

interface FixedAdjustment {
  discountCents: number;
  chargeCents: number;
  /** Zeilennetto des ganzen Belegs und der Teil davon, der schon ueber Positionen/Mengen berechnet ist. */
  totalCents: number;
  billedCents: number;
}

/** Zeilennetto (vor Beleganpassung) der berechneten Mengen; ist alles berechnet, genau das Zeilennetto des Belegs. */
const listCents = (lines: readonly { id: string; quantityMilli: number; lineNetCents: number }[], milli: ReadonlyMap<string, number>): number =>
  lines.reduce((s, l) => s + cumulativeShare(l.lineNetCents, l.quantityMilli, 0, milli.get(l.id) ?? 0), 0);

interface OriginLine {
  id: string;
  lineNetCents: number;
  description: string;
  descriptionLong: string | null;
  quantityMilli: number;
  unitNetPriceCents: number;
  unitNetPriceMilliCents: number | null;
  taxRate: number;
  taxCategory: string;
  ossCategory: string | null;
  productId: string | null;
  discountPermille: number;
  discountCents: number;
}

interface DeliveryNoteOrigin {
  subject: string | null;
  orderNumber: string | null;
  projectId: string | null;
  taxScheme: string;
  currency: string;
  paymentTerms: string | null;
  billingAddressId: string | null;
  documentDiscountPermille: number;
  documentChargePermille: number;
  fixed: FixedAdjustment;
  /** Ueber diesen Lieferschein berechnetes Zeilennetto der Quelle (Teil von `fixed.billedCents`). */
  ownBilledCents: number;
  lines: Map<string, OriginLine>;
}

/**
 * Quelle (Angebot/Rechnung) eines Lieferscheins fuer die Vererbung (18a). `null`, wenn es
 * keine Quelle gibt, sie in dieser Org fehlt oder einem anderen Kunden gehoert (Altdaten).
 */
async function loadDeliveryNoteOrigin(
  tx: Prisma.TransactionClient,
  orgId: string,
  n: { customerId: string; sourceType: string | null; sourceId: string | null; lines: { id: string }[] },
  billedMilli: ReadonlyMap<string, number>,
): Promise<DeliveryNoteOrigin | null> {
  if (!n.sourceId || (n.sourceType !== "QUOTE" && n.sourceType !== "INVOICE")) return null;
  const sourceId = n.sourceId;
  const adjustments = { documentDiscountPermille: true, documentDiscountCents: true, documentChargePermille: true, documentChargeCents: true } as const;
  const head: (Omit<DeliveryNoteOrigin, "lines" | "orderNumber" | "fixed" | "ownBilledCents"> & { customerId: string; customerReference?: string | null; orderNumber?: string | null; documentDiscountCents: number; documentChargeCents: number }) | null =
    n.sourceType === "QUOTE"
      ? await tx.quote.findFirst({
          where: { id: sourceId, orgId },
          select: { customerId: true, projectId: true, taxScheme: true, currency: true, paymentTerms: true, billingAddressId: true, subject: true, customerReference: true, ...adjustments },
        })
      : await tx.invoice.findFirst({
          where: { id: sourceId, orgId },
          select: { customerId: true, projectId: true, taxScheme: true, currency: true, paymentTerms: true, billingAddressId: true, subject: true, orderNumber: true, ...adjustments },
        });
  if (!head || head.customerId !== n.customerId) return null;

  const lineSelect = { id: true, lineType: true, description: true, descriptionLong: true, articleNumber: true, unit: true, quantityMilli: true, unitNetPriceCents: true, unitNetPriceMilliCents: true, taxRate: true, taxCategory: true, ossCategory: true, productId: true, discountPermille: true, discountCents: true, lineNetCents: true } as const;
  const orderBy = { position: "asc" } as const;
  const srcLines =
    n.sourceType === "QUOTE"
      ? await tx.quoteLine.findMany({ where: { quote: { id: sourceId, orgId } }, select: lineSelect, orderBy })
      : await tx.invoiceLine.findMany({ where: { invoice: { id: sourceId, orgId } }, select: lineSelect, orderBy });
  const byId = new Map(srcLines.map((l) => [l.id, l]));
  const { milli, noteLines } = await billedOfSource(orgId, n.sourceType, srcLines.map((l) => ({ ...l, docId: sourceId })), tx);
  const lines = new Map(noteLines.flatMap((l) => { const src = byId.get(l.sourceLineId); return src ? [[l.id, src] as const] : []; }));
  const ownMilli = new Map<string, number>();
  for (const { id } of n.lines) { const src = lines.get(id); if (src) ownMilli.set(src.id, (ownMilli.get(src.id) ?? 0) + (billedMilli.get(id) ?? 0)); }
  const items = srcLines.filter((l) => l.lineType === "ITEM");
  const billedCents = listCents(items, milli);

  return {
    subject: head.subject,
    orderNumber: head.customerReference ?? head.orderNumber ?? null,
    projectId: head.projectId,
    taxScheme: head.taxScheme,
    currency: head.currency,
    paymentTerms: head.paymentTerms,
    billingAddressId: head.billingAddressId,
    documentDiscountPermille: head.documentDiscountPermille,
    documentChargePermille: head.documentChargePermille,
    fixed: { discountCents: head.documentDiscountCents, chargeCents: head.documentChargeCents, totalCents: items.reduce((s, l) => s + l.lineNetCents, 0), billedCents },
    ownBilledCents: billedCents - listCents(items, new Map([...milli].map(([id, m]) => [id, m - (ownMilli.get(id) ?? 0)]))),
    lines,
  };
}

/** Laedt und validiert die Quelle (mandantengeprueft) — Quote oder DeliveryNote. */
async function loadPartialSource(
  tx: Prisma.TransactionClient,
  orgId: string,
  sourceType: PartialSourceType,
  sourceId: string,
): Promise<PartialSource> {
  if (sourceType === "QUOTE") {
    const q = await tx.quote.findFirst({ where: { id: sourceId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!q) throw new NotFoundError(`Angebot/Auftragsbestaetigung ${sourceId} nicht gefunden.`);
    if (!QUOTE_KINDS_ALLOWED.has(q.kind)) {
      throw new PartialInvoiceError(`Nur ein Angebot/eine Auftragsbestätigung kann Quelle einer Teilrechnung sein (kind: ${q.kind}).`);
    }
    if (!QUOTE_STATUS_ALLOWED.has(q.status)) {
      throw new PartialInvoiceError(`Angebot/Auftragsbestaetigung im Status "${q.status}" kann nicht teilweise abgerechnet werden.`);
    }
    // Keine Vermischung Teil-/Abschlagsrechnung auf derselben Quelle (Ruling Task-2-Facts); stornierte zaehlen nicht.
    const linked = await activeQuoteInvoices(tx, orgId, sourceId);
    if (linked.downpayments.length > 0) {
      throw new PartialInvoiceError("Auf dieser Quelle bestehen bereits Abschlagsrechnungen — Teil- und Abschlagsrechnungen können nicht gemischt werden.");
    }
    const full = linked.converted[0] ?? finalizedFinal(linked);
    if (full) {
      throw new PartialInvoiceError(`${q.number} ist bereits mit der Rechnung ${invoiceLabel(full)} voll berechnet — keine Teilrechnung mehr möglich.`);
    }
    const items = q.lines.filter((l) => l.lineType === "ITEM");
    const { milli } = await billedOfSource(orgId, "QUOTE", items.map((l) => ({ ...l, docId: q.id })), tx);
    return {
      customerId: q.customerId,
      number: q.number ?? "",
      status: q.status,
      taxScheme: q.taxScheme,
      language: q.language,
      subject: q.subject,
      orderNumber: q.customerReference,
      projectId: q.projectId,
      currency: q.currency,
      paymentTerms: q.paymentTerms,
      contactPersonId: q.contactPersonId,
      billingAddressId: q.billingAddressId,
      shippingAddressId: null, // Quote kennt keine eigene Lieferadresse
      sellerSnapshotJson: q.sellerSnapshotJson,
      buyerSnapshotJson: q.buyerSnapshotJson,
      contactSnapshotJson: q.contactSnapshotJson,
      documentDiscountPermille: q.documentDiscountPermille,
      documentDiscountCents: q.documentDiscountCents,
      documentChargePermille: q.documentChargePermille,
      documentChargeCents: q.documentChargeCents,
      fixed: { discountCents: q.documentDiscountCents, chargeCents: q.documentChargeCents, totalCents: items.reduce((s, l) => s + l.lineNetCents, 0), billedCents: listCents(items, milli) },
      billedMilli: milli,
      lines: items.map((l) => ({
        id: l.id,
        description: l.description,
        descriptionLong: l.descriptionLong,
        articleNumber: l.articleNumber,
        unit: l.unit,
        quantityMilli: l.quantityMilli,
        ...linePriceFields(l),
        taxRate: l.taxRate,
        taxCategory: l.taxCategory,
        lineNetCents: l.lineNetCents,
        discountPermille: l.discountPermille,
        discountCents: l.discountCents,
        ossCategory: l.ossCategory,
        productId: l.productId,
      })),
    };
  }

  const n = await tx.deliveryNote.findFirst({ where: { id: sourceId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!n) throw new NotFoundError(`Lieferschein ${sourceId} nicht gefunden.`);
  if (!DELIVERY_NOTE_STATUS_ALLOWED.has(n.status)) {
    throw new PartialInvoiceError(`Lieferschein im Status "${n.status}" kann nicht abgerechnet werden.`);
  }
  // B12 (Fix-Welle): kein eager throw mehr fuer preislose Zeilen — ein Lieferschein ohne
  // Preise (`showPrices: false`, der Normalfall) darf weiterhin per POSITIONS/QUANTITIES
  // abgerechnet werden, solange die tatsaechlich ausgewaehlten Zeilen einen Preis tragen
  // (Pruefung in `positionLinesForMode`/`assertAllLinesPriced`, nicht hier).
  //
  // Phase 18a: stammt der Lieferschein aus einem Angebot/einer Rechnung desselben Kunden,
  // erbt die Teilrechnung Steuerschema, Waehrung, Zahlungsbedingungen, Rechnungsanschrift,
  // Zeilenkategorie, OSS-Kategorie und Positionsrabatt dieser Quelle (alles ueber `tx`,
  // org-gescoped). Ohne passende Quelle bleiben die Standardwerte.
  const billedMilli = await billedQuantities(orgId, "DELIVERY_NOTE", sourceId, tx);
  const origin = await loadDeliveryNoteOrigin(tx, orgId, n, billedMilli);
  const eligible = new Set<string>();
  const lines = n.lines.map((l) => {
    const src = origin?.lines.get(l.id);
    const sameRate = src != null && l.taxRate != null && l.taxRate === src.taxRate;
    const samePrice = sameRate && l.unitNetPriceCents != null && l.unitNetPriceCents === src.unitNetPriceCents;
    // Phase 18f: der Lieferschein fuehrt nur den Cent-Preis; bei gleichem Cent-Preis gilt der
    // (exakte) Milli-Preis der Quellposition, sonst bleibt es beim Cent-Preis.
    const milli = samePrice ? src.unitNetPriceMilliCents : null;
    const inheritDiscount = samePrice && src.quantityMilli > 0;
    if (inheritDiscount) eligible.add(l.id);
    const discountPermille = inheritDiscount ? src.discountPermille : 0;
    const discountCents = inheritDiscount ? roundHalfUp((src.discountCents * l.quantityMilli) / src.quantityMilli) : 0;
    return {
      id: l.id,
      description: l.description,
      // Der Lieferschein fuehrt keinen Langtext: er kommt aus der Quellposition, solange die Bezeichnung dieselbe ist.
      descriptionLong: src?.description === l.description ? src.descriptionLong : null,
      articleNumber: l.articleNumber,
      unit: l.unit,
      quantityMilli: l.quantityMilli,
      unitNetPriceCents: l.unitNetPriceCents,
      unitNetPriceMilliCents: milli,
      taxRate: l.taxRate,
      taxCategory: sameRate ? src.taxCategory : "S",
      ossCategory: sameRate ? src.ossCategory : null,
      productId: l.productId ?? src?.productId ?? null,
      lineNetCents:
        l.unitNetPriceCents != null
          ? computeLineNet({ quantityMilli: l.quantityMilli, unitNetPriceCents: l.unitNetPriceCents, unitNetPriceMilliCents: milli, discountPermille, discountCents }).lineNetCents
          : 0,
      discountPermille,
      discountCents,
    };
  });
  const adjustment = inheritDocumentAdjustment(origin, lines, eligible);
  return {
    customerId: n.customerId,
    number: n.number ?? "",
    status: n.status,
    // Quelle (Angebot/Rechnung) vorhanden: deren Werte; sonst REGULAR und EUR. Das
    // Lieferschein-PDF druckt Preise fest in EUR; ein manueller Lieferschein ergibt daher
    // keine Kundenwaehrung (Ruling Fix-Welle 2, 18a).
    taxScheme: origin?.taxScheme ?? "REGULAR",
    language: n.language,
    subject: origin?.subject ?? null,
    orderNumber: origin?.orderNumber ?? null,
    projectId: origin?.projectId ?? null,
    currency: origin?.currency ?? "EUR",
    paymentTerms: origin?.paymentTerms ?? null,
    contactPersonId: n.contactPersonId,
    billingAddressId: origin?.billingAddressId ?? null, // der Lieferschein selbst fuehrt keine Rechnungsanschrift
    shippingAddressId: n.shippingAddressId,
    sellerSnapshotJson: n.sellerSnapshotJson,
    buyerSnapshotJson: n.buyerSnapshotJson,
    contactSnapshotJson: n.contactSnapshotJson,
    ...adjustment,
    billedMilli,
    lines,
  };
}

/**
 * Belegrabatt/-aufschlag der Quelle fuer einen Lieferschein (der selbst keinen kennt), feste Betraege anteilig. Er gilt
 * wie der Positionsrabatt nur fuer Positionen (`eligible`) mit unveraendertem Preis und Steuersatz. Enthaelt der
 * Lieferschein auch andere, geht der Rabatt stattdessen als Festbetrag an die Positionen; der Aufschlag entfaellt dann.
 */
function inheritDocumentAdjustment(origin: DeliveryNoteOrigin | null, lines: PartialSourceLine[], eligible: ReadonlySet<string>) {
  const none = { documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0, fixed: { discountCents: 0, chargeCents: 0, totalCents: 0, billedCents: 0 } };
  if (!origin || eligible.size === 0) return none;
  const { fixed } = origin;
  if (eligible.size < lines.length) {
    for (const l of lines) {
      if (!eligible.has(l.id)) continue;
      const discount = mulDivRoundHalfUp(l.lineNetCents, origin.documentDiscountPermille, 1000) + cumulativeShare(fixed.discountCents, fixed.totalCents, 0, l.lineNetCents);
      l.discountCents += discount;
      l.lineNetCents = Math.max(0, l.lineNetCents - discount);
    }
    return none;
  }
  const noteCents = lines.reduce((s, l) => s + l.lineNetCents, 0);
  const share = (cents: number): number => cumulativeShare(cents, fixed.totalCents, fixed.billedCents - origin.ownBilledCents, noteCents);
  return {
    documentDiscountPermille: origin.documentDiscountPermille,
    documentDiscountCents: share(fixed.discountCents),
    documentChargePermille: origin.documentChargePermille,
    documentChargeCents: share(fixed.chargeCents),
    fixed,
  };
}

interface BuiltLine {
  description: string;
  descriptionLong?: string | null;
  articleNumber?: string | null;
  unit: string;
  quantityMilli: number;
  unitNetPriceCents: number;
  unitNetPriceMilliCents?: number | null;
  taxRate: number;
  taxCategory: string;
  sourceLineId?: string;
  ossCategory?: string | null;
  productId?: string | null;
  // Fix-Welle (B1): Positionsrabatt, der auf die gebaute Zeile uebertragen wird
  // (0 bei den Anteils-Modi PERCENT/NET_AMOUNT/GROSS_AMOUNT, dort steckt der einzige
  // Rabatt/Aufschlag bereits in den Bucket-Nettobetraegen).
  discountPermille: number;
  discountCents: number;
}

interface BuiltResult {
  lines: BuiltLine[];
  partialPermille: number | null;
  documentDiscountPermille: number;
  documentDiscountCents: number;
  documentChargePermille: number;
  documentChargeCents: number;
}

/**
 * Gesamtleistung der Quelle NACH Beleg-Rabatt/-Aufschlag (Fix-Runde 2) — Grundlage
 * sowohl der PERCENT/NET_AMOUNT/GROSS_AMOUNT-Bucket-Aufteilung als auch des
 * kumulativen Ueberbuchungs-Guards (B3, Fix-Welle) fuer ALLE Modi (auch POSITIONS/
 * QUANTITIES). `computeTaxBreakdown` liefert je Steuersatz den bereits angepassten
 * Nettobetrag; Σ(net+tax) == source.grossTotalCents (QUOTE) exakt.
 */
function sourceAdjustedTotals(source: PartialSource) {
  // B12: preislose Zeilen (Lieferschein, taxRate=null) tragen bereits lineNetCents=0
  // (loadPartialSource) und gehen mit taxRate 0 in eine eigene, wirkungslose Gruppe ein
  // — diese Funktion dient nur als Bezugsgroesse fuer den Ueberbuchungs-Guard/die
  // Bucket-Aufteilung, nicht als Preis-Validierung (die laeuft lazy, siehe
  // assertLinePriced/assertAllLinesPriced).
  const totals = computeTaxBreakdown(
    source.lines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate ?? 0, taxCategory: l.taxCategory })),
    {
      discountPermille: source.documentDiscountPermille,
      discountCents: source.documentDiscountCents,
      chargePermille: source.documentChargePermille,
      chargeCents: source.documentChargeCents,
    },
  );
  if (totals.breakdown.length === 0) {
    throw new PartialInvoiceError("Die Quelle enthält keine abrechenbaren Positionen.");
  }
  return totals;
}

/**
 * B12/B11 (Fix-Welle): PERCENT/NET_AMOUNT/GROSS_AMOUNT rechnen den Anteil ueber die
 * GESAMTE Quelle (Steuersatz-Buckets aus allen Zeilen) — anders als POSITIONS/
 * QUANTITIES, wo nur die tatsaechlich gewaehlten Zeilen einen Preis brauchen, kann ein
 * Anteils-Modus ohne Preis auf JEDER Zeile keine sinnvolle Gesamtleistung bilden. Wird
 * nur fuer die Anteils-Modi aufgerufen (POSITIONS/QUANTITIES pruefen lazy je Zeile,
 * siehe `assertLinePriced`).
 */
function assertAllLinesPriced(source: PartialSource): void {
  const unpriced = source.lines.find((l) => l.unitNetPriceCents == null || l.taxRate == null);
  if (unpriced) {
    throw new PartialInvoiceError(
      `Position "${unpriced.description}" hat keinen Preis/Steuersatz — ein prozentualer/fester Anteil kann nur berechnet werden, wenn alle Positionen der Quelle einen Preis tragen. Nutze POSITIONS/QUANTITIES für preislose Quellen.`,
    );
  }
}

function splitLinesForShareMode(
  input: CreatePartialInvoiceInput,
  source: PartialSource,
  buckets: RateBucket[],
  earlier: EarlierPartials,
): BuiltResult {
  assertAllLinesPriced(source);

  const share = input.mode === "PERCENT" ? { permille: input.permille! } : { amountCents: input.amountCents!, isGross: input.mode === "GROSS_AMOUNT" };
  let splits: TaxRateSplit[];
  try {
    // Ergeben alle Teilrechnungen zusammen 100 %, ist die letzte der Rest je Steuersatz.
    const closing = input.mode === "PERCENT" && earlier.permille !== null && earlier.permille + input.permille! === 1000;
    splits = fitSplitsToRest(buckets, splitByTaxRate(buckets, share), share, earlier.billed, closing);
  } catch (e) {
    if (e instanceof PricingError) throw new PartialInvoiceError(e.message);
    throw e;
  }

  const label = shareLabel(
    "PARTIAL",
    input.mode === "PERCENT"
      ? { permille: input.permille! }
      : { amountCents: input.amountCents!, isGross: input.mode === "GROSS_AMOUNT", currency: source.currency ?? "EUR" },
    source.number,
    resolveDocLanguage(source.language),
  );

  const lines: BuiltLine[] = splits
    .filter((s) => s.netCents > 0 || s.taxCents > 0)
    .map((s) => ({
      description: label,
      unit: "C62",
      quantityMilli: 1000,
      unitNetPriceCents: s.netCents,
      taxRate: s.taxRate,
      taxCategory: s.taxCategory,
      sourceLineId: undefined,
      discountPermille: 0,
      discountCents: 0,
    }));

  if (lines.length === 0) {
    throw new PartialInvoiceError("Der berechnete Anteil ergibt keine abrechenbare Position (Betrag 0).");
  }

  // B1: der Beleg-Rabatt/-Aufschlag der Quelle steckt bereits in den Bucket-Netto-
  // betraegen (adjustedTotals kommt aus computeTaxBreakdown MIT den Beleg-Feldern) —
  // die Teilrechnung selbst traegt deshalb keinen eigenen Beleg-Rabatt/-Aufschlag,
  // sonst wuerde er doppelt wirken.
  return {
    lines,
    partialPermille: input.mode === "PERCENT" ? input.permille! : null,
    documentDiscountPermille: 0,
    documentDiscountCents: 0,
    documentChargePermille: 0,
    documentChargeCents: 0,
  };
}

/**
 * B1 (Fix-Welle, Ruling Koordinator): Beleg-Rabatt/-Aufschlag der Quelle anteilig auf
 * eine POSITIONS/QUANTITIES-Teilrechnung uebertragen — sonst wuerde eine Teilrechnung
 * ueber einzelne Positionen den Beleg-Rabatt der Quelle stillschweigend verlieren und
 * den Kunden ueberhoeht abrechnen. Permille-Anteile werden 1:1 uebernommen (sie
 * skalieren automatisch mit der kleineren abgerechneten Netto-Basis); feste Cent-
 * Anteile werden proportional zum Anteil des abgerechneten Zeilen-Nettos (NACH
 * Zeilenrabatt, VOR Beleganpassung) am gesamten Quell-Netto aufgeteilt, kumulativ gerundet
 * ueber alles, was von der Quelle schon berechnet ist (auch ueber andere Lieferscheine): der letzte Abruf trifft den Rest.
 */
function documentAdjustmentForBilledLines(
  source: PartialSource,
  builtLines: readonly BuiltLine[],
): Pick<BuiltResult, "documentDiscountPermille" | "documentDiscountCents" | "documentChargePermille" | "documentChargeCents"> {
  const { fixed } = source;
  const billedNetCents = builtLines.reduce((s, l) => s + computeLineNet(l).lineNetCents, 0);
  return {
    documentDiscountPermille: source.documentDiscountPermille,
    documentDiscountCents: cumulativeShare(fixed.discountCents, fixed.totalCents, fixed.billedCents, billedNetCents),
    documentChargePermille: source.documentChargePermille,
    documentChargeCents: cumulativeShare(fixed.chargeCents, fixed.totalCents, fixed.billedCents, billedNetCents),
  };
}

/**
 * B12 (Fix-Welle, Ruling Koordinator): Preis-/Steuersatz-Pruefung NUR fuer die
 * tatsaechlich ausgewaehlte Zeile — vorher schlug `loadPartialSource` bereits beim
 * Laden fuer JEDE preislose Lieferschein-Zeile fehl, obwohl `showPrices: false` der
 * Normalfall ist (Lieferscheine sind meist ohne Preise) und die konkret gewaehlten
 * Zeilen durchaus einen Preis tragen koennen.
 */
function assertLinePriced(src: PartialSourceLine): asserts src is PartialSourceLine & { unitNetPriceCents: number; taxRate: number } {
  if (src.unitNetPriceCents == null || src.taxRate == null) {
    throw new PartialInvoiceError(`Position "${src.description}" hat keinen Preis/Steuersatz und kann nicht abgerechnet werden.`);
  }
}

/**
 * Einzeln gerundete Teilmengen koennen zusammen ueber dem Quellbetrag liegen (0,5 + 0,5 Stk. zu 10,01 EUR ergeben
 * 5,01 + 5,01); auch der Belegrabatt einer einzelnen Position rundet anders als der des ganzen Angebots. Der Ueberhang,
 * hoechstens 1 Cent je beteiligter Rechnung und Zeile, geht als Positionsrabatt ab.
 */
function trimRoundingExcess(built: BuiltResult, buckets: readonly RateBucket[], billed: BilledNets): void {
  const lineNet = (l: BuiltLine): number => computeLineNet(l).lineNetCents;
  for (let round = 0; round < 5; round += 1) {
    let changed = false;
    const totals = computeTaxBreakdown(
      built.lines.map((l) => ({ lineNetCents: lineNet(l), taxRate: l.taxRate, taxCategory: l.taxCategory })),
      {
        discountPermille: built.documentDiscountPermille,
        discountCents: built.documentDiscountCents,
        chargePermille: built.documentChargePermille,
        chargeCents: built.documentChargeCents,
      },
    );
    for (const b of totals.breakdown) {
      const key = `${b.taxCategory}:${b.taxRate}`;
      const rest = (buckets.find((s) => s.key === key)?.netCents ?? 0) - (billed.netByKey.get(key) ?? 0);
      const excess = b.netCents - rest;
      const own = built.lines.filter((l) => l.taxRate === b.taxRate && l.taxCategory === b.taxCategory);
      if (excess <= 0 || excess > billed.count + own.length) continue;
      const largest = own.reduce((a, l) => (lineNet(l) > lineNet(a) ? l : a));
      if (lineNet(largest) <= excess) continue;
      largest.discountCents += excess;
      changed = true;
    }
    if (!changed) return;
  }
}

function positionLinesForMode(input: CreatePartialInvoiceInput, source: PartialSource, buckets: RateBucket[], earlier: EarlierPartials): BuiltResult {
  const byId = new Map(source.lines.map((l) => [l.id, l]));
  const billed = source.billedMilli;
  const lines: BuiltLine[] = [];

  if (input.mode === "POSITIONS") {
    for (const lineId of input.lineIds!) {
      const src = byId.get(lineId);
      if (!src) throw new PartialInvoiceError(`Quellposition ${lineId} unbekannt.`);
      assertLinePriced(src);
      const billedMilli = billed.get(lineId) ?? 0;
      if (billedMilli > 0) {
        throw new PartialInvoiceError(`Position "${src.description}" wurde bereits (teilweise) abgerechnet und kann nicht erneut als volle Position gewählt werden.`);
      }
      lines.push({
        description: src.description,
        descriptionLong: src.descriptionLong,
        articleNumber: src.articleNumber,
        unit: src.unit,
        quantityMilli: src.quantityMilli,
        unitNetPriceCents: src.unitNetPriceCents,
        unitNetPriceMilliCents: src.unitNetPriceMilliCents ?? null,
        taxRate: src.taxRate,
        taxCategory: src.taxCategory,
        sourceLineId: lineId,
        ossCategory: src.ossCategory,
        productId: src.productId,
        // B1: volle Position -> Zeilenrabatt unveraendert uebernommen.
        discountPermille: src.discountPermille,
        discountCents: src.discountCents,
      });
    }
  } else {
    for (const q of input.quantities!) {
      const src = byId.get(q.sourceLineId);
      if (!src) throw new PartialInvoiceError(`Quellposition ${q.sourceLineId} unbekannt.`);
      assertLinePriced(src);
      const billedMilli = billed.get(q.sourceLineId) ?? 0;
      const remainingMilli = src.quantityMilli - billedMilli;
      if (q.quantityMilli > remainingMilli) {
        throw new PartialInvoiceError(
          `Menge ${q.quantityMilli} überschreitet die Restmenge ${remainingMilli} für Position "${src.description}".`,
        );
      }
      lines.push({
        description: src.description,
        descriptionLong: src.descriptionLong,
        articleNumber: src.articleNumber,
        unit: src.unit,
        quantityMilli: q.quantityMilli,
        unitNetPriceCents: src.unitNetPriceCents,
        unitNetPriceMilliCents: src.unitNetPriceMilliCents ?? null,
        taxRate: src.taxRate,
        taxCategory: src.taxCategory,
        sourceLineId: q.sourceLineId,
        ossCategory: src.ossCategory,
        productId: src.productId,
        // B1: Teilmenge -> Prozentrabatt 1:1 (skaliert automatisch mit der kleineren
        // Menge ueber computeLineNet), Festbetragsrabatt proportional zur abgerechneten
        // Menge (discountCents gilt fuer die GESAMTE Quellzeile, nicht je Einheit).
        discountPermille: src.discountPermille,
        // Kumulativ gerundet (Cent-Drift): Anteil = round(gesamt * nachher / Quelle) -
        // round(gesamt * vorher / Quelle); `billed` kommt aus derselben Transaktion.
        discountCents: cumulativeShare(src.discountCents, src.quantityMilli, billedMilli, q.quantityMilli),
      });
    }
  }

  if (lines.length === 0) throw new PartialInvoiceError("Mindestens eine Position ist erforderlich.");
  const built: BuiltResult = { lines, partialPermille: null, ...documentAdjustmentForBilledLines(source, lines) };
  trimRoundingExcess(built, buckets, earlier.billed);
  return built;
}

interface EarlierPartials {
  billed: BilledNets;
  /** Zahl der Teilrechnungen ueber Lieferscheine eines Angebots (in `billed` enthalten). */
  viaNotes: number;
  grossCents: number;
  /** Summe der Prozentanteile; null, wenn mindestens eine Teilrechnung keinen Prozentanteil traegt. */
  permille: number | null;
}

/**
 * Aktive (nicht stornierte) Teilrechnungen dieser Quelle — Grundlage des kumulativen Ueberbuchungs-Guards
 * (Fix-Runde 1, HIGH) und des Rests je Steuersatz. DRAFT zaehlt bereits mit (analog `billedQuantities`/
 * `billingStateFor`s `billedPermille`).
 */
async function loadEarlierPartials(tx: Prisma.TransactionClient, orgId: string, sourceType: PartialSourceType, sourceId: string): Promise<EarlierPartials> {
  const active = await tx.invoice.findMany({
    where: { orgId, sourceType, sourceId, type: "PARTIAL", status: { not: "CANCELLED" } },
    select: { grossTotalCents: true, partialPermille: true, taxBreakdownJson: true },
  });
  const netByKey = new Map<string, number>();
  for (const inv of active) {
    for (const e of JSON.parse(inv.taxBreakdownJson) as TaxBreakdownEntry[]) {
      const key = `${e.taxCategory}:${e.taxRate}`;
      netByKey.set(key, (netByKey.get(key) ?? 0) + e.netCents);
    }
  }
  // Ueber Lieferscheine des Angebots berechnet: der Rest je Steuersatz ist entsprechend kleiner.
  const viaNotes = sourceType === "QUOTE" ? billedViaNotes((await loadQuoteChains(tx, orgId, [sourceId]))[0] ?? [], sourceId) : null;
  for (const [key, cents] of viaNotes?.netByKey ?? []) netByKey.set(key, (netByKey.get(key) ?? 0) + cents);
  return {
    billed: { netByKey, count: active.length + (viaNotes?.count ?? 0) },
    viaNotes: viaNotes?.count ?? 0,
    grossCents: active.reduce((s, i) => s + i.grossTotalCents, 0),
    permille: !viaNotes?.count && active.every((i) => i.partialPermille !== null) ? active.reduce((s, i) => s + (i.partialPermille ?? 0), 0) : null,
  };
}

export interface CreatePartialInvoiceOptions {
  actor?: string;
  now?: Date;
}

export async function createPartialInvoice(orgId: string, rawInput: unknown, opts: CreatePartialInvoiceOptions = {}) {
  const input = createPartialInvoiceSchema.parse(rawInput);
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b) schliesst das Fenster unter Postgres (SQLite: No-op).
    if (input.sourceType === "QUOTE") await lockQuoteChains(tx, orgId, [input.sourceId]);
    else {
      await lockRow(tx, "DeliveryNote", input.sourceId, orgId);
      const chosen = input.lineIds ?? input.quantities?.map((q) => q.sourceLineId);
      await assertDeliverySourcesOpen(tx, orgId, input.sourceId, chosen, (m) => new PartialInvoiceError(m));
    }
    const source = await loadPartialSource(tx, orgId, input.sourceType, input.sourceId);
    const adjustedTotals = sourceAdjustedTotals(source);
    const buckets: RateBucket[] = adjustedTotals.breakdown.map((b) => ({
      key: `${b.taxCategory}:${b.taxRate}`,
      taxCategory: b.taxCategory,
      taxRate: b.taxRate,
      netCents: b.netCents,
    }));
    const earlier = await loadEarlierPartials(tx, orgId, input.sourceType, input.sourceId);

    const isShareMode = input.mode === "PERCENT" || input.mode === "NET_AMOUNT" || input.mode === "GROSS_AMOUNT";
    const built = isShareMode
      ? splitLinesForShareMode(input, source, buckets, earlier)
      : positionLinesForMode(input, source, buckets, earlier);

    const createInput: CreateInvoiceInput = {
      customerId: source.customerId,
      type: "PARTIAL",
      taxScheme: source.taxScheme as CreateInvoiceInput["taxScheme"],
      currency: source.currency ?? undefined,
      language: resolveDocLanguage(source.language),
      subject: source.subject ?? undefined,
      orderNumber: source.orderNumber ?? undefined,
      projectId: source.projectId,
      // Leistungszeitpunkt (§14 Abs.4 Nr.6): Quote/DeliveryNote fuehren kein eigenes
      // Lieferdatum-Feld je Teilrechnungs-Anteil — Ersatzweise das Anlagedatum, analog
      // convertDocumentToInvoice (issueDate: now ohne eigenes deliveryDate).
      deliveryDate: now,
      // headerText/footerText bewusst nicht uebernommen -> Rechnungs-Textvorlage greift.
      paymentTerms: source.paymentTerms ?? undefined,
      // Fix-Runde 1 (Koordinator): Ansprechpartner/Rechnungs-/Lieferadresse der Quelle
      // uebernehmen statt der Kunden-Defaults — Snapshot-Konsistenz Angebot/Lieferschein ->
      // Teilrechnung (nur das je Quelltyp vorhandene Feld ist gesetzt, siehe PartialSource).
      // Direkte Uebernahme (kein `?? undefined`): `null` an der Quelle bedeutet "kein
      // Ansprechpartner/keine Adresse gewaehlt" und soll NICHT den Default-Lookup in
      // createDraftInvoiceWithinTx ausloesen (der greift nur bei `undefined`).
      contactPersonId: source.contactPersonId,
      billingAddressId: source.billingAddressId,
      shippingAddressId: source.shippingAddressId,
      // B1 (Fix-Welle): bei POSITIONS/QUANTITIES anteiliger Beleg-Rabatt/-Aufschlag der
      // Quelle (documentAdjustmentForBilledLines); bei den Anteils-Modi 0 (bereits in
      // den Bucket-Nettobetraegen eingepreist, siehe splitLinesForShareMode).
      documentDiscountPermille: built.documentDiscountPermille,
      documentDiscountCents: built.documentDiscountCents,
      documentChargePermille: built.documentChargePermille,
      documentChargeCents: built.documentChargeCents,
      lines: built.lines.map((l) => ({
        lineType: "ITEM",
        description: l.description,
        descriptionLong: l.descriptionLong ?? undefined,
        articleNumber: l.articleNumber ?? undefined,
        quantityMilli: l.quantityMilli,
        unit: l.unit,
        ...linePriceFields(l),
        taxRate: l.taxRate as CreateInvoiceInput["lines"][number]["taxRate"],
        taxCategory: l.taxCategory as CreateInvoiceInput["lines"][number]["taxCategory"],
        discountPermille: l.discountPermille,
        discountCents: l.discountCents,
        ossCategory: parseOss(l.ossCategory),
        productId: l.productId ?? undefined,
      })),
    };

    const invoice = await createDraftInvoiceWithinTx(tx, orgId, createInput, { actor, now, inheritedProjectId: source.projectId, inheritedTaxRates: ratesOfLines(built.lines) });

    // B3 (Fix-Welle): kumulativer Ueberbuchungs-Guard fuer ALLE Modi (vorher nur
    // PERCENT/NET_AMOUNT/GROSS_AMOUNT) — ohne ihn liess sich dieselbe Quelle per
    // POSITIONS/QUANTITIES nach einer bereits ausgeschoepften PERCENT-Teilrechnung
    // (sourceLineId = null, von `billedQuantities` nicht erfasst) beliebig oft ueber
    // 100 % hinaus abrechnen. Vergleich auf den tatsaechlich persistierten Summen der Rechnung (nicht auf einer
    // separat vorgerechneten Schaetzung) — ein Verstoss wirft und rollt die ganze Transaktion zurueck.
    // Netto gilt die Grenze je Steuersatz exakt. Brutto darf jede Rechnung je Steuersatz 1 Cent darueber liegen,
    // weil sie ihre Steuer selbst rundet (3 x 10,03 EUR netto zu 19 %: 35,82 statt 35,81 EUR).
    const sourceGrossCents = adjustedTotals.grossTotalCents;
    const sumGrossCents = earlier.grossCents + invoice.grossTotalCents;
    const added = JSON.parse(invoice.taxBreakdownJson) as TaxBreakdownEntry[];
    const exceeded = exceededBucket(buckets, added.map((e) => ({ key: `${e.taxCategory}:${e.taxRate}`, netCents: e.netCents })), earlier.billed);
    if (sumGrossCents > sourceGrossCents + (earlier.billed.count + 1) * buckets.length) {
      throw new PartialInvoiceError(`Die Summe der Teilrechnungen (${sumGrossCents} Cent) würde die Gesamtleistung (${sourceGrossCents} Cent) übersteigen.`);
    }
    if (exceeded) {
      const rate = formatTaxPercent(Number(exceeded.key.split(":")[1]));
      throw new PartialInvoiceError(
        `Die Summe der Teilrechnungen (${exceeded.billedNetCents} Cent netto zu ${rate}${earlier.viaNotes > 0 ? ", auch über Lieferscheine" : ""}) würde die Gesamtleistung zu diesem Steuersatz (${exceeded.sourceNetCents} Cent netto) übersteigen.`,
      );
    }

    // Fix-Runde 1 (Koordinator): Seller-/Buyer-/Kontakt-Snapshot der Quelle uebernehmen
    // statt live aus dem (moeglicherweise seither geaenderten) Kundenstamm neu zu bauen —
    // Snapshot-Konsistenz Angebot/Lieferschein -> Teilrechnung.
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        partialPermille: built.partialPermille,
        sellerSnapshotJson: source.sellerSnapshotJson,
        buyerSnapshotJson: source.buyerSnapshotJson,
        contactSnapshotJson: source.contactSnapshotJson,
        snapshotSource: "INHERITED",
        snapshotAt: now,
      },
    });

    if (built.lines.some((l) => l.sourceLineId)) {
      for (let i = 0; i < invoice.lines.length; i++) {
        const sourceLineId = built.lines[i]?.sourceLineId;
        if (sourceLineId) {
          await tx.invoiceLine.update({ where: { id: invoice.lines[i].id }, data: { sourceLineId } });
        }
      }
    }

    await linkDocuments(tx, {
      orgId,
      fromType: "INVOICE",
      fromId: invoice.id,
      toType: input.sourceType,
      toId: input.sourceId,
      relationType: "PARTIAL_OF",
    });

    // Direkt, ueber Lieferscheine und ueber Angebot bzw. AB derselben Kette: alle Wege zusammen hoechstens 100 %.
    const quoteIds = await quotesOfInvoices(tx, orgId, [invoice.id]);
    await assertChainNotOverbilled(tx, orgId, quoteIds, invoice.id, (m) => new PartialInvoiceError(m));

    if (input.sourceType === "QUOTE" && (source.status === "DRAFT" || source.status === "SENT")) {
      await setQuoteStatusWithinTx(tx, orgId, input.sourceId, "ACCEPTED", { actor, now });
    }

    await appendChangeLog(tx, {
      orgId,
      entity: "INVOICE",
      entityId: invoice.id,
      action: "PARTIAL_INVOICE_CREATE",
      actor,
      at: now,
      diff: { sourceType: input.sourceType, sourceId: input.sourceId, mode: input.mode },
    });

    return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: { orderBy: { position: "asc" } } } });
  }));
}
