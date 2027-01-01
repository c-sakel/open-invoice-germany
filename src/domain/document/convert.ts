/**
 * Generische Dokumentkonvertierung: Angebot -> Auftragsbestaetigung, Angebot/AB/Proforma
 * -> Rechnung (Entwurf), Angebot/AB/Rechnung -> Lieferschein (mit Teilmengen). Jede
 * Konvertierung schreibt eine DocumentRelation (src/domain/relations.ts) und einen
 * ChangeLog-Eintrag in derselben Transaktion wie die jeweilige Schreiboperation.
 */
import { berlinDayPlus } from "@/lib/berlin-time";
import { lockRow } from "@/lib/db-lock";
import { dbInternal } from "@/lib/db";
import { computeTaxBreakdown } from "@/lib/tax";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity, type ActivityEntityType } from "@/domain/activity/log";
import { linkDocuments } from "@/domain/relations";
import { createBusinessDocumentWithinTx } from "@/domain/document/create";
import { createDeliveryNoteWithinTx } from "@/domain/delivery-note/create";
import { remainingQuantities, assertNoOverDelivery, loadSourceLines, type DeliverySourceType } from "@/domain/delivery-note/quantities";
import { assertChainNotOverbilled, lockQuoteChains } from "@/domain/invoice/chain-billing";
import { activeQuoteInvoices, invoiceLabel } from "@/domain/invoice/quote-billing";
import { pickTextTemplate } from "@/domain/text-template/pick";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { setQuoteStatusWithinTx, effectiveQuoteStatus } from "@/domain/document/status";
import { loadDocumentSettings } from "@/domain/document/settings";
import { ratesOfLines } from "@/domain/settings/tax-rates";
import { parseOss } from "@/domain/product/oss-snapshot";
import { convertDocumentSchema, type ConvertDocumentInput, type TaxCategory } from "@/schemas";
import type { Invoice, Quote, DeliveryNote } from "@/generated/prisma/client";
import { linePriceFields } from "@/domain/document/lines";
import { frozenPrintOptionsSchema } from "@/schemas/settings";


export class ConvertError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConvertError";
  }
}

interface ConvertOptions {
  actor?: string;
  now?: Date;
}
type ResolvedConvertOptions = Required<ConvertOptions>;

// W2 (Fix-Runde 2): erlaubte Quellstatus je Zielkonvertierung, geprueft gegen den
// EFFEKTIVEN Status (effectiveQuoteStatus, EXPIRED eingeschlossen). AB (Auftrags-
// bestaetigung) ist bereits eine Zusage — nur DRAFT/SENT duerfen noch in eine Rechnung
// umgewandelt werden, waehrend ein Angebot zusaetzlich aus ACCEPTED/EXPIRED heraus darf.
const ANGEBOT_TO_AB_STATUSES = new Set(["DRAFT", "SENT", "ACCEPTED", "EXPIRED"]);
const QUOTE_TO_DELIVERY_NOTE_STATUSES = new Set(["DRAFT", "SENT", "ACCEPTED", "EXPIRED"]);

// Fix-Runde 2 (Re-Review): erlaubte Quellstatus fuer die Umwandlung in eine Rechnung, je
// Quote-Kind. PROFORMA fehlte bisher komplett (keine Pruefung) — jetzt wie ANGEBOT
// behandelt (DRAFT/SENT/ACCEPTED/EXPIRED); AUFTRAGSBESTAETIGUNG bleibt auf DRAFT/SENT
// eingeschraenkt (bereits eine Zusage).
const ALLOWED_SOURCE_STATUS_FOR_INVOICE: Record<string, Set<string>> = {
  ANGEBOT: new Set(["DRAFT", "SENT", "ACCEPTED", "EXPIRED"]),
  PROFORMA: new Set(["DRAFT", "SENT", "ACCEPTED", "EXPIRED"]),
  AUFTRAGSBESTAETIGUNG: new Set(["DRAFT", "SENT"]),
};

