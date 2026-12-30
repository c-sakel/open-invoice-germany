// ── Rechnungen (Entwurf, Festschreiben, Storno, Teil-/Abschlags-/Schlussrechnung,
//    Gutschrift, Export, Liste) ────────────────────────────────────────────────
// Task 1 (Phase 9): reiner Move aus server.ts — Verhalten unveraendert.
import { mkdirSync, writeFileSync } from "node:fs";
import { MCP_ACTOR } from "../actor";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { PROJECT_ROOT } from "../bootstrap";
import { dbInternal } from "@/lib/db";
import type { Invoice } from "@/generated/prisma/client";
import { effectiveTaxScheme } from "@/lib/small-business";
import { categoryForRate } from "@/domain/product/save";
import { formatTaxRate } from "@/lib/tax-rate";
import { formatCents } from "@/lib/money";
import { serializeDirectDebit } from "@/api/serializers/invoice";
import { defaultCategoryForScheme } from "@/lib/tax";
import { swapSchemeNotice, withSchemeNotice } from "@/domain/invoice/mandatory";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { createDraftInvoice } from "@/domain/invoice/create";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { PaymentError } from "@/domain/invoice/payment";
import {
  beginIdempotency,
  canonicalJson,
  completeIdempotencyWithinTx,
  abandonIdempotency,
  requireIdempotencyKey,
  IdempotencyConflictError,
  IdempotencyInProgressError,
} from "@/api/idempotency";
import { finalizeInvoice, FinalizeError } from "@/domain/invoice/finalize";
import { collectFinalizeWarnings } from "@/domain/invoice/finalize-warnings";
import { cancelInvoice, CancelError } from "@/domain/invoice/cancel";
import { cancelInvoicesBulk } from "@/domain/invoice/bulk-cancel";
import { rateLimit, RateLimitError } from "@/lib/rate-limit";
import { createPartialCreditNote, CreditError } from "@/domain/invoice/credit";
import { TaxRateNotAllowedError } from "@/domain/settings/tax-rates";
import { createPartialInvoice, PartialInvoiceError } from "@/domain/invoice/partial";
import { createDownpaymentInvoice, DownpaymentInvoiceError } from "@/domain/invoice/downpayment";
import { createFinalInvoice, FinalInvoiceError } from "@/domain/invoice/final";
import { billingStateFor } from "@/domain/document/billing-state";
import { PricingError } from "@/lib/pricing/errors";
import { listInvoices } from "@/domain/invoice/list";
import { updateDraftInvoice, InvoiceUpdateError } from "@/domain/invoice/update";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { getArchivedInvoiceFile, getInvoiceArchiveInfo } from "@/domain/invoice/archive-read";
import { renderInvoiceDocumentPdf } from "@/lib/einvoice/zugferd";
import { validateXRechnung } from "@/lib/einvoice/en16931-core";
import { loadPdfTheme } from "@/domain/settings/theme";
import { invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { onEInvoiceInvalid } from "@/domain/notifications/hooks";
import { NotFoundError } from "@/domain/errors";
import { AutoSendRetryError } from "@/domain/recurring/auto-send";
import { autoSendLabel, loadAutoSendView, publicAutoSend, retryAutoSendInputSchema, retryInvoiceAutoSend } from "@/domain/recurring/auto-send-view";
import {
  TaxScheme,
  TaxRate,
  TaxCategory,
  createInvoiceSchema,
  createPartialInvoiceSchema,
  createDownpaymentInvoiceSchema,
  createFinalInvoiceSchema,
  invoiceListFilterSchema,
  currencyCodeSchema,
  cancelInvoiceSchema,
  bulkCancelSchema,
  partialCreditSchema,
  DocLanguageSchema,
  invoiceCardFields,
  atomicPaymentSchema,
  PaymentMethod,
} from "@/schemas";
import { OssCategorySchema } from "@/schemas/oss";
import { payableBaseCents } from "@/domain/invoice/amounts";
import { dateText, fieldsFromProduct, docLineSchema, documentDiscountFields, editorLineOf, invoiceDraftLineSchema, ToolError, linePriceFields, describePriceInput, PRICE_NET_DESCRIPTION, PRICE_GROSS_DESCRIPTION, type McpToolsContext, type Result } from "./context";
import { GrossDeviationError, assertGrossPatchDiscount, assertGrossPayment, grossTargetOf, resolvePriceInput } from "@/domain/document/price-input";

/** Kartenfelder (BG-18) — dieselben Zod-Objekte wie REST/Editor; nie mehr als die letzten 4 Ziffern. */
const cardFieldShape = {
  cardPanTruncated: invoiceCardFields.cardPanTruncated.describe("Kartenzahlung: nur letzte 4 Ziffern, nie die volle Kartennummer"),
  cardNetwork: invoiceCardFields.cardNetwork.describe("Kartenzahlung: Kartennetz, z. B. VISA oder MASTERCARD"),
  cardHolderName: invoiceCardFields.cardHolderName.describe("Kartenzahlung: Karteninhaber (BT-88)"),
};

/** Antworttext: Rundungsbetrag BT-114 und Zahlbetrag, nur wenn ein Rundungsbetrag gesetzt ist. */
function roundingText(inv: { grossTotalCents: number; roundingCents: number }): string {
  return inv.roundingCents !== 0 ? ` · Rundungsbetrag ${formatCents(inv.roundingCents)} · Zahlbetrag ${formatCents(inv.grossTotalCents + inv.roundingCents)}` : "";
}

/**
 * Steuersatz und Kategorie einer Gutschriftposition aus dem Original. Ohne Angabe nur, wenn das Original genau eine
 * Kombination kennt; nie ein angenommener Regelsatz (eine 7-%-Rechnung darf nicht mit 19 % gutgeschrieben werden).
 */
async function creditTaxResolver(inv: Invoice) {
  const pairs = await dbInternal.invoiceLine.findMany({
    where: { invoiceId: inv.id, lineType: "ITEM" },
    distinct: ["taxRate", "taxCategory"],
    select: { taxRate: true, taxCategory: true },
  });
  const listed = pairs.map((p) => `${formatTaxRate(p.taxRate)} (${p.taxCategory})`).join(", ");
  return (l: { taxRatePercent?: number; taxCategory?: string }, idx: number): { taxRate: number; taxCategory: string } => {
    const { taxRatePercent: rate, taxCategory: category } = l;
    const matches = pairs.filter((p) => (rate === undefined || p.taxRate === rate) && (category === undefined || p.taxCategory === category));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new ToolError(`Position ${idx + 1}: Die Rechnung hat mehrere Steuersätze oder Kategorien (${listed}). Bitte taxRatePercent${rate === undefined ? "" : " und taxCategory"} angeben.`);
    }
    // Abweichender Satz: die Freigabe prueft die Domain (TaxRateNotAllowedError).
    if (rate !== undefined && inv.taxScheme === "REGULAR") return { taxRate: rate, taxCategory: category ?? categoryForRate(rate) };
    throw new ToolError(`Position ${idx + 1}: Steuersatz oder Kategorie kommt auf der Rechnung nicht vor (${listed}).`);
  };
}

