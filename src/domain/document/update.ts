/**
 * Bearbeitet einen Angebots-/AB-/Proforma-Entwurf (DRAFT): Kopfdaten und Positionen
 * werden vollstaendig ersetzt, Summen neu berechnet. Nur Entwuerfe sind editierbar —
 * versendete/entschiedene Dokumente aendern sich nur ueber Status-Uebergaenge
 * (src/domain/document/status.ts) oder eine neue Version (Duplizieren).
 */
import { dbInternal } from "@/lib/db";
import { computeLineNet } from "@/lib/pricing/line";
import { computeTaxBreakdown } from "@/lib/tax";
import { appendChangeLog } from "@/domain/audit";
import { StatusTransitionError } from "@/domain/document/status";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { matchLines, normalizeLines } from "@/domain/document/lines";
import { noteLinesOfSource, reattachNoteLines } from "@/domain/delivery-note/source-lines";
import { resolveLineOssCategories } from "@/domain/product/oss-snapshot";
import { NotFoundError } from "@/domain/errors";
import { assertProjectAssignable } from "@/domain/project/manage";
import { lockRow } from "@/lib/db-lock";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { updateDocumentSchema, resolveLineCategories, type TaxScheme as TaxSchemeValue } from "@/schemas";
import type { Prisma } from "@/generated/prisma/client";

type QuoteWithLines = Prisma.QuoteGetPayload<{ include: { lines: true } }>;