/** Wandelt ein Geschaeftsdokument (Angebot/AB/Proforma) in eine Rechnung um (DRAFT). */
export async function convertDocumentToInvoice(orgId: string, documentId: string, opts: ConvertOptions = {}): Promise<Invoice> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b) als erste Anweisung: serialisiert parallele Umwandlungen unter Postgres;
    // die Pruefungen unten lesen erst nach der Sperre.
    await lockQuoteChains(tx, orgId, [documentId]);
    const q = await tx.quote.findFirst({ where: { id: documentId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!q) throw new ConvertError("Dokument nicht gefunden.");
    const linked = await activeQuoteInvoices(tx, orgId, documentId);
    // Nach dem Storno der Rechnung ist die Leistung wieder offen (`linked` kennt nur nicht stornierte).
    if (linked.converted[0]) throw new ConvertError(`Dokument wurde bereits in eine Rechnung umgewandelt: ${invoiceLabel(linked.converted[0])}.`);

    {
      const eff = effectiveQuoteStatus({ status: q.status, validUntil: q.validUntil }, now);
      const allowed = ALLOWED_SOURCE_STATUS_FOR_INVOICE[q.kind];
      if (allowed && !allowed.has(eff)) {
        throw new ConvertError(`Dokument im Status "${eff}" kann nicht in eine Rechnung umgewandelt werden.`);
      }
    }

    // Bereits (teil-)berechnete Leistung nicht ein zweites Mal voll berechnen.
    if (linked.finals[0]) throw new ConvertError(`Zu ${q.number} besteht bereits die Schlussrechnung ${invoiceLabel(linked.finals[0])}.`);
    if (linked.downpayments[0]) {
      throw new ConvertError(`Zu ${q.number} besteht die Abschlagsrechnung ${invoiceLabel(linked.downpayments[0])}. Bitte den Rest über die Schlussrechnung abrechnen.`);
    }
    if (linked.partials[0]) throw new ConvertError(`Zu ${q.number} besteht die Teilrechnung ${invoiceLabel(linked.partials[0])}. Bitte den Rest als weitere Teilrechnung abrechnen.`);

    // Nicht-ITEM-Zeilen (HEADING/TEXT/SUBTOTAL) gehen nie in Summen/Steuerberechnung ein (§8).
    const itemLines = q.lines.filter((l) => l.lineType === "ITEM");
    const totals = computeTaxBreakdown(
      itemLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
      {
        discountPermille: q.documentDiscountPermille,
        discountCents: q.documentDiscountCents,
        chargePermille: q.documentChargePermille,
        chargeCents: q.documentChargeCents,
      },
    );

    // Kopf-/Fusstext bewusst nicht uebernommen ("Hiermit bieten wir an ..."): wie bei der AB greift die eigene
    // Textvorlage, hier die der Rechnung. Zahlungsbedingungen sind vereinbart und bleiben.
    // Belegsprache (Phase 16b): die Rechnung erbt die Sprache des Angebots/der AB.
    const language = resolveDocLanguage(q.language);
    const headerText = await pickTextTemplate(tx, orgId, "INVOICE", "HEAD", language);
    const footerText = await pickTextTemplate(tx, orgId, "INVOICE", "FOOT", language);
    const paymentTerms = q.paymentTerms ?? (await pickTextTemplate(tx, orgId, "INVOICE", "TERMS_PAYMENT", language));

    const settings = await loadDocumentSettings(orgId, tx);

    // Fehlt eine Zahlungsmethode am Dokument (Quote kennt keine eigene), greift zuerst die
    // Standard-Zahlungsmethode des Kunden (gleiches Muster wie createDraftInvoiceWithinTx),
    // danach die Org-weite Standard-Zahlungsmethode (Phase 7, `defaultPaymentMethodId`).
    const customer = await tx.customer.findUnique({
      where: { id: q.customerId },
      select: { defaultPaymentMethodId: true, defaultPaymentTermsDays: true, orderReference: true },
    });
    // Das Angebot kennt keine Lieferadresse: wie bei direkt angelegten Rechnungen gilt die Vorgabe des Kunden.
    const shipping = await tx.customerAddress.findFirst({ where: { orgId, customerId: q.customerId, type: "SHIPPING", isDefault: true }, select: { id: true } });
    const paymentMethodId = customer?.defaultPaymentMethodId ?? settings.defaultPaymentMethodId ?? undefined;
    const method = paymentMethodId
      ? await tx.paymentMethod.findFirst({ where: { id: paymentMethodId, orgId }, select: { paymentTermsDays: true } })
      : null;

    // Faelligkeit/Leistungsdatum (Phase 7, §33; S1 Fix-Welle) — dieselbe Prioritaet wie
    // createDraftInvoiceWithinTx: Customer.defaultPaymentTermsDays > Zahlungsmethode >
    // invoiceDueDays > 14 Tage.
    const paymentTermsDays = customer?.defaultPaymentTermsDays ?? method?.paymentTermsDays ?? settings.invoiceDueDays ?? 14;
    const dueDate = berlinDayPlus(now, paymentTermsDays);
    const deliveryDate = settings.autoDeliveryDate ? now : undefined;

    const invoice = await tx.invoice.create({
      data: {
        orgId: q.orgId,
        customerId: q.customerId,
        language,
        type: "INVOICE",
        status: "DRAFT",
        taxScheme: q.taxScheme,
        currency: q.currency,
        issueDate: now,
        dueDate,
        deliveryDate,
        // Kopfangaben des Dokuments; `null` heisst "nicht gewaehlt" und bleibt so (wie partial.ts).
        subject: q.subject,
        orderNumber: q.customerReference ?? customer?.orderReference,
        projectId: q.projectId,
        contactPersonId: q.contactPersonId,
        billingAddressId: q.billingAddressId,
        shippingAddressId: shipping?.id ?? null,
        notes: q.notes,
        internalNotes: q.internalNotes,
        headerText,
        footerText,
        paymentTerms,
        documentDiscountPermille: q.documentDiscountPermille,
        documentDiscountCents: q.documentDiscountCents,
        documentChargePermille: q.documentChargePermille,
        documentChargeCents: q.documentChargeCents,
        documentChargeReason: q.documentChargeReason,
        paymentMethodId,
        netTotalCents: totals.netTotalCents,
        taxTotalCents: totals.taxTotalCents,
        grossTotalCents: totals.grossTotalCents,
        taxBreakdownJson: JSON.stringify(totals.breakdown),
        lines: {
          create: q.lines.map((l) => ({
            position: l.position,
            lineType: l.lineType,
            description: l.description,
            descriptionLong: l.descriptionLong,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            ...linePriceFields(l),
            taxRate: l.taxRate,
            taxCategory: l.taxCategory,
            discountPermille: l.discountPermille,
            discountCents: l.discountCents,
            lineNetCents: l.lineNetCents,
            ossCategory: l.lineType === "ITEM" ? l.ossCategory : null,
            productId: l.lineType === "ITEM" ? l.productId : null,
          })),
        },
      },
    });

    // Status bleibt unveraendert (der Abrechnungsstand ergibt sich aus der Relation, nicht
    // mehr aus einem eigenen CONVERTED-Status) — nur die Verknuepfung wird gesetzt.
    await tx.quote.update({ where: { id: documentId }, data: { convertedToInvoiceId: invoice.id } });
    await linkDocuments(tx, { orgId: q.orgId, fromType: "QUOTE", fromId: documentId, toType: "INVOICE", toId: invoice.id, relationType: "CONVERTED_TO" });
    await assertChainNotOverbilled(tx, orgId, [documentId], invoice.id, (m) => new ConvertError(m));
    await appendChangeLog(tx, {
      orgId: q.orgId,
      entity: "INVOICE",
      entityId: invoice.id,
      action: "CREATE",
      actor,
      at: now,
      diff: { fromDocument: q.number, kind: q.kind },
    });
    await logActivity(tx, { orgId: q.orgId, entityType: "QUOTE", entityId: documentId, type: "CONVERTED", actor, at: now, data: { toInvoice: invoice.id } });

    return invoice;
  }));
}