/** Kopffelder eines Entwurfs in der Eingabeform von update_invoice_draft: unveraendert zurueckgesendet aendert er nichts. */
function draftInputOf(inv: Invoice) {
  return {
    subject: inv.subject,
    orderNumber: inv.orderNumber,
    internalReference: inv.internalReference,
    buyerReference: inv.buyerReference,
    notes: inv.notes,
    internalNotes: inv.internalNotes,
    paymentTerms: inv.paymentTerms,
    dueDate: dateText(inv.dueDate),
    deliveryDate: dateText(inv.deliveryDate),
    consumerRetentionHint: inv.consumerRetentionHint,
    consumerDefaultNotice: inv.consumerDefaultNotice,
    language: inv.language,
    ...(inv.fxOverrideMicros === null ? {} : { fxOverrideRate: String(inv.fxOverrideMicros / 1_000_000) }),
  };
}

export function registerInvoiceTools(server: McpServer, ctx: McpToolsContext): void {
  // ── create_invoice ───────────────────────────────────────────────────────────
  server.registerTool(
    "create_invoice",
    {
      title: "Rechnung anlegen (Entwurf oder atomar festgeschrieben)",
      description:
        "Erstellt eine Rechnung als ENTWURF. Kunde per Name oder ID. Positionen mit Menge + Preis (oder Verweis auf eine gespeicherte Leistung via productName). Danach finalize_invoice zum Festschreiben. " +
        "Mit finalize: true wird die Rechnung in EINER Transaktion angelegt, festgeschrieben und optional (payment) als bezahlt erfasst; idempotencyKey ist dann Pflicht (Wiederholung mit demselben Schluessel und denselben Argumenten liefert dieselbe Antwort, keine zweite Rechnung). " +
        "Festgeschrieben = unveraenderbar (GoBD); eine Korrektur ist nur per Storno oder Gutschrift moeglich. Es wird nichts versendet.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder Kunden-ID"),
        lines: z
          .array(
            z.object({
              description: z.string(),
              quantity: z.number().describe("Menge, z. B. 3 oder 2.5"),
              unitPriceEuro: z.number().optional().describe(`${PRICE_NET_DESCRIPTION} (oder productName nutzen)`),
              unitGrossPriceEuro: z.number().min(0).optional().describe(PRICE_GROSS_DESCRIPTION),
              productName: z.string().optional().describe("Name einer gespeicherten Leistung — Preis, Einheit, Steuersatz, Artikelnummer und Beschreibung (Langtext) werden übernommen"),
              unit: z.string().optional(),
              taxRatePercent: TaxRate.optional(),
              discountPercent: z.number().min(0).max(100).optional(),
              discountAmount: z.number().min(0).optional().describe("Zusaetzlicher Festbetragsrabatt je Position in Euro"),
              ossCategory: OssCategorySchema.optional().describe("OSS-Kategorie der Position (nur Zaehlmodus BY_PRODUCT); ohne Angabe aus dem Produkt"),
            }),
          )
          .min(1),
        taxScheme: TaxScheme.optional().describe("Default: Schema des Unternehmens (sonst REGULAR)"),
        deliveryDate: z.string().optional().describe("Leistungsdatum YYYY-MM-DD oder 'heute' (Pflicht für Festschreiben)"),
        dueDate: z.string().optional(),
        currency: currencyCodeSchema.optional().describe("ISO-4217-Code (3 Grossbuchstaben, z. B. USD); ohne Angabe: Kunde > Einstellung > EUR"),
        notes: z.string().optional(),
        paymentTerms: z.string().optional(),
        documentDiscountPercent: z.number().min(0).max(100).optional().describe("Belegrabatt in Prozent (auf alle Steuersaetze proportional verteilt); ohne jede Rabattangabe gilt der Standardrabatt des Kunden, 0 schaltet ihn ab"),
        documentDiscountEuro: z.number().min(0).optional().describe("Zusaetzlicher Belegrabatt als Festbetrag in Euro"),
        documentChargePercent: z.number().min(0).max(100).optional().describe("Belegaufschlag in Prozent (nach Rabatt berechnet)"),
        documentChargeEuro: z.number().min(0).optional().describe("Zusaetzlicher Belegaufschlag als Festbetrag in Euro"),
        documentChargeReason: z.string().max(500).optional(),
        skonto1Percent: z.number().min(0).max(100).optional().describe("1. Skontosatz in Prozent"),
        skonto1Days: z.number().int().min(1).max(365).optional().describe("1. Skontofrist in Tagen"),
        skonto2Percent: z.number().min(0).max(100).optional().describe("2. Skontosatz in Prozent (nur zusammen mit Skonto 1, laengere Frist)"),
        skonto2Days: z.number().int().min(1).max(365).optional(),
        paymentMethod: z.string().optional().describe("Name oder Code einer Zahlungsmethode (Default: Kunden-Standard)"),
        consumerRetentionHint: z.boolean().optional().describe("§ 14b Abs. 1 S. 5: Hinweis auf zweijaehrige Aufbewahrungspflicht (Bauleistung an Privatperson)"),
        consumerDefaultNotice: z.boolean().nullable().optional().describe("§ 286 Abs. 3 BGB: Verzugshinweis fuer Verbraucher auf dem Beleg; ohne Angabe/null automatisch (Kundentyp Verbraucher und Einstellung)"),
        language: DocLanguageSchema.optional().describe("Belegsprache de|en (Snapshot am Beleg); ohne Angabe die Sprache des Kunden, sonst de. Der Pflichthinweis folgt der Sprache."),
        fxOverrideRate: z
          .string()
          .optional()
          .describe("Kurs manuell (Einheiten Fremdwaehrung je 1 EUR, z. B. \"1,25\"), nur bei Fremdwaehrung; ersetzt die Kurstabelle, Quelle wird MANUAL (§ 16 Abs. 6 UStG)."),
        ...cardFieldShape,
        finalize: z.boolean().optional().describe("true: Rechnung atomar anlegen UND festschreiben (unveraenderbar, vergibt die Rechnungsnummer); idempotencyKey Pflicht"),
        payment: z
          .object({
            amountEuro: z.number().positive().optional().describe("Gezahlter Betrag in Euro; ohne Angabe der volle offene Betrag"),
            paidAt: z.string().optional().describe("Zahlungsdatum YYYY-MM-DD oder 'heute'"),
            method: PaymentMethod.optional(),
            reference: z.string().optional(),
          })
          .optional()
          .describe("Zahlung direkt erfassen (nur zusammen mit finalize: true)"),
        idempotencyKey: z.string().trim().min(1).max(128).optional().describe("Pflicht bei finalize: gleicher Schluessel + gleiche Argumente = gleiche Antwort, nie zwei Rechnungen"),
      },
    },
    async (args): Promise<Result> => {
      let idemKey: string | null = null;
      let reservedOrgId: string | null = null;
      try {
        if (args.payment && !args.finalize) throw new ToolError("payment nur zusammen mit finalize: true.");
        if (args.idempotencyKey !== undefined && !args.finalize) throw new ToolError("idempotencyKey nur zusammen mit finalize: true.");
        if (args.finalize) idemKey = `mcp:${requireIdempotencyKey(args.idempotencyKey, "idempotencyKey ist bei finalize Pflicht.")}`;
        const org = await ctx.requireOrg();
        if (idemKey) {
          const replay = await beginIdempotency(org.id, idemKey, "MCP", "create_invoice", canonicalJson(args));
          if (replay) return ctx.ok((replay.body as { text: string }).text);
          reservedOrgId = org.id;
        }
        const customer = await ctx.resolveCustomer(org.id, args.customer);
        const scheme = args.taxScheme ?? effectiveTaxScheme(org);
        const category = defaultCategoryForScheme(scheme);
        const products = await dbInternal.product.findMany({ where: { orgId: org.id, isArchived: false } });

        const lines = args.lines.map((l, idx) => {
          const ownPrice = linePriceFields(idx, l.unitPriceEuro, l.unitGrossPriceEuro, true);
          const { productPrice, ...fields } = fieldsFromProduct(products, idx, l, ownPrice !== null && ownPrice !== undefined, scheme);
          const price = ownPrice ?? productPrice ?? null;
          if (!price) throw new ToolError(`Position ${idx + 1} braucht unitPriceEuro, unitGrossPriceEuro oder productName.`);
          return {
            ...fields,
            ossCategory: l.ossCategory,
            quantityMilli: ctx.qtyToMilli(l.quantity),
            ...price,
            taxCategory: category,
            discountPermille: l.discountPercent ? Math.round(l.discountPercent * 10) : 0,
            discountCents: l.discountAmount ? ctx.euroToCents(l.discountAmount) : 0,
          };
        });

        // Pflichthinweis des Schemas nur voranstellen, wenn `args.notes` noch keine zulaessige Formulierung enthaelt.
        const language = args.language ?? resolveDocLanguage(customer.language);
        const notes = withSchemeNotice(args.notes, scheme, language);
        const paymentMethod = args.paymentMethod ? await ctx.resolvePaymentMethod(org.id, args.paymentMethod) : null;

        const priced = resolvePriceInput({
          customerId: customer.id,
          type: "INVOICE",
          taxScheme: scheme,
          currency: args.currency,
          deliveryDate: ctx.parseDateInput(args.deliveryDate),
          dueDate: ctx.parseDateInput(args.dueDate),
          notes,
          paymentTerms: args.paymentTerms,
          ...documentDiscountFields(args),
          documentChargePermille: args.documentChargePercent ? Math.round(args.documentChargePercent * 10) : undefined,
          documentChargeCents: args.documentChargeEuro ? ctx.euroToCents(args.documentChargeEuro) : undefined,
          documentChargeReason: args.documentChargeReason,
          skonto1Permille: args.skonto1Percent ? Math.round(args.skonto1Percent * 10) : undefined,
          skonto1Days: args.skonto1Days,
          skonto2Permille: args.skonto2Percent ? Math.round(args.skonto2Percent * 10) : undefined,
          skonto2Days: args.skonto2Days,
          paymentMethodId: paymentMethod?.id,
          consumerRetentionHint: args.consumerRetentionHint,
          consumerDefaultNotice: args.consumerDefaultNotice,
          language,
          fxOverrideRate: args.fxOverrideRate,
          cardPanTruncated: args.cardPanTruncated,
          cardNetwork: args.cardNetwork,
          cardHolderName: args.cardHolderName,
          lines,
        });
        const input = createInvoiceSchema.parse(priced.body);
        if (idemKey) {
          const key = idemKey;
          const payment = args.payment
            ? atomicPaymentSchema.parse({
                amountCents: args.payment.amountEuro != null ? ctx.euroToCents(args.payment.amountEuro) : undefined,
                paidAt: ctx.parseDateInput(args.payment.paidAt),
                method: args.payment.method,
                reference: args.payment.reference,
              })
            : undefined;
          assertGrossPayment(priced, payment?.amountCents, input.type);
          let text = "";
          await createInvoiceComplete(org.id, input, {
            payment,
            actor: MCP_ACTOR,
            createdBy: MCP_ACTOR,
            grossTargetCents: grossTargetOf(priced),
            beforeCommit: async (tx, r) => {
              const inv = r.invoice;
              const state = inv.status === "PAID" ? " Status: bezahlt." : inv.status === "PARTIALLY_PAID" ? " Status: teilbezahlt." : "";
              const hint = r.warnings.length > 0 ? `\n\nHinweise (nicht blockierend):\n${r.warnings.map((w) => `- ${w}`).join("\n")}` : "";
              text =
                `Festgeschrieben: ${inv.number} für ${customer.name} · Netto ${formatCents(inv.netTotalCents)} · USt ${formatCents(inv.taxTotalCents)} · Brutto ${formatCents(inv.grossTotalCents)}${roundingText(inv)}.${state}\n` +
                `ID: ${inv.id}\nUnveränderbar (GoBD); Korrektur nur per Storno. Export mit export_invoice.${hint}${describePriceInput(priced, inv.grossTotalCents, inv.roundingCents)}`;
              await completeIdempotencyWithinTx(tx, org.id, key, 200, { text });
            },
          });
          return ctx.ok(text);
        }
        const invoice = await createDraftInvoice(org.id, input, { actor: MCP_ACTOR, grossTargetCents: grossTargetOf(priced) });
        return ctx.ok(
          `Entwurf angelegt für ${customer.name}.\n` +
            `ID: ${invoice.id}\nNetto: ${formatCents(invoice.netTotalCents)} · USt: ${formatCents(invoice.taxTotalCents)} · Brutto: ${formatCents(invoice.grossTotalCents)}${roundingText(invoice)}\n` +
            `Nächster Schritt: finalize_invoice (vergibt die Rechnungsnummer, macht GoBD-konform unveränderbar).` +
            describePriceInput(priced, invoice.grossTotalCents, invoice.roundingCents),
        );
      } catch (e) {
        // Reservierung freigeben (nur IN_PROGRESS; eine bereits committete DONE-Zeile bleibt stehen).
        if (reservedOrgId && idemKey) await abandonIdempotency(reservedOrgId, idemKey);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        if (e instanceof IdempotencyConflictError || e instanceof IdempotencyInProgressError) return ctx.fail(e.message);
        if (e instanceof GrossDeviationError) return ctx.fail(e.message);
        if (e instanceof FinalizeError) return ctx.fail(`Festschreiben nicht möglich:\n${e.message}`);
        if (e instanceof PaymentError) return ctx.fail(`Zahlung nicht möglich: ${e.message}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── finalize_invoice ─────────────────────────────────────────────────────────
  server.registerTool(
    "finalize_invoice",
    {
      title: "Rechnung festschreiben",
      description:
        "Schreibt einen Entwurf fest: prüft die § 14-Pflichtangaben, vergibt die fortlaufende Rechnungsnummer und macht die Rechnung GoBD-konform unveränderbar. Bei fehlenden Pflichtangaben kommt eine klare Liste zurück.",
      inputSchema: { invoice: z.string().describe("Rechnungs-ID oder -Nummer") },
    },
    async ({ invoice }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const inv = await ctx.resolveInvoice(org.id, invoice);
        const warnings = (await collectFinalizeWarnings(org.id, inv.id)).map((w) => w.message);
        const finalized = await finalizeInvoice(inv.id, { actor: MCP_ACTOR });
        const hint = warnings.length > 0 ? `\n\nHinweise (nicht blockierend):\n${warnings.map((w) => `- ${w}`).join("\n")}` : "";
        return ctx.ok(`Festgeschrieben: ${finalized.number} · Brutto ${formatCents(finalized.grossTotalCents)}. Unveränderbar. Export mit export_invoice.${hint}`);
      } catch (e) {
        if (e instanceof FinalizeError) return ctx.fail(`Festschreiben nicht möglich:\n${e.message}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── cancel_invoice ───────────────────────────────────────────────────────────
  server.registerTool(
    "cancel_invoice",
    {
      title: "Rechnung stornieren",
      description: "Storniert eine festgeschriebene Rechnung GoBD-konform: legt eine Storno-Gutschrift an, Original bleibt erhalten.",
      inputSchema: {
        invoice: z.string().describe("Rechnungs-ID oder -Nummer"),
        reason: cancelInvoiceSchema.shape.reason.describe("Stornogrund (optional, max. 500 Zeichen) — landet in den Notizen des Stornobelegs"),
        fxOverrideRate: z
          .string()
          .optional()
          .describe("Wechselkurs je 1 EUR (z. B. \"1,1214\"), nur fuer Fremdwaehrungs-Altbelege ohne gespeicherten Kurs"),
      },
    },
    async ({ invoice, reason, fxOverrideRate }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const inv = await ctx.resolveInvoice(org.id, invoice);
        const input = cancelInvoiceSchema.parse({ reason, fxOverrideRate });
        const res = await cancelInvoice(inv.id, { actor: MCP_ACTOR, orgId: org.id, reason: input.reason, fxOverrideRate: input.fxOverrideRate });
        const refund = res.refundDueCents > 0 ? ` Erstattung fällig: ${(res.refundDueCents / 100).toFixed(2).replace(".", ",")} ${res.creditNote.currency}.` : "";
        return ctx.ok(`Storniert. Storno-Gutschrift ${res.creditNote.number} zu ${res.originalNumber} angelegt.${refund}`);
      } catch (e) {
        if (e instanceof CancelError) return ctx.fail(`Storno nicht möglich: ${e.message}`);
        if (e instanceof FinalizeError) return ctx.fail(`Storno nicht möglich: ${e.message}`);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── cancel_invoices (Phase 18d) ──────────────────────────────────────────────
  server.registerTool(
    "cancel_invoices",
    {
      title: "Mehrere Rechnungen stornieren",
      description:
        "Storniert 1 bis 50 festgeschriebene Rechnungen nacheinander (je Beleg eigene Storno-Gutschrift, Originale bleiben erhalten; kein Versand). " +
        "Ergebnis je Beleg (ok/failed); ein Fehler stoppt die uebrigen nicht. Hoechstens 10 Aufrufe pro Minute.",
      inputSchema: {
        invoices: z.array(z.string().trim().min(1).max(64)).min(1).max(50).describe("Rechnungs-IDs oder -Nummern (1 bis 50)"),
        reason: bulkCancelSchema.shape.reason.describe("Stornogrund (Pflicht, max. 500 Zeichen) — landet in den Notizen der Stornobelege"),
      },
    },
    async ({ invoices, reason }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        rateLimit("api-bulk-cancel:" + org.id, { limit: 10, windowMs: 60_000 });
        const ids: string[] = [];
        for (const ref of invoices) {
          try {
            ids.push((await ctx.resolveInvoice(org.id, ref)).id);
          } catch (e) {
            // Unbekannt: Rohwert weiterreichen, die Domain meldet NOT_FOUND je Beleg.
            if (e instanceof NotFoundError || e instanceof ToolError) ids.push(ref);
            else throw e;
          }
        }
        const result = await cancelInvoicesBulk(org.id, { ids, reason }, { actor: MCP_ACTOR });
        return ctx.ok(JSON.stringify(result, null, 2));
      } catch (e) {
        if (e instanceof RateLimitError) return ctx.fail("Zu viele Sammel-Stornos — bitte kurz warten.");
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_invoice ──────────────────────────────────────────────────────────────
  server.registerTool(
    "get_invoice",
    {
      title: "Rechnung anzeigen",
      description:
        "Zeigt Details einer Rechnung (Status, Nummer, Positionen, Summen, Zahlungen mit ID — die ID dient reverse_payment). lines enthaelt je Position alle Felder, die update_invoice_draft annimmt (qty und net sind nur Anzeige); bei Entwuerfen steht unter draft dasselbe fuer die Kopffelder.",
      inputSchema: { invoice: z.string().describe("Rechnungs-ID oder -Nummer") },
    },
    async ({ invoice }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveInvoice(org.id, invoice);
        const inv = await dbInternal.invoice.findUnique({
          where: { id: ref.id },
          include: {
            lines: { orderBy: { position: "asc" } },
            customer: true,
            payments: {
              orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
              select: { id: true, kind: true, amountCents: true, paidAt: true, method: true, reversesPaymentId: true },
            },
          },
        });
        if (!inv) return ctx.fail("Nicht gefunden.");
        const autoSend = await loadAutoSendView(org.id, inv.id);
        return ctx.ok(
          JSON.stringify(
            {
              id: inv.id,
              number: inv.number,
              status: inv.status,
              type: inv.type,
              taxScheme: inv.taxScheme,
              customer: inv.customer.name,
              net: formatCents(inv.netTotalCents),
              tax: formatCents(inv.taxTotalCents),
              gross: formatCents(inv.grossTotalCents),
              // Rundungsbetrag BT-114 und Zahlbetrag BT-115 nur, wenn ein Rundungsbetrag gesetzt ist.
              ...(inv.roundingCents !== 0 ? { rounding: formatCents(inv.roundingCents), payable: formatCents(payableBaseCents(inv)) } : {}),
              cardPanTruncated: inv.cardPanTruncated ?? null,
              cardNetwork: inv.cardNetwork ?? null,
              cardHolderName: inv.cardHolderName ?? null,
              directDebit: serializeDirectDebit(inv.directDebitSnapshotJson ?? null),
              autoSend: autoSend ? { ...publicAutoSend(autoSend), text: autoSendLabel(autoSend) } : null,
              lines: inv.lines.map((l) => ({ ...editorLineOf(l), qty: l.quantityMilli / 1000, net: formatCents(l.lineNetCents) })),
              ...(inv.status === "DRAFT" ? { draft: draftInputOf(inv) } : {}),
              payments: inv.payments.map((p) => ({
                id: p.id,
                kind: p.kind,
                amountCents: p.amountCents,
                paidAt: p.paidAt.toISOString().slice(0, 10),
                method: p.method,
                reversesPaymentId: p.reversesPaymentId,
              })),
            },
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── retry_invoice_auto_send ──────────────────────────────────────────────────
  // Gleiche Domainfunktion und gleiches Schema wie POST /api/v1/Invoice/{id}/autoSend/retry und die Belegansicht.
  server.registerTool(
    "retry_invoice_auto_send",
    {
      title: "Automatischen Versand neu starten",
      description:
        "Startet den automatischen Versand einer Abo-Rechnung neu (Zustand: Versand unklar, nicht versendet, wartet auf Mailadresse oder unzustellbar) und versucht sofort zu senden. " +
        "Bei unklarem Ausgang kann die Mail doppelt ankommen: nur mit confirmUnclear=true, nachdem das E-Mail-Protokoll geprüft wurde.",
      inputSchema: {
        invoice: z.string().describe("Rechnungs-ID oder -Nummer"),
        ...retryAutoSendInputSchema.shape,
      },
    },
    async ({ invoice, confirmUnclear }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveInvoice(org.id, invoice);
        const view = await retryInvoiceAutoSend(org.id, ref.id, MCP_ACTOR, { confirmUnclear });
        return ctx.ok(view ? `Automatischer Versand neu gestartet: ${autoSendLabel(view)} (Status ${view.status}).` : "Automatischer Versand neu gestartet.");
      } catch (e) {
        if (e instanceof AutoSendRetryError) return ctx.fail(`${e.message} (${e.code})`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_invoices ────────────────────────────────────────────────────────────
  // Task 4 (Facts): ersetzt die bisherige, einfache Version (Status als Rohstring, kein
  // Org-Scoping-via-requireOrg — Projektregeln "Nichts doppelt bauen") durch listInvoices
  // (Task 1) mit vollem Filterschema.
  server.registerTool(
    "list_invoices",
    {
      title: "Rechnungen auflisten/filtern",
      description:
        "Listet Rechnungen mit Filter/Suche/Paginierung (§40) — Status (effektiv: draft/open/due/overdue/partial/paid/cancelled/credit/all), Typ, Zeitraum, Betragsspanne, Volltextsuche.",
      inputSchema: {
        ...invoiceListFilterSchema.shape,
        // Kein Schema-Default: ein vom SDK eingesetzter Default wuerde mit updatedSince kollidieren
        // (dort ist `sort` verboten); listInvoices setzt den Default selbst (Legacy-Pfad).
        sort: invoiceListFilterSchema.shape.sort.removeDefault().optional(),
        customer: z.string().optional().describe("Kundenname oder -ID (Alternative zu customerId)"),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { customer, ...filter } = args;
        let customerId = filter.customerId;
        if (customer) {
          const c = await ctx.resolveCustomer(org.id, customer);
          customerId = c.id;
        }
        const result = await listInvoices(org.id, { ...filter, customerId });
        return ctx.ok(
          JSON.stringify(
            {
              total: result.total,
              limit: result.limit,
              offset: result.offset,
              ...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
              rows: result.rows.map((r) => ({
                id: r.id,
                number: r.number,
                type: r.type,
                customer: r.customerName,
                issueDate: r.issueDate.toISOString().slice(0, 10),
                dueDate: r.dueDate ? r.dueDate.toISOString().slice(0, 10) : null,
                gross: formatCents(r.grossTotalCents),
                open: formatCents(r.openCents),
                status: r.effectiveStatus,
              })),
            },
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_invoice_archive ──────────────────────────────────────────────────────
  server.registerTool(
    "get_invoice_archive",
    {
      title: "Archivstand einer Rechnung",
      description: "Zeigt, ob die Rechnung im Belegarchiv eingefroren ist (je Dokument Art, SHA-256, Quelle, Zeitpunkt; keine Pfade).",
      inputSchema: { invoice: z.string().describe("Rechnungs-ID oder -Nummer") },
    },
    async ({ invoice }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveInvoice(org.id, invoice);
        const info = await getInvoiceArchiveInfo(org.id, ref.id);
        return ctx.ok(JSON.stringify({ archived: info.archived, documents: info.documents.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })) }, null, 2));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── export_invoice ───────────────────────────────────────────────────────────
  server.registerTool(
    "export_invoice",
    {
      title: "Rechnung exportieren (PDF + XRechnung)",
      description:
        "Schreibt die Rechnung als PDF, XRechnung-XML und/oder ZUGFeRD (Hybrid-PDF mit eingebettetem CII-XML) in eine Datei und gibt die Pfade + EN-16931-Validierungsreport zurück. XRechnung/ZUGFeRD nur für festgeschriebene Rechnungen.",
      inputSchema: {
        invoice: z.string().describe("Rechnungs-ID oder -Nummer"),
        format: z.enum(["both", "pdf", "xrechnung", "zugferd"]).default("both"),
        outputDir: z.string().optional().describe("Zielverzeichnis (Default: <Projekt>/exports)"),
      },
    },
    async ({ invoice, format, outputDir }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveInvoice(org.id, invoice);
        const loaded = await loadEInvoiceData(ref.id);
        if (!loaded) return ctx.fail("Nicht gefunden.");
        const inv = loaded.invoice;
        const data = loaded.data;
        const dir = outputDir ? path.resolve(outputDir) : path.join(PROJECT_ROOT, "exports");
        mkdirSync(dir, { recursive: true });
        const base = (inv.number ?? `entwurf-${inv.id.slice(0, 8)}`).replace(/[^A-Za-z0-9._-]/g, "_");
        const written: string[] = [];
        let validation: { valid: boolean; errors: string[] } | null = null;

        if (format === "both" || format === "pdf") {
          const pdf = inv.status === "DRAFT" ? await renderInvoiceDocumentPdf(data, await loadPdfTheme(org.id, inv.printOptionsJson, invoiceTypeToLayoutDocType(inv.type)), inv.status) : await getArchivedInvoiceFile(org.id, inv.id, "PDF");
          const pdfPath = path.join(dir, `${base}.pdf`);
          writeFileSync(pdfPath, pdf);
          written.push(pdfPath);
        }
        if (format === "both" || format === "xrechnung") {
          if (inv.status === "DRAFT") {
            if (format === "xrechnung") return ctx.fail("XRechnung nur für festgeschriebene Rechnungen. Zuerst finalize_invoice.");
          } else {
            const xml = (await getArchivedInvoiceFile(org.id, inv.id, "UBL")).toString("utf8");
            validation = validateXRechnung(data, xml);
            const xmlPath = path.join(dir, `${base}.xml`);
            writeFileSync(xmlPath, xml, "utf8");
            written.push(xmlPath);
          }
        }
        if (format === "zugferd") {
          if (inv.status === "DRAFT") return ctx.fail("ZUGFeRD nur für festgeschriebene Rechnungen. Zuerst finalize_invoice.");
          const zpdf = await getArchivedInvoiceFile(org.id, inv.id, "PDF");
          const zpath = path.join(dir, `${base}-zugferd.pdf`);
          writeFileSync(zpath, zpdf);
          written.push(zpath);
        }
        if (validation && !validation.valid) {
          // Task 4 (Facts): Benachrichtigung auch am MCP-Export-Pfad, wenn die EN-16931-
          // Kernvalidierung fehlschlaegt — analog den beiden HTTP-Export-Routen.
          await onEInvoiceInvalid(org.id, { invoiceId: inv.id, errors: validation.errors });
        }
        return ctx.ok(
          `Export geschrieben:\n${written.join("\n")}` +
            (validation ? `\nEN-16931-Kernvalidierung: ${validation.valid ? "BESTANDEN" : "FEHLER: " + validation.errors.join("; ")}` : ""),
        );
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── create_partial_invoice / create_downpayment_invoice / create_final_invoice ──
  // Task 4 (Phase 5, §13-15 UStG): dieselben Domain-Funktionen/Zod-Schemas wie die
  // Routen unter /api/documents/[id]/*-invoice — keine Bypass-Pfade (Lastenheft 55).
  // permille wird hier als Prozent (0,1..100,0) entgegengenommen (Konvention wie
  // discountPercent in buildSimpleLines), amountCents als Euro-Betrag.
  server.registerTool(
    "create_partial_invoice",
    {
      title: "Teilrechnung anlegen",
      description:
        "Erstellt eine Teilrechnung (§13 UStG, Entwurf) aus einem Angebot/einer Auftragsbestaetigung oder einem Lieferschein — als Anteil (Prozent/Netto-/Bruttobetrag je Steuersatz) oder als konkrete Positionen/Mengen. Danach mit finalize_invoice festschreiben.",
      inputSchema: {
        sourceType: z.enum(["QUOTE", "DELIVERY_NOTE"]).default("QUOTE").describe("QUOTE fuer Angebot/AB, DELIVERY_NOTE fuer einen Lieferschein"),
        source: z.string().describe("Nummer oder ID der Quelle"),
        mode: z.enum(["PERCENT", "NET_AMOUNT", "GROSS_AMOUNT", "POSITIONS", "QUANTITIES"]),
        percent: z.number().min(0.1).max(100).optional().describe("Nur mode PERCENT: Anteil in Prozent, z. B. 30 fuer 30 %"),
        amountEuro: z.number().positive().optional().describe("Nur mode NET_AMOUNT/GROSS_AMOUNT: Betrag in Euro"),
        lineIds: z.array(z.string()).optional().describe("Nur mode POSITIONS: IDs der vollstaendig abzurechnenden Quellpositionen"),
        quantities: z
          .array(z.object({ sourceLineId: z.string(), quantityMilli: z.number().int().positive() }))
          .optional()
          .describe("Nur mode QUANTITIES: Mengen je Quellposition in Milliunits (Stk*1000)"),
      },
    },
    async ({ sourceType, source, mode, percent, amountEuro, lineIds, quantities }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        // Der MCP-SDK-Client wendet Zod-Defaults aus inputSchema an; direkte Testaufrufe
        // (server["_registeredTools"][name].handler(args)) umgehen das — hier zusaetzlich
        // defensiv defaulten, damit beide Aufrufwege identisch funktionieren.
        const effectiveSourceType = sourceType ?? "QUOTE";
        const src = effectiveSourceType === "DELIVERY_NOTE" ? await ctx.resolveDeliveryNote(org.id, source) : await ctx.resolveDocument(org.id, source);
        const input = createPartialInvoiceSchema.parse({
          sourceType: effectiveSourceType,
          sourceId: src.id,
          mode,
          permille: percent != null ? Math.round(percent * 10) : undefined,
          amountCents: amountEuro != null ? ctx.euroToCents(amountEuro) : undefined,
          lineIds,
          quantities,
        });
        const invoice = await createPartialInvoice(org.id, input, { actor: MCP_ACTOR });
        return ctx.ok(`Teilrechnung angelegt: Entwurf ${invoice.id} (${formatCents(invoice.grossTotalCents)} brutto). Mit finalize_invoice festschreiben.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof PartialInvoiceError || e instanceof PricingError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "create_downpayment_invoice",
    {
      title: "Abschlagsrechnung anlegen",
      description:
        "Erstellt eine Abschlagsrechnung (§13/§14 Abs. 5 UStG, Entwurf) auf ein Angebot/eine Auftragsbestaetigung — als Prozentanteil oder Festbetrag. Danach mit finalize_invoice festschreiben; nach mindestens einem festgeschriebenen Abschlag kann eine Schlussrechnung erzeugt werden.",
      inputSchema: {
        source: z.string().describe("Nummer oder ID des Angebots/der Auftragsbestaetigung"),
        mode: z.enum(["PERCENT", "AMOUNT"]),
        percent: z.number().min(0.1).max(100).optional().describe("Nur mode PERCENT: Anteil in Prozent"),
        amountEuro: z.number().positive().optional().describe("Nur mode AMOUNT: Betrag in Euro"),
        amountIsGross: z.boolean().default(false).describe("Nur mode AMOUNT: amountEuro als Brutto- statt Nettobetrag lesen"),
      },
    },
    async ({ source, mode, percent, amountEuro, amountIsGross }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const quote = await ctx.resolveDocument(org.id, source);
        const input = createDownpaymentInvoiceSchema.parse({
          sourceType: "QUOTE",
          sourceId: quote.id,
          mode,
          permille: percent != null ? Math.round(percent * 10) : undefined,
          amountCents: amountEuro != null ? ctx.euroToCents(amountEuro) : undefined,
          amountIsGross,
        });
        const invoice = await createDownpaymentInvoice(org.id, input, { actor: MCP_ACTOR });
        return ctx.ok(`Abschlagsrechnung angelegt: Entwurf ${invoice.id} (${formatCents(invoice.grossTotalCents)} brutto). Mit finalize_invoice festschreiben.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof DownpaymentInvoiceError || e instanceof PricingError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "create_final_invoice",
    {
      title: "Schlussrechnung anlegen",
      description:
        "Erstellt eine Schlussrechnung (§14 Abs. 5 UStG, Entwurf) ueber die gesamte Leistung eines Angebots/einer Auftragsbestaetigung. Voraussetzung: mindestens eine festgeschriebene, nicht stornierte Abschlagsrechnung. Beim Festschreiben werden die Abschlaege automatisch als Abzug ausgewiesen (Restbetrag).",
      inputSchema: { source: z.string().describe("Nummer oder ID des Angebots/der Auftragsbestaetigung") },
    },
    async ({ source }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const quote = await ctx.resolveDocument(org.id, source);
        const input = createFinalInvoiceSchema.parse({ sourceType: "QUOTE", sourceId: quote.id });
        const invoice = await createFinalInvoice(org.id, input, { actor: MCP_ACTOR });
        return ctx.ok(`Schlussrechnung angelegt: Entwurf ${invoice.id}. Mit finalize_invoice festschreiben (Abzugs-Snapshot/Restbetrag werden dabei berechnet).`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof FinalInvoiceError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_billing_state ────────────────────────────────────────────────────────
  server.registerTool(
    "get_billing_state",
    {
      title: "Abrechnungsstand anzeigen",
      description: "Zeigt den Abrechnungsstand (NONE/PARTIAL/FULL, Prozent, Summe Abschlaege) eines Angebots/einer Auftragsbestaetigung — Grundlage fuer create_partial_invoice/create_downpayment_invoice/create_final_invoice.",
      inputSchema: { document: z.string().describe("Dokument-Nummer oder -ID") },
    },
    async ({ document }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const doc = await ctx.resolveDocument(org.id, document);
        const billing = await billingStateFor(org.id, "QUOTE", doc.id);
        return ctx.ok(
          JSON.stringify(
            {
              state: billing.state,
              billedPercent: billing.billedPermille / 10,
              downpaymentGross: formatCents(billing.downpaymentGrossCents),
              invoiceIds: billing.invoiceIds,
              billedViaRelatedDocuments: billing.viaChain.map((d) => ({ document: d.number ?? d.id, invoices: d.invoices.map((i) => i.number ?? i.id) })),
            },
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── credit_invoice (Teilgutschrift) ──────────────────────────────────────────
  server.registerTool(
    "credit_invoice",
    {
      title: "Teilgutschrift / Teilerstattung",
      description:
        "Erstellt eine Teilgutschrift zu einer festgeschriebenen Rechnung über die angegebenen Positionen (Beträge positiv angeben). Das Original bleibt erhalten. Für einen VOLL-Storno: cancel_invoice.",
      inputSchema: {
        invoice: z.string().describe("Rechnungs-ID oder -Nummer"),
        lines: z
          .array(
            docLineSchema.extend({
              taxRatePercent: TaxRate.optional().describe("Steuersatz; ohne Angabe der des Originals (Pflicht, wenn das Original mehrere Sätze hat)"),
              taxCategory: TaxCategory.optional().describe("Nur nötig, wenn das Original zu diesem Satz mehrere Steuerkategorien hat"),
            }),
          )
          .min(1)
          .describe("Zu erstattende Positionen"),
        notes: z.string().optional().describe("Grund der Gutschrift"),
        fxOverrideRate: z
          .string()
          .optional()
          .describe("Wechselkurs je 1 EUR (z. B. \"1,1214\"), nur fuer Fremdwaehrungs-Altbelege ohne gespeicherten Kurs"),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const inv = await ctx.resolveInvoice(org.id, args.invoice);
        const taxOf = await creditTaxResolver(inv);
        const taxes = args.lines.map(taxOf);
        const built = await ctx.buildSimpleLines(org.id, args.lines, inv.taxScheme);
        // Preise hier nur in ganzen Cent: ein Sub-Cent-Preis wird abgelehnt, nie still gerundet.
        built.forEach((l, i) => {
          if ("unitNetPriceMilliCents" in l && l.unitNetPriceMilliCents != null) {
            throw new ToolError(`Position ${i + 1}: Teilgutschriften unterstützen nur Preise in ganzen Cent (höchstens 2 Nachkommastellen).`);
          }
        });
        // Steuersatz und -kategorie kommen aus der Rechnung.
        const lines = built.map((l, i) => ({
          description: l.description,
          quantityMilli: l.quantityMilli,
          unit: l.unit,
          unitNetPriceCents: l.unitNetPriceCents,
          discountPermille: l.discountPermille,
          discountCents: l.discountCents,
          ...taxes[i],
        }));
        const fx = partialCreditSchema.shape.fxOverrideRate.parse(args.fxOverrideRate);
        const res = await createPartialCreditNote(inv.id, { lines, notes: args.notes, fxOverrideRate: fx }, { actor: MCP_ACTOR, orgId: org.id });
        return ctx.ok(`Teilgutschrift ${res.creditNote.number} zu ${res.originalNumber} erstellt · Brutto ${formatCents(res.creditNote.grossTotalCents)}${res.offsetCents > 0 ? ` · ${formatCents(res.offsetCents)} mit offenem Rest verrechnet` : ""}${res.refundDueCents > 0 ? ` · Erstattung fällig: ${formatCents(res.refundDueCents)}` : ""}.`);
      } catch (e) {
        // Fix 2 (Re-Review Phase 12c): sonst unter failUnknown ("Unerwarteter Fehler")
        // gefallen — dieselbe lesbare Meldung wie im Editor/UI (assertAllowedTaxRates,
        // domain/settings/tax-rates.ts).
        if (e instanceof TaxRateNotAllowedError) return ctx.fail(e.message);
        if (e instanceof CreditError) return ctx.fail(e.message);
        if (e instanceof FinalizeError) return ctx.fail(e.message);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_invoice_draft ─────────────────────────────────────────────────────
  server.registerTool(
    "update_invoice_draft",
    {
      title: "Rechnungsentwurf bearbeiten",
      description:
        "Aktualisiert einen Rechnungsentwurf (nur DRAFT — festgeschriebene Rechnungen sind unveraenderbar, GoBD). Nicht angegebene Felder bleiben unveraendert, null oder leerer Text leert ein Feld. Wird 'lines' angegeben, werden ALLE Positionen ersetzt: die Positionen aus get_invoice (lines) vollstaendig zuruecksenden und nur das Gewuenschte aendern; lineType erlaubt Ueberschriften/Textbloecke/Zwischensummen (HEADING/TEXT/SUBTOTAL, tragen nie einen Betrag).",
      inputSchema: {
        invoice: z.string().describe("Rechnungsnummer oder ID"),
        subject: z.string().nullable().optional().describe("Betreff"),
        orderNumber: z.string().nullable().optional().describe("Bestellnummer (BT-13)"),
        internalReference: z.string().nullable().optional(),
        buyerReference: z.string().nullable().optional().describe("Leitweg-ID-Override (BT-10)"),
        notes: z.string().nullable().optional(),
        internalNotes: z.string().nullable().optional().describe("Nur intern sichtbar, erscheint nie im Beleg/E-Mail"),
        paymentTerms: z.string().nullable().optional(),
        dueDate: z.string().nullable().optional().describe("YYYY-MM-DD oder 'heute'"),
        deliveryDate: z.string().nullable().optional().describe("YYYY-MM-DD oder 'heute'"),
        consumerRetentionHint: z.boolean().optional().describe("§ 14b Abs. 1 S. 5: Hinweis auf zweijaehrige Aufbewahrungspflicht (Bauleistung an Privatperson)"),
        consumerDefaultNotice: z.boolean().nullable().optional().describe("§ 286 Abs. 3 BGB: Verzugshinweis fuer Verbraucher auf dem Beleg; ohne Angabe/null automatisch (Kundentyp Verbraucher und Einstellung)"),
        language: DocLanguageSchema.optional().describe("Belegsprache de|en des Entwurfs"),
        fxOverrideRate: z.string().nullable().optional().describe("Kurs manuell (z. B. \"1,25\"); null entfernt den manuellen Kurs. Nur bei Fremdwaehrung."),
        lines: z.array(invoiceDraftLineSchema).optional(),
        ...cardFieldShape,
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const inv = await ctx.resolveInvoice(org.id, args.invoice);
        const patch: Record<string, unknown> = {};
        for (const key of ["subject", "orderNumber", "internalReference", "buyerReference", "notes", "internalNotes", "paymentTerms"] as const) {
          if (args[key] !== undefined) patch[key] = args[key] || null;
        }
        for (const key of ["dueDate", "deliveryDate"] as const) {
          if (args[key] !== undefined) patch[key] = args[key] ? ctx.parseDateInput(args[key]) : null;
        }
        if (args.consumerRetentionHint !== undefined) patch.consumerRetentionHint = args.consumerRetentionHint;
        if (args.consumerDefaultNotice !== undefined) patch.consumerDefaultNotice = args.consumerDefaultNotice;
        if (args.language !== undefined) {
          patch.language = args.language;
          // Sprachwechsel: der Pflichthinweis folgt der neuen Sprache (nur der automatisch gesetzte
          // Hinweis wird ersetzt, nie doppelt vorangestellt, Nutzertext bleibt).
          const before = (args.notes !== undefined ? args.notes : inv.notes) ?? "";
          const swapped = swapSchemeNotice(before, inv.taxScheme, resolveDocLanguage(inv.language), args.language);
          const notes = withSchemeNotice(swapped, inv.taxScheme, args.language) ?? "";
          if (notes !== (inv.notes ?? "") || args.notes !== undefined) patch.notes = notes;
        }
        if (args.fxOverrideRate !== undefined) patch.fxOverrideRate = args.fxOverrideRate;
        if (args.cardPanTruncated !== undefined) patch.cardPanTruncated = args.cardPanTruncated;
        if (args.cardNetwork !== undefined) patch.cardNetwork = args.cardNetwork;
        if (args.cardHolderName !== undefined) patch.cardHolderName = args.cardHolderName;
        if (args.lines) patch.lines = await ctx.buildEditorLinesPriced(org.id, args.lines, inv.taxScheme);
        const priced = resolvePriceInput(patch);
        assertGrossPatchDiscount(priced, inv);

        const updated = await updateDraftInvoice(org.id, inv.id, priced.body as typeof patch, MCP_ACTOR, { grossTargetCents: grossTargetOf(priced) });
        return ctx.ok(`Entwurf aktualisiert: ${updated.number ?? "Entwurf " + updated.id.slice(0, 8)} · Netto ${formatCents(updated.netTotalCents)} · Brutto ${formatCents(updated.grossTotalCents)}${roundingText(updated)}.${describePriceInput(priced, updated.grossTotalCents, updated.roundingCents)}`);
      } catch (e) {
        if (e instanceof InvoiceUpdateError) return ctx.fail(e.message);
        if (e instanceof GrossDeviationError) return ctx.fail(e.message);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
