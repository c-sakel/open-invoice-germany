/**
 * Abschlagsrechnung (§ 13/§ 14 Abs. 5 UStG): Vorauszahlung auf ein Angebot/eine
 * Auftragsbestaetigung, ausgewiesen je Steuersatz-Bucket der Gesamtleistung
 * (`splitByTaxRate`). Quelle ist ausschliesslich ein Quote (kind ANGEBOT/
 * AUFTRAGSBESTAETIGUNG) — anders als die Teilrechnung, die auch aus einem
 * Lieferschein abgerechnet werden kann.
 *
 * Ruling (Task-2-Facts, Koordinator): Abschlags- und Teilrechnungen werden nie auf
 * derselben Quelle gemischt (Fehler, sobald die jeweils andere Art bereits existiert).
 * Fuer die 100-%-Grenze zaehlen nur bereits FESTGESCHRIEBENE, nicht stornierte
 * Abschlaege abzueglich ihrer Gutschriften; Entwuerfe zaehlen nicht. Zwei gleichzeitig
 * offene Entwuerfe koennen zusammen ueber 100 % liegen — das lehnt erst das Festschreiben
 * der Schlussrechnung ab. Nach einer festgeschriebenen Schlussrechnung oder nach der
 * Umwandlung der Quelle in eine Rechnung gibt es keinen Abschlag mehr (Anlage und Festschreiben).
 */
import { lockRow } from "@/lib/db-lock";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { computeTaxBreakdown } from "@/lib/tax";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { splitByTaxRate, fitSplitsToRest, formatPermilleDE, type BilledNets, type TaxRateSplit } from "@/lib/pricing/partial";
import { PricingError } from "@/lib/pricing/errors";
import type { RateBucket } from "@/lib/pricing/allocate";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { linkDocuments } from "@/domain/relations";
import { createDraftInvoiceWithinTx } from "@/domain/invoice/create";
import { activeQuoteInvoices, deliveryNotePartials, effectiveDownpayments, finalizedFinal, invoiceLabel } from "@/domain/invoice/quote-billing";
import { setQuoteStatusWithinTx } from "@/domain/document/status";
import { NotFoundError } from "@/domain/errors";
import { ratesOfLines } from "@/domain/settings/tax-rates";
import { createDownpaymentInvoiceSchema, type CreateDownpaymentInvoiceInput, type CreateInvoiceInput } from "@/schemas";

export class DownpaymentInvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DownpaymentInvoiceError";
  }
}

const QUOTE_KINDS_ALLOWED = new Set(["ANGEBOT", "AUFTRAGSBESTAETIGUNG"]);
const QUOTE_STATUS_ALLOWED = new Set(["DRAFT", "SENT", "ACCEPTED"]);

export interface CreateDownpaymentInvoiceOptions {
  actor?: string;
  now?: Date;
}

