/**
 * Bearbeitet einen Rechnungsentwurf (DRAFT): Kopfdaten und Positionen werden ersetzt,
 * Summen/Steueraufschluesselung neu berechnet. Nur Entwuerfe sind editierbar —
 * festgeschriebene Rechnungen aendern sich nur ueber Storno/Gutschrift/Korrekturrechnung
 * (Lastenheft 51, Guard in src/lib/db.ts). Muster: updateDraftDocument
 * (src/domain/document/update.ts).
 */
import { dbInternal } from "@/lib/db";
import { computeLineNet } from "@/lib/pricing/line";
import { computeTaxBreakdown } from "@/lib/tax";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { assertOverrideAllowed } from "@/domain/fx/correction";
import { logActivity } from "@/domain/activity/log";
import { matchLines, normalizeLines } from "@/domain/document/lines";
import { noteLinesOfSource, reattachNoteLines } from "@/domain/delivery-note/source-lines";
import { resolveLineOssCategories } from "@/domain/product/oss-snapshot";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { assertAssignable } from "@/domain/cost-center/manage";
import { assertProjectAssignable } from "@/domain/project/manage";
import { NotFoundError } from "@/domain/errors";
import { isShareLine } from "./share-label";
import { normalizeCardFields } from "./direct-debit";
import { draftPayableCents, roundingAllowedFor } from "./amounts";
import { grossRoundingCents } from "@/domain/document/price-input";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { updateInvoiceSchema, resolveLineCategories, type TaxScheme as TaxSchemeValue } from "@/schemas";
import type { Prisma } from "@/generated/prisma/client";

export class InvoiceUpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceUpdateError";
  }
}

type InvoiceWithLines = Prisma.InvoiceGetPayload<{ include: { lines: true } }>;

/**
 * Aktualisiert einen Rechnungsentwurf. Nur `status === "DRAFT"` darf bearbeitet werden —
 * festgeschriebene Rechnungen wirft InvoiceUpdateError (GoBD, Lastenheft 51). Positionen
 * werden bei Angabe VOLLSTAENDIG ersetzt (deleteMany + create, wie updateDraftDocument);
 * Nicht-ITEM-Zeilen (HEADING/TEXT/SUBTOTAL) gehen nie in die Summen ein (§8).
 */
export interface UpdateDraftInvoiceOptions {
  /**
   * Brutto-Eingabe (REST/MCP): Zielbrutto der neuen Positionen; die Differenz zum Gesamtbetrag wird als
   * Rundungsbetrag BT-114 gespeichert (`grossRoundingCents`). Ohne Angabe gilt: neue Positionen oder ein
   * geaenderter Gesamtbetrag setzen den Rundungsbetrag auf 0 (Nettobeleg).
   */
  grossTargetCents?: number;
}

