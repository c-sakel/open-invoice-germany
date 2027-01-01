/**
 * Schlussrechnung (§ 14 Abs. 5 UStG): Rechnung ueber die GESAMTE Leistung eines
 * Angebots/einer Auftragsbestaetigung, gegen die anschliessend beim Festschreiben die
 * bereits vereinnahmten Abschlaege als `FinalInvoiceDeduction`-Snapshot abgesetzt werden
 * (siehe `finalizeWithinTx`, src/domain/invoice/finalize.ts). Voraussetzung fuer die
 * ANLAGE: mindestens eine festgeschriebene, nicht stornierte Abschlagsrechnung UND keine
 * bereits bestehende, nicht stornierte Schlussrechnung auf derselben Quelle.
 */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { appendChangeLog } from "@/domain/audit";
import { linkDocuments } from "@/domain/relations";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { assertChainNotOverbilled, lockQuoteChains } from "@/domain/invoice/chain-billing";
import { activeQuoteInvoices, FINALIZED_INVOICE_STATUSES, invoiceLabel } from "@/domain/invoice/quote-billing";
import { NotFoundError } from "@/domain/errors";
import { ratesOfLines } from "@/domain/settings/tax-rates";
import { parseOss } from "@/domain/product/oss-snapshot";
import { createFinalInvoiceSchema, type CreateFinalInvoiceInput, type CreateInvoiceInput } from "@/schemas";
import { linePriceFields } from "@/domain/document/lines";

export class FinalInvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FinalInvoiceError";
  }
}

const QUOTE_KINDS_ALLOWED = new Set(["ANGEBOT", "AUFTRAGSBESTAETIGUNG"]);

export interface CreateFinalInvoiceOptions {
  actor?: string;
  now?: Date;
}

export async function createFinalInvoice(orgId: string, rawInput: unknown, opts: CreateFinalInvoiceOptions = {}) {
  const input: CreateFinalInvoiceInput = createFinalInvoiceSchema.parse(rawInput);
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b) schliesst das Fenster unter Postgres (SQLite: No-op).
    await lockQuoteChains(tx, orgId, [input.sourceId]);
    const quote = await tx.quote.findFirst({ where: { id: input.sourceId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!quote) throw new NotFoundError(`Angebot/Auftragsbestaetigung ${input.sourceId} nicht gefunden.`);
    if (!QUOTE_KINDS_ALLOWED.has(quote.kind)) {
      throw new FinalInvoiceError(`Nur ein Angebot/eine Auftragsbestätigung kann Quelle einer Schlussrechnung sein (kind: ${quote.kind}).`);
    }

    // Gelesen wird ueber tx, also auf dem Stand, auf dem auch geschrieben wird.
    const linked = await activeQuoteInvoices(tx, orgId, input.sourceId);
    if (linked.converted.length > 0) {
      throw new FinalInvoiceError(`${quote.number} ist bereits mit der Rechnung ${invoiceLabel(linked.converted[0])} voll berechnet — keine Schlussrechnung möglich.`);
    }
    if (!linked.downpayments.some((d) => FINALIZED_INVOICE_STATUSES.includes(d.status))) {
      throw new FinalInvoiceError("Es liegt keine festgeschriebene, nicht stornierte Abschlagsrechnung für diese Quelle vor.");
    }
    if (linked.finals.length > 0) {
      throw new FinalInvoiceError("Für diese Quelle besteht bereits eine nicht stornierte Schlussrechnung.");
    }

    // Positionen = Gesamtleistung: ALLE Zeilen (auch HEADING/TEXT/SUBTOTAL) 1:1 kopiert,
    // damit die Gliederung des Angebots erhalten bleibt (analog cancelInvoice-Spiegelung).
    // Beleg-Rabatt/-Aufschlag der Quelle werden mituebernommen, damit die Gesamtleistung
    // exakt dem Angebotsbetrag entspricht (Summen berechnet createDraftInvoiceWithinTx).
    const createInput: CreateInvoiceInput = {
      customerId: quote.customerId,
      type: "FINAL",
      taxScheme: quote.taxScheme as CreateInvoiceInput["taxScheme"],
      currency: quote.currency,
      language: resolveDocLanguage(quote.language),
      subject: quote.subject ?? undefined,
      orderNumber: quote.customerReference ?? undefined,
      projectId: quote.projectId,
      // Leistungszeitpunkt (§14 Abs.4 Nr.6): Quote fuehrt kein eigenes Lieferdatum —
      // Ersatzweise das Anlagedatum (analog createPartialInvoice/createDownpaymentInvoice).
      deliveryDate: now,
      // headerText/footerText bewusst nicht uebernommen -> Rechnungs-Textvorlage greift.
      paymentTerms: quote.paymentTerms ?? undefined,
      // Fix-Runde 1 (Koordinator): Ansprechpartner/Rechnungsadresse der Quelle
      // uebernehmen statt der Kunden-Defaults — Snapshot-Konsistenz Angebot -> Schluss.
      // Direkte Uebernahme (kein `?? undefined`) — siehe partial.ts.
      contactPersonId: quote.contactPersonId,
      billingAddressId: quote.billingAddressId,
      documentDiscountPermille: quote.documentDiscountPermille,
      documentDiscountCents: quote.documentDiscountCents,
      documentChargePermille: quote.documentChargePermille,
      documentChargeCents: quote.documentChargeCents,
      documentChargeReason: quote.documentChargeReason ?? undefined,
      lines: quote.lines.map((l) => ({
        lineType: l.lineType as CreateInvoiceInput["lines"][number]["lineType"],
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

    const invoice = await createDraftInvoiceWithinTx(tx, orgId, createInput, { actor, now, inheritedProjectId: quote.projectId, inheritedTaxRates: ratesOfLines(quote.lines) });

    // Fix-Runde 1 (Koordinator): Seller-/Buyer-/Kontakt-Snapshot der Quelle uebernehmen —
    // Snapshot-Konsistenz Angebot -> Schluss (siehe downpayment.ts).
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        sourceType: "QUOTE",
        sourceId: input.sourceId,
        sellerSnapshotJson: quote.sellerSnapshotJson,
        buyerSnapshotJson: quote.buyerSnapshotJson,
        contactSnapshotJson: quote.contactSnapshotJson,
        snapshotSource: "INHERITED",
        snapshotAt: now,
      },
    });

    await linkDocuments(tx, { orgId, fromType: "INVOICE", fromId: invoice.id, toType: "QUOTE", toId: input.sourceId, relationType: "FINAL_FOR" });
    await assertChainNotOverbilled(tx, orgId, [input.sourceId], invoice.id, (m) => new FinalInvoiceError(m));

    await appendChangeLog(tx, {
      orgId,
      entity: "INVOICE",
      entityId: invoice.id,
      action: "FINAL_INVOICE_CREATE",
      actor,
      at: now,
      diff: { sourceId: input.sourceId },
    });

    return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: { orderBy: { position: "asc" } } } });
  }));
}