/**
 * Druckoptionen des Angebots fuer die AB. Nach dem Versand sind sie samt aufgeloestem Layout eingefroren; das Layout
 * entfaellt dann, weil sonst die Layout-Zuordnung der Auftragsbestaetigung nicht mehr greift.
 */
function inheritedPrintOptions(src: { status: string; printOptionsJson: string | null }): string | null {
  if (!src.printOptionsJson || src.status === "DRAFT") return src.printOptionsJson;
  const parsed = frozenPrintOptionsSchema.safeParse(JSON.parse(src.printOptionsJson));
  if (!parsed.success) return null;
  return JSON.stringify({ ...parsed.data, layoutId: undefined, layoutVersionId: undefined });
}

/**
 * Wandelt ein Angebot in eine Auftragsbestaetigung um: neues Dokument mit kopierten
 * Positionen (createBusinessDocument uebernimmt Nummernkreis, Snapshot und AB-Textvorlage),
 * Relation CONVERTED_TO. Das Angebot wird — sofern noch nicht entschieden — auf ACCEPTED
 * gesetzt (Ruling); PROFORMA kann NICHT in eine AB umgewandelt werden. Statuswechsel,
 * Erstellung, Relation und ChangeLog laufen in EINER Transaktion (Lastenheft 50) — schlaegt
 * ein Schritt fehl, bleibt weder der Statuswechsel noch die AB noch die Relation stehen.
 */