export async function createDownpaymentInvoice(orgId: string, rawInput: unknown, opts: CreateDownpaymentInvoiceOptions = {}) {
  const input: CreateDownpaymentInvoiceInput = createDownpaymentInvoiceSchema.parse(rawInput);
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx: Prisma.TransactionClient) => {
    // Zeilensperre (17b) schliesst das Fenster unter Postgres (SQLite: No-op).
    await lockRow(tx, "Quote", input.sourceId, orgId);
    const quote = await tx.quote.findFirst({ where: { id: input.sourceId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!quote) throw new NotFoundError(`Angebot/Auftragsbestaetigung ${input.sourceId} nicht gefunden.`);
    if (!QUOTE_KINDS_ALLOWED.has(quote.kind)) {
      throw new DownpaymentInvoiceError(`Nur ein Angebot/eine Auftragsbestaetigung kann Quelle einer Abschlagsrechnung sein (kind: ${quote.kind}).`);
    }
    if (!QUOTE_STATUS_ALLOWED.has(quote.status)) {
      throw new DownpaymentInvoiceError(`Angebot/Auftragsbestaetigung im Status "${quote.status}" kann nicht angezahlt werden.`);
    }

    // Kein Mischen von Teil- und Abschlagsrechnungen auf derselben Quelle (Ruling); stornierte zaehlen nicht.
    // Gelesen wird ueber tx, also auf dem Stand, auf dem auch geschrieben wird.
    const linked = await activeQuoteInvoices(tx, orgId, input.sourceId);
    const partials = [...linked.partials, ...(await deliveryNotePartials(tx, orgId, quote.lines.map((l) => l.id))).partials];
    if (partials.length > 0) {
      throw new DownpaymentInvoiceError("Auf dieser Quelle bestehen bereits Teilrechnungen — Teil- und Abschlagsrechnungen koennen nicht gemischt werden.");
    }
    if (linked.converted.length > 0) {
      throw new DownpaymentInvoiceError(`${quote.number} ist bereits mit der Rechnung ${invoiceLabel(linked.converted[0])} voll berechnet — kein Abschlag mehr moeglich.`);
    }
    const final = finalizedFinal(linked);
    if (final) {
      throw new DownpaymentInvoiceError(`Fuer ${quote.number} besteht bereits die Schlussrechnung ${invoiceLabel(final)} — kein Abschlag mehr moeglich.`);
    }

    // Fix-Runde 2 (Ruling Koordinator): Anteilsbasis ist die Gesamtleistung NACH
    // Beleg-Rabatt/-Aufschlag der Quelle, nicht die rohen Positionsbetraege — sonst
    // wuerde z. B. eine 30 %-Abschlagsrechnung bei einer Quelle mit Beleg-Rabatt einen
    // zu hohen Betrag ausweisen (die 100-%-Grenze verglich ohnehin bereits
    // quote.grossTotalCents, war also inkonsistent zur Bucket-Basis).
    const itemLines = quote.lines.filter((l) => l.lineType === "ITEM");
    const adjustedTotals = computeTaxBreakdown(
      itemLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
      {
        discountPermille: quote.documentDiscountPermille,
        discountCents: quote.documentDiscountCents,
        chargePermille: quote.documentChargePermille,
        chargeCents: quote.documentChargeCents,
      },
    );
    if (adjustedTotals.breakdown.length === 0) throw new DownpaymentInvoiceError("Die Quelle enthaelt keine abrechenbaren Positionen.");
    const buckets: RateBucket[] = adjustedTotals.breakdown.map((b) => ({
      key: `${b.taxCategory}:${b.taxRate}`,
      taxCategory: b.taxCategory,
      taxRate: b.taxRate,
      netCents: b.netCents,
    }));

    // Nur festgeschriebene, nicht stornierte Abschlaege zaehlen fuer die 100-%-Grenze (Ruling Task-2-Facts),
    // mit dem Betrag, der nach ihren Gutschriften noch gilt.
    const existing = await effectiveDownpayments(tx, orgId, input.sourceId);
    const existingRows = existing.flatMap((d) => d.rows);
    const netByKey = new Map<string, number>();
    for (const r of existingRows) {
      const key = `${r.taxCategory}:${r.taxRate}`;
      netByKey.set(key, (netByKey.get(key) ?? 0) + r.netCents);
    }
    const billed: BilledNets = { netByKey, count: existing.length };
    // Prozentanteile zusammen 100 %: der letzte Abschlag ist der Rest je Steuersatz (keine Rundungscent).
    const closing =
      input.mode === "PERCENT" &&
      existing.every((d) => d.partialPermille !== null) &&
      existing.reduce((s, d) => s + (d.partialPermille ?? 0), input.permille!) === 1000;

    const share = input.mode === "PERCENT" ? { permille: input.permille! } : { amountCents: input.amountCents!, isGross: input.amountIsGross };
    let splits: TaxRateSplit[];
    try {
      splits = fitSplitsToRest(buckets, splitByTaxRate(buckets, share), share, billed, closing);
    } catch (e) {
      if (e instanceof PricingError) throw new DownpaymentInvoiceError(e.message);
      throw e;
    }

    // Grenze ist die Gesamtleistung nach Beleg-Rabatt/-Aufschlag (`adjustedTotals`). Netto gilt sie exakt; brutto
    // darf jeder Abschlag je Steuersatz 1 Cent darueber liegen, weil jede Rechnung ihre Steuer selbst rundet.
    const sumNetCents = [...existingRows, ...splits].reduce((s, r) => s + r.netCents, 0);
    const sumGrossCents = [...existingRows, ...splits].reduce((s, r) => s + r.grossCents, 0);
    const sourceGrossCents = adjustedTotals.grossTotalCents;
    const roundingCents = (existing.length + 1) * buckets.length;
    if (sumNetCents > adjustedTotals.netTotalCents || sumGrossCents > sourceGrossCents + roundingCents) {
      throw new DownpaymentInvoiceError(
        `Die Summe der Abschlaege (${sumGrossCents} Cent) wuerde die Gesamtleistung (${sourceGrossCents} Cent) uebersteigen.`,
      );
    }

    const label =
      input.mode === "PERCENT"
        ? `Abschlag ${formatPermilleDE(input.permille!)} % auf ${quote.number}`
        : `Abschlag ${formatCents(input.amountCents!)} ${input.amountIsGross ? "brutto" : "netto"} auf ${quote.number}`;

    const lines = splits.filter((s) => s.netCents > 0 || s.taxCents > 0);
    if (lines.length === 0) throw new DownpaymentInvoiceError("Der berechnete Abschlag ergibt keine abrechenbare Position (Betrag 0).");

    const createInput: CreateInvoiceInput = {
      customerId: quote.customerId,
      type: "DOWNPAYMENT",
      taxScheme: quote.taxScheme as CreateInvoiceInput["taxScheme"],
      currency: quote.currency,
      language: resolveDocLanguage(quote.language),
      subject: quote.subject ?? undefined,
      orderNumber: quote.customerReference ?? undefined,
      // Leistungszeitpunkt (§14 Abs.4 Nr.6): Quote fuehrt kein eigenes Lieferdatum —
      // Ersatzweise das Anlagedatum (analog createPartialInvoice).
      deliveryDate: now,
      headerText: quote.headerText ?? undefined,
      footerText: quote.footerText ?? undefined,
      paymentTerms: quote.paymentTerms ?? undefined,
      // Fix-Runde 1 (Koordinator): Ansprechpartner/Rechnungsadresse der Quelle
      // uebernehmen statt der Kunden-Defaults — Snapshot-Konsistenz Angebot -> Abschlag.
      // Direkte Uebernahme (kein `?? undefined`) — siehe partial.ts.
      contactPersonId: quote.contactPersonId,
      billingAddressId: quote.billingAddressId,
      documentDiscountPermille: 0,
      documentDiscountCents: 0,
      documentChargePermille: 0,
      documentChargeCents: 0,
      lines: lines.map((s) => ({
        lineType: "ITEM",
        description: label,
        quantityMilli: 1000,
        unit: "C62",
        unitNetPriceCents: s.netCents,
        taxRate: s.taxRate as CreateInvoiceInput["lines"][number]["taxRate"],
        taxCategory: s.taxCategory as CreateInvoiceInput["lines"][number]["taxCategory"],
        discountPermille: 0,
        discountCents: 0,
      })),
    };

    const invoice = await createDraftInvoiceWithinTx(tx, orgId, createInput, { actor, now, inheritedTaxRates: ratesOfLines(lines) });

    // Fix-Runde 1 (Koordinator): Seller-/Buyer-/Kontakt-Snapshot der Quelle uebernehmen
    // statt live aus dem (moeglicherweise seither geaenderten) Kundenstamm neu zu bauen —
    // eine Abschlagsrechnung muss denselben Empfaenger/Verkaeufer/Ansprechpartner nennen
    // wie das Angebot, aus dem sie abgeleitet ist (Snapshot-Konsistenz Angebot -> Abschlag).
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        sourceType: "QUOTE",
        sourceId: input.sourceId,
        partialPermille: input.mode === "PERCENT" ? input.permille! : null,
        sellerSnapshotJson: quote.sellerSnapshotJson,
        buyerSnapshotJson: quote.buyerSnapshotJson,
        contactSnapshotJson: quote.contactSnapshotJson,
        snapshotSource: "INHERITED",
        snapshotAt: now,
      },
    });

    await linkDocuments(tx, { orgId, fromType: "INVOICE", fromId: invoice.id, toType: "QUOTE", toId: input.sourceId, relationType: "DOWNPAYMENT_OF" });

    if (quote.status === "DRAFT" || quote.status === "SENT") {
      await setQuoteStatusWithinTx(tx, orgId, input.sourceId, "ACCEPTED", { actor, now });
    }

    await appendChangeLog(tx, {
      orgId,
      entity: "INVOICE",
      entityId: invoice.id,
      action: "DOWNPAYMENT_INVOICE_CREATE",
      actor,
      at: now,
      diff: { sourceId: input.sourceId, mode: input.mode },
    });

    return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: { orderBy: { position: "asc" } } } });
  }));
}