export async function updateDraftInvoice(
  orgId: string,
  id: string,
  rawInput: unknown,
  actor: string,
  opts: UpdateDraftInvoiceOptions = {},
): Promise<InvoiceWithLines> {
  const input = updateInvoiceSchema.parse(rawInput);
  const now = new Date();

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({ where: { id, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!invoice) throw new NotFoundError(`Rechnung ${id} nicht gefunden.`);
    if (invoice.status !== "DRAFT") {
      throw new InvoiceUpdateError(`Nur Entwürfe (DRAFT) können bearbeitet werden (aktueller Status "${invoice.status}").`);
    }

    if (input.customerId && input.customerId !== invoice.customerId) {
      const customer = await tx.customer.findFirst({ where: { id: input.customerId, orgId } });
      if (!customer) throw new NotFoundError("Kunde nicht gefunden.");
    }
    // Fix-Runde 1: Ansprechpartner/Adressen gegen den EFFEKTIVEN Kunden pruefen (den neu
    // gesetzten, sonst den bestehenden) UND die Organisation — sonst koennte ein
    // Ansprechpartner/eine Adresse eines ANDEREN Kunden derselben Org unbemerkt uebernommen
    // werden (z. B. wenn nur contactPersonId geaendert wird, ohne customerId anzugeben).
    const effectiveCustomerIdForContacts = input.customerId ?? invoice.customerId;
    if (input.contactPersonId) {
      const contact = await tx.contactPerson.findFirst({ where: { id: input.contactPersonId, orgId, customerId: effectiveCustomerIdForContacts } });
      if (!contact) throw new NotFoundError("Ansprechpartner nicht gefunden.");
    }
    if (input.billingAddressId) {
      const address = await tx.customerAddress.findFirst({ where: { id: input.billingAddressId, orgId, customerId: effectiveCustomerIdForContacts } });
      if (!address) throw new NotFoundError("Rechnungsadresse nicht gefunden.");
    }
    if (input.shippingAddressId) {
      const address = await tx.customerAddress.findFirst({ where: { id: input.shippingAddressId, orgId, customerId: effectiveCustomerIdForContacts } });
      if (!address) throw new NotFoundError("Lieferadresse nicht gefunden.");
    }
    // Phase 18e: wirksame Zahlungsmethode (neu gesetzt, sonst gespeichert) fuer die Kartenfelder.
    let effectiveUntdidCode: string | null = null;
    const effectiveMethodId = input.paymentMethodId !== undefined ? input.paymentMethodId : invoice.paymentMethodId;
    if (input.paymentMethodId) {
      const method = await tx.paymentMethod.findFirst({ where: { id: input.paymentMethodId, orgId }, select: { untdidCode: true } });
      if (!method) throw new NotFoundError("Zahlungsmethode nicht gefunden.");
      effectiveUntdidCode = method.untdidCode;
    } else if (effectiveMethodId) {
      const method = await tx.paymentMethod.findFirst({ where: { id: effectiveMethodId, orgId }, select: { untdidCode: true } });
      effectiveUntdidCode = method?.untdidCode ?? null;
    }

    const changedFields: string[] = [];
    const data: Prisma.InvoiceUncheckedUpdateInput = {};

    if (input.customerId !== undefined) { data.customerId = input.customerId; changedFields.push("customerId"); }
    // Fix-Runde 1: `type` ist bewusst NICHT im Schema (updateInvoiceSchema.omit({type:true}))
    // und wird hier deshalb nie gesetzt — die Rechnungsart aendert sich beim Bearbeiten nicht.
    if (input.taxScheme !== undefined) { data.taxScheme = input.taxScheme; changedFields.push("taxScheme"); }
    if (input.language !== undefined) { data.language = input.language; changedFields.push("language"); }
    if (input.currency !== undefined) { data.currency = input.currency; changedFields.push("currency"); }
    if (input.issueDate !== undefined) { data.issueDate = input.issueDate; changedFields.push("issueDate"); }
    if (input.deliveryDate !== undefined) { data.deliveryDate = input.deliveryDate; changedFields.push("deliveryDate"); }
    if (input.deliveryStart !== undefined) { data.deliveryStart = input.deliveryStart; changedFields.push("deliveryStart"); }
    if (input.deliveryEnd !== undefined) { data.deliveryEnd = input.deliveryEnd; changedFields.push("deliveryEnd"); }
    if (input.dueDate !== undefined) { data.dueDate = input.dueDate; changedFields.push("dueDate"); }
    if (input.buyerReference !== undefined) { data.buyerReference = input.buyerReference; changedFields.push("buyerReference"); }
    if (input.subject !== undefined) { data.subject = input.subject; changedFields.push("subject"); }
    if (input.orderNumber !== undefined) { data.orderNumber = input.orderNumber; changedFields.push("orderNumber"); }
    if (input.internalReference !== undefined) { data.internalReference = input.internalReference; changedFields.push("internalReference"); }
    if (input.costCenterId !== undefined && input.costCenterId !== invoice.costCenterId) {
      if (input.costCenterId !== null) await assertAssignable(tx, orgId, input.costCenterId);
      data.costCenterId = input.costCenterId;
      changedFields.push("costCenterId");
    }
    if (input.projectId !== undefined && input.projectId !== invoice.projectId) {
      if (input.projectId !== null) await assertProjectAssignable(tx, orgId, input.projectId);
      data.projectId = input.projectId;
      changedFields.push("projectId");
    }
    if (input.contactPersonId !== undefined) { data.contactPersonId = input.contactPersonId; changedFields.push("contactPersonId"); }
    if (input.billingAddressId !== undefined) { data.billingAddressId = input.billingAddressId; changedFields.push("billingAddressId"); }
    if (input.shippingAddressId !== undefined) { data.shippingAddressId = input.shippingAddressId; changedFields.push("shippingAddressId"); }

    // Fix-Welle (K2): bei Kundenwechsel duerfen NICHT mitgesendete Referenzen (Ansprechpartner/
    // Rechnungs-/Lieferadresse) nicht unveraendert am neuen Kunden haengen bleiben — sie
    // gehoerten zum ALTEN Kunden. Wurden sie explizit mitgesendet, greift die Pruefung oben
    // (fremde Referenz -> Fehler) bzw. der explizite Wert (auch null) oberhalb.
    const customerChanged = input.customerId !== undefined && input.customerId !== invoice.customerId;
    if (customerChanged) {
      if (input.contactPersonId === undefined && invoice.contactPersonId !== null) {
        data.contactPersonId = null;
        changedFields.push("contactPersonId");
      }
      if (input.billingAddressId === undefined && invoice.billingAddressId !== null) {
        data.billingAddressId = null;
        changedFields.push("billingAddressId");
      }
      if (input.shippingAddressId === undefined && invoice.shippingAddressId !== null) {
        data.shippingAddressId = null;
        changedFields.push("shippingAddressId");
      }
    }
    if (input.notes !== undefined) { data.notes = input.notes; changedFields.push("notes"); }
    if (input.paymentTerms !== undefined) { data.paymentTerms = input.paymentTerms; changedFields.push("paymentTerms"); }
    if (input.headerText !== undefined) { data.headerText = input.headerText; changedFields.push("headerText"); }
    if (input.footerText !== undefined) { data.footerText = input.footerText; changedFields.push("footerText"); }
    if (input.internalNotes !== undefined) { data.internalNotes = input.internalNotes; changedFields.push("internalNotes"); }
    // § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 S. 5 UStG — Aufbewahrungshinweis (Phase 12b, Task 5).
    if (input.consumerRetentionHint !== undefined) { data.consumerRetentionHint = input.consumerRetentionHint; changedFields.push("consumerRetentionHint"); }

    if (input.consumerDefaultNotice !== undefined) { data.consumerDefaultNotice = input.consumerDefaultNotice; changedFields.push("consumerDefaultNotice"); }

    // Phase 16b: manueller Kurs nur im Entwurf (Statuspruefung oben); null loescht den Override.
    // Der Wert steht im UPDATE-Diff der Hash-Kette (Nachvollziehbarkeit der Kursuebersteuerung).
    let fxOverrideChange: { fxOverrideMicrosBefore: number | null; fxOverrideMicros: number | null } | null = null;
    const effectiveCurrency = input.currency ?? invoice.currency;
    assertOverrideAllowed(effectiveCurrency, input.fxOverrideRate);
    if (input.fxOverrideRate !== undefined) {
      data.fxOverrideMicros = input.fxOverrideRate;
      changedFields.push("fxOverrideMicros");
      fxOverrideChange = { fxOverrideMicrosBefore: invoice.fxOverrideMicros, fxOverrideMicros: input.fxOverrideRate };
    } else if (effectiveCurrency === "EUR" && invoice.fxOverrideMicros !== null) {
      // Wechsel auf EUR ohne Kursangabe: ein alter Override wird sinnlos und entfaellt.
      data.fxOverrideMicros = null;
      changedFields.push("fxOverrideMicros");
      fxOverrideChange = { fxOverrideMicrosBefore: invoice.fxOverrideMicros, fxOverrideMicros: null };
    }

    // Ein geleertes Skonto-Ziel gilt immer als Paar (Satz und Tage). Skonto 2 ohne Skonto 1 gibt es nicht.
    if (input.skonto1Permille === null || input.skonto1Days === null) input.skonto1Permille = input.skonto1Days = null;
    if (input.skonto2Permille === null || input.skonto2Days === null) input.skonto2Permille = input.skonto2Days = null;
    if (input.skonto1Days === null && (input.skonto2Days !== undefined ? input.skonto2Days : invoice.skonto2Days) !== null) {
      throw new InvoiceUpdateError("Skonto 2 ist nur zusammen mit Skonto 1 zulässig; bitte auch Skonto 2 leeren.");
    }
    if (input.skonto1Permille !== undefined) { data.skonto1Permille = input.skonto1Permille; changedFields.push("skonto1Permille"); }
    if (input.skonto1Days !== undefined) { data.skonto1Days = input.skonto1Days; changedFields.push("skonto1Days"); }
    if (input.skonto2Permille !== undefined) { data.skonto2Permille = input.skonto2Permille; changedFields.push("skonto2Permille"); }
    if (input.skonto2Days !== undefined) { data.skonto2Days = input.skonto2Days; changedFields.push("skonto2Days"); }
    if (input.paymentMethodId !== undefined) { data.paymentMethodId = input.paymentMethodId; changedFields.push("paymentMethodId"); }

    // Phase 18e: Kartenfelder (BG-18) nur bei Kartenmethode; Methodenwechsel auf Nicht-Karte
    // leert sie. Nur im Entwurf schreibbar (Statuspruefung oben, Guard in src/lib/db.ts).
    const cardInputGiven = input.cardPanTruncated !== undefined || input.cardNetwork !== undefined || input.cardHolderName !== undefined;
    if (cardInputGiven || input.paymentMethodId !== undefined) {
      const merged = normalizeCardFields(effectiveUntdidCode, {
        cardPanTruncated: input.cardPanTruncated !== undefined ? input.cardPanTruncated : invoice.cardPanTruncated,
        cardNetwork: input.cardNetwork !== undefined ? input.cardNetwork : invoice.cardNetwork,
        cardHolderName: input.cardHolderName !== undefined ? input.cardHolderName : invoice.cardHolderName,
      });
      for (const key of ["cardPanTruncated", "cardNetwork", "cardHolderName"] as const) {
        if (merged[key] !== invoice[key]) { data[key] = merged[key]; changedFields.push(key); }
      }
    }

    const adjustmentFieldChanged =
      input.documentDiscountPermille !== undefined ||
      input.documentDiscountCents !== undefined ||
      input.documentChargePermille !== undefined ||
      input.documentChargeCents !== undefined;
    if (input.documentDiscountPermille !== undefined) { data.documentDiscountPermille = input.documentDiscountPermille; changedFields.push("documentDiscountPermille"); }
    if (input.documentDiscountCents !== undefined) { data.documentDiscountCents = input.documentDiscountCents; changedFields.push("documentDiscountCents"); }
    if (input.documentChargePermille !== undefined) { data.documentChargePermille = input.documentChargePermille; changedFields.push("documentChargePermille"); }
    if (input.documentChargeCents !== undefined) { data.documentChargeCents = input.documentChargeCents; changedFields.push("documentChargeCents"); }
    if (input.documentChargeReason !== undefined) { data.documentChargeReason = input.documentChargeReason; changedFields.push("documentChargeReason"); }

    // Rabatt/Aufschlag wirken auf ALLE Positionen — Summen auch neu berechnen, wenn NUR
    // die Beleg-Anpassung geaendert wurde (ohne neue Positionen), analog updateDraftDocument.
    if (input.lines || adjustmentFieldChanged) {
      const normalizedInput = input.lines
        ? normalizeLines(resolveLineCategories(input.lines, input.taxScheme ?? invoice.taxScheme as TaxSchemeValue))
        : null;
      // Herkunft aus einem Abo (Sammelrechnung): nur unveraendert uebernehmen, nie neu setzen.
      const knownOrigins = new Set(invoice.lines.map((l) => l.recurringInvoiceId));
      const origins = (input.lines ?? []).map((l) => l.recurringInvoiceId ?? null);
      if (origins.some((o) => o !== null && !knownOrigins.has(o))) {
        throw new InvoiceUpdateError("recurringInvoiceId einer Position muss zu einer Position dieses Entwurfs gehören.");
      }
      // Phase 16e: OSS-Kategorie-Snapshot neu aufloesen (explizit > Produkt der Org > null).
      const ossCategories = normalizedInput ? await resolveLineOssCategories(tx, orgId, normalizedInput) : [];
      // Teilrechnung: der Bezug zur Quellposition ueberlebt das Speichern, sonst zaehlt die Menge nicht mehr als berechnet.
      // Eine umbenannte Anteilsposition ("Teilleistung 30 % zu ...") verweist auf den ganzen Beleg, sonst gaelte sie als freie Zusatzposition.
      const isShare = (l: { description: string; sourceLineId?: string | null }): boolean => invoice.type === "PARTIAL" && !l.sourceLineId && isShareLine(l.description);
      const sourceLineIds = normalizedInput
        ? matchLines(invoice.lines, normalizedInput, (l) => l.sourceLineId !== null || isShare(l)).map((l, i) => l && (l.sourceLineId ?? (isShare(normalizedInput[i]) ? null : invoice.sourceId)))
        : [];
      // Gelieferte Positionen behalten ihre Id, sonst liessen sie sich ein zweites Mal liefern und berechnen.
      const noteLines = normalizedInput ? await noteLinesOfSource(tx, orgId, "INVOICE", invoice.lines.map((l) => ({ ...l, docId: id }))) : [];
      const delivered = new Set(noteLines.map((l) => l.sourceLineId));
      const keptIds = normalizedInput ? matchLines(invoice.lines, normalizedInput, (l) => delivered.has(l.id), { loose: true }).map((l) => l?.id) : [];
      await reattachNoteLines(tx, noteLines, new Set(keptIds.flatMap((k) => k ?? [])));
      const lines = normalizedInput
        ? normalizedInput.map((l, i) => ({
            id: keptIds[i],
            position: l.position,
            lineType: l.lineType,
            productId: l.productId,
            description: l.description,
            descriptionLong: l.descriptionLong,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            unitNetPriceMilliCents: l.unitNetPriceMilliCents ?? null,
            servicePeriodStart: l.servicePeriodStart ?? null,
            servicePeriodEnd: l.servicePeriodEnd ?? null,
            taxRate: l.taxRate,
            taxCategory: l.taxCategory,
            discountPermille: l.discountPermille,
            discountCents: l.discountCents,
            ossCategory: l.lineType === "ITEM" ? ossCategories[i] : null,
            recurringInvoiceId: origins[i],
            sourceLineId: sourceLineIds[i] ?? null,
            lineNetCents: l.lineType === "ITEM" ? computeLineNet(l).lineNetCents : 0,
          }))
        : invoice.lines.map((l) => ({
            position: l.position,
            lineType: l.lineType as "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL",
            productId: l.productId,
            description: l.description,
            descriptionLong: l.descriptionLong,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            unitNetPriceMilliCents: l.unitNetPriceMilliCents,
            servicePeriodStart: l.servicePeriodStart,
            servicePeriodEnd: l.servicePeriodEnd,
            taxRate: l.taxRate,
            taxCategory: l.taxCategory,
            discountPermille: l.discountPermille,
            discountCents: l.discountCents,
            ossCategory: l.ossCategory,
            recurringInvoiceId: l.recurringInvoiceId,
            sourceLineId: l.sourceLineId,
            lineNetCents: l.lineNetCents,
          }));
      // Nicht-ITEM-Zeilen gehen nie in Summen/Steuerberechnung ein (§8).
      const itemLines = lines.filter((l) => l.lineType === "ITEM");
      const totals = computeTaxBreakdown(
        itemLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
        {
          discountPermille: input.documentDiscountPermille ?? invoice.documentDiscountPermille,
          discountCents: input.documentDiscountCents ?? invoice.documentDiscountCents,
          chargePermille: input.documentChargePermille ?? invoice.documentChargePermille,
          chargeCents: input.documentChargeCents ?? invoice.documentChargeCents,
        },
      );

      if (input.lines) {
        await assertAllowedTaxRates(tx, orgId, ratesOfLines(input.lines), { existing: ratesOfLines(invoice.lines) });
        await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
        data.lines = { create: lines };
        changedFields.push("lines");
      }
      data.netTotalCents = totals.netTotalCents;
      data.taxTotalCents = totals.taxTotalCents;
      data.grossTotalCents = totals.grossTotalCents;
      data.taxBreakdownJson = JSON.stringify(totals.breakdown);
      // Rundungsbetrag BT-114: aus der Brutto-Eingabe neu berechnet. Ohne Brutto-Eingabe bleibt er stehen,
      // solange Preise/Mengen/Steuer der Positionen und der Gesamtbetrag gleich bleiben (z. B. die Oberflaeche
      // speichert nur Texte); geaenderte Positionen, Rabatt/Aufschlag oder ein anderer Belegtyp heben ihn auf.
      const effectiveType = invoice.type;
      const roundingCents = !roundingAllowedFor(effectiveType)
        ? 0
        : opts.grossTargetCents !== undefined
          ? grossRoundingCents(opts.grossTargetCents, totals)
          : totals.grossTotalCents === invoice.grossTotalCents && (!input.lines || samePricedLines(lines, invoice.lines))
            ? invoice.roundingCents
            : 0;
      if (roundingCents !== invoice.roundingCents) changedFields.push("roundingCents");
      data.roundingCents = roundingCents;
      data.payableCents = draftPayableCents(effectiveType, totals.grossTotalCents, roundingCents);
    }

    // Snapshot-Regel wie updateDraftDocument: Rechnungen bekommen ihren Kaeufer-/
    // Verkaeufer-Snapshot regulaer erst bei FINALIZE (snapshotSource "FINALIZE"/
    // "INHERITED"), waehrend DRAFT bleibt er NULL — ausser bei einem per Phase-0-Backfill
    // migrierten Altbeleg (snapshotSource "MIGRATION", Betreiberentscheidung). Aendert sich
    // Kunde/Ansprechpartner/Rechnungsadresse eines solchen Entwurfs, muss auch dessen
    // Snapshot mit den NEUEN Daten aktualisiert werden — sonst zeigt finalize spaeter auf
    // veraltete Migrationsdaten statt die zwischenzeitliche Bearbeitung zu uebernehmen.
    // FINALIZE/SENT/INHERITED-Snapshots werden von updateDraftInvoice nie erreicht (nur
    // DRAFT editierbar), sind hier also nicht relevant.
    const buyerRelevantChanged =
      (input.customerId !== undefined && input.customerId !== invoice.customerId) ||
      (input.contactPersonId !== undefined && input.contactPersonId !== invoice.contactPersonId) ||
      (input.billingAddressId !== undefined && input.billingAddressId !== invoice.billingAddressId);

    if (buyerRelevantChanged && invoice.snapshotSource === "MIGRATION" && invoice.buyerSnapshotJson) {
      const effectiveCustomerId = input.customerId ?? invoice.customerId;
      const effectiveContactPersonId = input.contactPersonId !== undefined ? input.contactPersonId : invoice.contactPersonId;
      const effectiveBillingAddressId = input.billingAddressId !== undefined ? input.billingAddressId : invoice.billingAddressId;

      const customer = await tx.customer.findFirstOrThrow({ where: { id: effectiveCustomerId, orgId } });
      const buyer = await resolveBuyerSnapshot(tx, orgId, customer, effectiveContactPersonId, effectiveBillingAddressId);

      data.buyerSnapshotJson = JSON.stringify(buyer);
      changedFields.push("buyerSnapshotJson");
    }

    const updated = await tx.invoice.update({ where: { id }, data, include: { lines: { orderBy: { position: "asc" } } } });

    await appendChangeLog(tx, {
      orgId,
      entity: "INVOICE",
      entityId: id,
      action: "UPDATE",
      actor,
      at: now,
      diff: { changedFields, lineCount: input.lines?.length ?? null, ...(fxOverrideChange ?? {}) },
    });
    await logActivity(tx, { orgId, entityType: "INVOICE", entityId: id, type: "UPDATED", actor, at: now, data: { changedFields } });

    return updated;
  }));
}

/** Gleiche Positionen im Sinne der Summen: Typ, Menge, Preis, Rabatt, Steuer und Zeilennetto je Position. */
export function samePricedLines(
  next: ReadonlyArray<PricedLine>,
  prev: ReadonlyArray<PricedLine>,
): boolean {
  if (next.length !== prev.length) return false;
  return next.every((n, i) => {
    const p = prev[i]!;
    return (
      n.lineType === p.lineType &&
      n.quantityMilli === p.quantityMilli &&
      n.unitNetPriceCents === p.unitNetPriceCents &&
      (n.unitNetPriceMilliCents ?? null) === (p.unitNetPriceMilliCents ?? null) &&
      n.taxRate === p.taxRate &&
      n.taxCategory === p.taxCategory &&
      n.discountPermille === p.discountPermille &&
      n.discountCents === p.discountCents &&
      n.lineNetCents === p.lineNetCents
    );
  });
}

interface PricedLine {
  lineType: string;
  quantityMilli: number;
  unitNetPriceCents: number;
  unitNetPriceMilliCents?: number | null;
  taxRate: number;
  taxCategory: string;
  discountPermille: number;
  discountCents: number;
  lineNetCents: number;
}