export async function updateDraftDocument(orgId: string, id: string, rawInput: unknown, actor: string): Promise<QuoteWithLines> {
  const input = updateDocumentSchema.parse(rawInput);
  const now = new Date();

  return dbInternal.$transaction(async (tx) => {
    // Zeilensperre als erste Anweisung: Statuspruefung erst danach, sonst Race gegen DRAFT -> SENT.
    await lockRow(tx, "Quote", id, orgId);
    const quote = await tx.quote.findFirst({ where: { id, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!quote) throw new NotFoundError(`Dokument ${id} nicht gefunden.`);
    if (quote.status !== "DRAFT") {
      throw new StatusTransitionError(`Nur Entwürfe (DRAFT) können bearbeitet werden (aktueller Status "${quote.status}").`);
    }

    if (input.customerId && input.customerId !== quote.customerId) {
      const customer = await tx.customer.findFirst({ where: { id: input.customerId, orgId } });
      if (!customer) throw new NotFoundError("Kunde nicht gefunden.");
    }
    // Fix-Runde 1: Ansprechpartner/Adressen gegen den EFFEKTIVEN Kunden pruefen (den neu
    // gesetzten, sonst den bestehenden) UND die Organisation.
    const effectiveCustomerIdForContacts = input.customerId ?? quote.customerId;
    if (input.contactPersonId) {
      const contact = await tx.contactPerson.findFirst({ where: { id: input.contactPersonId, orgId, customerId: effectiveCustomerIdForContacts } });
      if (!contact) throw new NotFoundError("Ansprechpartner nicht gefunden.");
    }
    if (input.billingAddressId) {
      const address = await tx.customerAddress.findFirst({ where: { id: input.billingAddressId, orgId, customerId: effectiveCustomerIdForContacts } });
      if (!address) throw new NotFoundError("Rechnungsadresse nicht gefunden.");
    }

    const changedFields: string[] = [];
    const data: Prisma.QuoteUncheckedUpdateInput = {};

    if (input.customerId !== undefined) { data.customerId = input.customerId; changedFields.push("customerId"); }
    if (input.subject !== undefined) { data.subject = input.subject; changedFields.push("subject"); }
    if (input.headerText !== undefined) { data.headerText = input.headerText; changedFields.push("headerText"); }
    if (input.footerText !== undefined) { data.footerText = input.footerText; changedFields.push("footerText"); }
    if (input.deliveryTerms !== undefined) { data.deliveryTerms = input.deliveryTerms; changedFields.push("deliveryTerms"); }
    if (input.paymentTerms !== undefined) { data.paymentTerms = input.paymentTerms; changedFields.push("paymentTerms"); }
    if (input.customerReference !== undefined) { data.customerReference = input.customerReference; changedFields.push("customerReference"); }
    if (input.contactPersonId !== undefined) { data.contactPersonId = input.contactPersonId; changedFields.push("contactPersonId"); }
    if (input.billingAddressId !== undefined) { data.billingAddressId = input.billingAddressId; changedFields.push("billingAddressId"); }
    if (input.projectId !== undefined && input.projectId !== quote.projectId) {
      if (input.projectId !== null) await assertProjectAssignable(tx, orgId, input.projectId);
      data.projectId = input.projectId;
      changedFields.push("projectId");
    }

    // Fix-Welle (K2): bei Kundenwechsel duerfen NICHT mitgesendete Referenzen (Ansprechpartner/
    // Rechnungsadresse) nicht unveraendert am neuen Kunden haengen bleiben — sie gehoerten
    // zum ALTEN Kunden. Explizit mitgesendete Werte (auch null) greifen ueber die Zeilen oben.
    const customerChanged = input.customerId !== undefined && input.customerId !== quote.customerId;
    if (customerChanged) {
      if (input.contactPersonId === undefined && quote.contactPersonId !== null) {
        data.contactPersonId = null;
        changedFields.push("contactPersonId");
      }
      if (input.billingAddressId === undefined && quote.billingAddressId !== null) {
        data.billingAddressId = null;
        changedFields.push("billingAddressId");
      }
    }

    if (input.notes !== undefined) { data.notes = input.notes; changedFields.push("notes"); }
    if (input.internalNotes !== undefined) { data.internalNotes = input.internalNotes; changedFields.push("internalNotes"); }
    if (input.validUntil !== undefined) { data.validUntil = input.validUntil; changedFields.push("validUntil"); }
    if (input.taxScheme !== undefined) { data.taxScheme = input.taxScheme; changedFields.push("taxScheme"); }
    if (input.language !== undefined) { data.language = input.language; changedFields.push("language"); }
    if (input.currency !== undefined) { data.currency = input.currency; changedFields.push("currency"); }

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

    // Rabatt/Aufschlag wirken auf ALLE Positionen — deshalb Summen auch neu berechnen,
    // wenn NUR die Beleg-Anpassung geaendert wurde (ohne neue Positionen).
    if (input.lines || adjustmentFieldChanged) {
      // normalizeLines (§8, zweite Verteidigungslinie neben Zod) fuer neue Positionen;
      // bleiben die Positionen unveraendert (nur Beleg-Anpassung geaendert), werden die
      // bereits gespeicherten Zeilen samt lineType uebernommen.
      const normalizedInput = input.lines
        ? normalizeLines(resolveLineCategories(input.lines, input.taxScheme ?? quote.taxScheme as TaxSchemeValue))
        : null;
      const ossCategories = normalizedInput ? await resolveLineOssCategories(tx, orgId, normalizedInput) : [];
      // Gelieferte Positionen behalten ihre Id, sonst liessen sie sich ein zweites Mal liefern und berechnen.
      const noteLines = normalizedInput ? await noteLinesOfSource(tx, orgId, "QUOTE", quote.lines.map((l) => ({ ...l, docId: id }))) : [];
      const delivered = new Set(noteLines.map((l) => l.sourceLineId));
      const keptIds = normalizedInput ? matchLines(quote.lines, normalizedInput, (l) => delivered.has(l.id), { loose: true }).map((l) => l?.id) : [];
      await reattachNoteLines(tx, noteLines, new Set(keptIds.flatMap((k) => k ?? [])));
      const lines = normalizedInput
        ? normalizedInput.map((l, i) => ({
            id: keptIds[i],
            position: l.position,
            lineType: l.lineType,
            description: l.description,
            descriptionLong: l.descriptionLong,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            unitNetPriceMilliCents: l.unitNetPriceMilliCents ?? null,
            taxRate: l.taxRate,
            taxCategory: l.taxCategory,
            discountPermille: l.discountPermille,
            discountCents: l.discountCents,
            ossCategory: l.lineType === "ITEM" ? ossCategories[i] : null,
            productId: l.lineType === "ITEM" ? (l.productId ?? null) : null,
            lineNetCents: l.lineType === "ITEM" ? computeLineNet(l).lineNetCents : 0,
          }))
        : quote.lines.map((l) => ({
            position: l.position,
            lineType: l.lineType as "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL",
            description: l.description,
            descriptionLong: l.descriptionLong,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            unitNetPriceMilliCents: l.unitNetPriceMilliCents,
            taxRate: l.taxRate,
            taxCategory: l.taxCategory,
            discountPermille: l.discountPermille,
            discountCents: l.discountCents,
            ossCategory: l.ossCategory,
            productId: l.productId,
            lineNetCents: l.lineNetCents,
          }));
      // Nicht-ITEM-Zeilen gehen nie in Summen/Steuerberechnung ein (§8).
      const itemLines = lines.filter((l) => l.lineType === "ITEM");
      const totals = computeTaxBreakdown(
        itemLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
        {
          discountPermille: input.documentDiscountPermille ?? quote.documentDiscountPermille,
          discountCents: input.documentDiscountCents ?? quote.documentDiscountCents,
          chargePermille: input.documentChargePermille ?? quote.documentChargePermille,
          chargeCents: input.documentChargeCents ?? quote.documentChargeCents,
        },
      );

      if (input.lines) {
        await assertAllowedTaxRates(tx, orgId, ratesOfLines(input.lines), { existing: ratesOfLines(quote.lines) });
        await tx.quoteLine.deleteMany({ where: { quoteId: id } });
        data.lines = { create: lines };
        changedFields.push("lines");
      }
      data.netTotalCents = totals.netTotalCents;
      data.taxTotalCents = totals.taxTotalCents;
      data.grossTotalCents = totals.grossTotalCents;
    }

    // W3 (Fix-Runde 2): aendert sich Kunde/Ansprechpartner/Rechnungsadresse eines Entwurfs,
    // dessen Kaeufer-Snapshot noch aus CREATE stammt (oder — Altfall — gar nicht gesetzt
    // ist), wird der Snapshot mit den NEUEN Daten neu gebaut. FINALIZE/SENT/MIGRATION/
    // INHERITED-Snapshots werden von updateDraftDocument nie erreicht (nur DRAFT editierbar),
    // sind hier also nicht relevant. Der Seller-Snapshot bleibt unveraendert.
    const buyerRelevantChanged =
      (input.customerId !== undefined && input.customerId !== quote.customerId) ||
      (input.contactPersonId !== undefined && input.contactPersonId !== quote.contactPersonId) ||
      (input.billingAddressId !== undefined && input.billingAddressId !== quote.billingAddressId);

    if (buyerRelevantChanged && (quote.snapshotSource === "CREATE" || quote.snapshotSource === null)) {
      const effectiveCustomerId = input.customerId ?? quote.customerId;
      const effectiveContactPersonId = input.contactPersonId !== undefined ? input.contactPersonId : quote.contactPersonId;
      const effectiveBillingAddressId = input.billingAddressId !== undefined ? input.billingAddressId : quote.billingAddressId;

      const customer = await tx.customer.findFirstOrThrow({ where: { id: effectiveCustomerId, orgId } });
      const buyer = await resolveBuyerSnapshot(tx, orgId, customer, effectiveContactPersonId, effectiveBillingAddressId);

      data.buyerSnapshotJson = JSON.stringify(buyer);
      data.snapshotSource = "CREATE";
      data.snapshotAt = now;
      changedFields.push("buyerSnapshotJson");
    }

    const updated = await tx.quote.update({ where: { id }, data, include: { lines: { orderBy: { position: "asc" } } } });

    await appendChangeLog(tx, {
      orgId,
      entity: "QUOTE",
      entityId: id,
      action: "UPDATE",
      actor,
      at: now,
      diff: { changedFields, lineCount: input.lines?.length ?? null },
    });

    return updated;
  });
}