async function convertQuoteToOrderConfirmation(orgId: string, fromId: string, opts: ResolvedConvertOptions): Promise<Quote> {
  const { actor, now } = opts;

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b) als erste Anweisung (serialisiert parallele Umwandlungen und den Statuswechsel).
    await lockRow(tx, "Quote", fromId, orgId);
    const src = await tx.quote.findFirst({ where: { id: fromId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!src) throw new ConvertError("Angebot nicht gefunden.");
    if (src.kind !== "ANGEBOT") throw new ConvertError("Nur ein Angebot kann in eine Auftragsbestätigung umgewandelt werden.");

    const eff = effectiveQuoteStatus({ status: src.status, validUntil: src.validUntil }, now);
    if (!ANGEBOT_TO_AB_STATUSES.has(eff)) {
      throw new ConvertError(`Angebot im Status "${eff}" kann nicht in eine Auftragsbestätigung umgewandelt werden.`);
    }
    if (eff === "DRAFT" || eff === "SENT" || eff === "EXPIRED") {
      await setQuoteStatusWithinTx(tx, orgId, fromId, "ACCEPTED", { actor, now });
    }

    const ab = await createBusinessDocumentWithinTx(
      tx,
      orgId,
      {
        kind: "AUFTRAGSBESTAETIGUNG",
        customerId: src.customerId,
        language: resolveDocLanguage(src.language),
        taxScheme: src.taxScheme,
        currency: src.currency,
        subject: src.subject ?? undefined,
        customerReference: src.customerReference ?? undefined,
        projectId: src.projectId,
        contactPersonId: src.contactPersonId ?? undefined,
        billingAddressId: src.billingAddressId ?? undefined,
        deliveryTerms: src.deliveryTerms ?? undefined,
        paymentTerms: src.paymentTerms ?? undefined,
        notes: src.notes ?? undefined,
        internalNotes: src.internalNotes ?? undefined,
        // headerText/footerText bewusst nicht uebernommen -> AB-Textvorlage greift.
        documentDiscountPermille: src.documentDiscountPermille,
        documentDiscountCents: src.documentDiscountCents,
        documentChargePermille: src.documentChargePermille,
        documentChargeCents: src.documentChargeCents,
        documentChargeReason: src.documentChargeReason ?? undefined,
        lines: src.lines.map((l) => ({
          lineType: l.lineType as "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL",
          description: l.description,
          descriptionLong: l.descriptionLong ?? undefined,
          articleNumber: l.articleNumber ?? undefined,
          quantityMilli: l.quantityMilli,
          unit: l.unit,
          ...linePriceFields(l),
          taxRate: l.taxRate,
          taxCategory: l.taxCategory as TaxCategory,
          discountPermille: l.discountPermille,
          discountCents: l.discountCents,
          ossCategory: parseOss(l.ossCategory),
          productId: l.productId ?? undefined,
        })),
      },
      { actor, now, inheritedProjectId: src.projectId, inheritedTaxRates: ratesOfLines(src.lines) },
    );

    const printOptionsJson = inheritedPrintOptions(src);
    if (printOptionsJson) await tx.quote.update({ where: { id: ab.id }, data: { printOptionsJson } });

    await linkDocuments(tx, { orgId, fromType: "QUOTE", fromId, toType: "QUOTE", toId: ab.id, relationType: "CONVERTED_TO" });
    await logActivity(tx, { orgId, entityType: "QUOTE", entityId: fromId, type: "CONVERTED", actor, at: now, data: { toOrderConfirmation: ab.id } });

    return { ...ab, printOptionsJson };
  }));
}

/**
 * Wandelt Angebot/AB/Rechnung in einen Lieferschein um — Mengen = Eingabe oder Restmengen.
 * W1 (Fix-Runde 2, 17b): Laden der Restmengen UND die Ueberlieferungspruefung laufen
 * INNERHALB derselben Transaktion wie das Anlegen des Lieferscheins. Unter Postgres
 * (READ COMMITTED) serialisiert die Zeilensperre `lockRow` auf der Quelle (17b) parallele
 * Anlagen auf dieselbe Restmenge; unter SQLite serialisiert die Schreibtransaktion ohnehin
 * (siehe LIMITATIONEN.md). Erstellung,
 * Relation und ChangeLog laufen in EINER Transaktion (Lastenheft 50).
 */
async function convertToDeliveryNote(orgId: string, input: ConvertDocumentInput, opts: ResolvedConvertOptions): Promise<DeliveryNote> {
  const fromType = input.fromType as DeliverySourceType;
  const fromId = input.fromId;

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b, W1): serialisiert parallele Lieferscheine aus derselben Quelle unter Postgres (SQLite: No-op).
    await lockRow(tx, fromType === "QUOTE" ? "Quote" : "Invoice", fromId, orgId);
    let sourceLanguage: string | undefined;
    let contactPersonId: string | undefined;
    let shippingAddressId: string | undefined;
    if (fromType === "QUOTE") {
      const src = await tx.quote.findFirst({ where: { id: fromId, orgId }, select: { status: true, validUntil: true, language: true, contactPersonId: true } });
      if (!src) throw new ConvertError("Dokument nicht gefunden.");
      sourceLanguage = src.language;
      contactPersonId = src.contactPersonId ?? undefined;
      const eff = effectiveQuoteStatus({ status: src.status, validUntil: src.validUntil }, opts.now);
      if (!QUOTE_TO_DELIVERY_NOTE_STATUSES.has(eff)) {
        throw new ConvertError(`Dokument im Status "${eff}" kann nicht in einen Lieferschein umgewandelt werden.`);
      }
    } else {
      const src = await tx.invoice.findFirst({ where: { id: fromId, orgId }, select: { status: true, language: true, contactPersonId: true, shippingAddressId: true, shippingAddress: { select: { type: true } } } });
      if (!src) throw new ConvertError("Rechnung nicht gefunden.");
      sourceLanguage = src.language;
      contactPersonId = src.contactPersonId ?? undefined;
      // Eine Rechnung darf an eine Rechnungsadresse liefern, der Lieferschein nicht: dann gilt die Vorgabe des Kunden.
      if (src.shippingAddress && src.shippingAddress.type !== "BILLING") shippingAddressId = src.shippingAddressId ?? undefined;
      if (src.status === "CANCELLED") {
        throw new ConvertError("Stornierte Rechnung kann nicht in einen Lieferschein umgewandelt werden.");
      }
    }

    const { customerId, lines: sourceLines } = await loadSourceLines(orgId, fromType, fromId, tx);
    const remaining = await remainingQuantities(orgId, fromType, fromId, tx);
    const requested = input.quantities ?? remaining.filter((r) => r.remainingMilli > 0).map((r) => ({ sourceLineId: r.sourceLineId, quantityMilli: r.remainingMilli }));
    assertNoOverDelivery(remaining, requested);

    const sourceLineMap = new Map(sourceLines.map((l) => [l.id, l]));
    const lines = requested
      .filter((r) => r.quantityMilli > 0)
      .map((r) => {
        const src = sourceLineMap.get(r.sourceLineId);
        if (!src) throw new ConvertError(`Quellposition ${r.sourceLineId} unbekannt.`);
        return {
          description: src.description,
          articleNumber: src.articleNumber ?? undefined,
          productId: src.productId ?? undefined,
          quantityMilli: r.quantityMilli,
          unit: src.unit,
          sourceType: fromType,
          sourceId: fromId,
          sourceLineId: r.sourceLineId,
          unitNetPriceCents: src.unitNetPriceCents,
          taxRate: src.taxRate,
        };
      });
    if (lines.length === 0) throw new ConvertError("Keine Restmenge zum Liefern vorhanden.");

    const note = await createDeliveryNoteWithinTx(
      tx,
      orgId,
      {
        customerId,
        language: resolveDocLanguage(sourceLanguage),
        // Ohne Angabe an der Quelle greift die Vorgabe des Kunden.
        contactPersonId,
        shippingAddressId,
        sourceType: fromType,
        sourceId: fromId,
        deliveryDate: input.deliveryDate,
        // showPrices/showTax/showArticleNumber/showDescription/showDeliveryAddress bewusst
        // NICHT hier vorgegeben (Phase 7, §33) — createDeliveryNoteWithinTx belegt sie aus
        // den dnShow*-Org-Einstellungen vor.
        lines,
      },
      { ...opts, inheritedTaxRates: ratesOfLines(lines) },
    );

    await linkDocuments(tx, { orgId, fromType, fromId, toType: "DELIVERY_NOTE", toId: note.id, relationType: "DELIVERED_BY" });
    const sourceEntityType: ActivityEntityType = fromType === "QUOTE" ? "QUOTE" : "INVOICE";
    await logActivity(tx, { orgId, entityType: sourceEntityType, entityId: fromId, type: "CONVERTED", actor: opts.actor, at: opts.now, data: { toDeliveryNote: note.id } });

    return note;
  }));
}

/** Generischer Einstieg: dispatcht nach `toKind`, parst die Eingabe selbst. */
export async function convertDocument(
  orgId: string,
  rawInput: unknown,
  opts: ConvertOptions = {},
): Promise<{ type: "QUOTE" | "INVOICE" | "DELIVERY_NOTE"; id: string }> {
  const input = convertDocumentSchema.parse(rawInput);
  const resolved: ResolvedConvertOptions = { actor: opts.actor ?? "system", now: opts.now ?? new Date() };

  if (input.toKind === "INVOICE") {
    if (input.fromType !== "QUOTE") throw new ConvertError("Nur ein Geschäftsdokument kann in eine Rechnung umgewandelt werden.");
    const invoice = await convertDocumentToInvoice(orgId, input.fromId, resolved);
    return { type: "INVOICE", id: invoice.id };
  }

  if (input.toKind === "AUFTRAGSBESTAETIGUNG") {
    if (input.fromType !== "QUOTE") throw new ConvertError("Nur ein Angebot kann in eine Auftragsbestätigung umgewandelt werden.");
    const ab = await convertQuoteToOrderConfirmation(orgId, input.fromId, resolved);
    return { type: "QUOTE", id: ab.id };
  }

  const note = await convertToDeliveryNote(orgId, input, resolved);
  return { type: "DELIVERY_NOTE", id: note.id };
}
