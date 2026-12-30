/**
 * Teilgutschrift / Teilerstattung: eine festgeschriebene Rechnung wird NICHT
 * komplett storniert, sondern es wird eine Gutschrift über die angegebenen
 * (Teil-)Positionen erzeugt. Das Original bleibt vollständig erhalten und
 * behält seinen Status (für Voll-Storno siehe cancelInvoice).
 */
import { lockRow } from "@/lib/db-lock";
import { dbInternal } from "@/lib/db";
import { computeLineNet } from "@/lib/pricing/line";
import { proportionalCents } from "@/lib/pricing/allocate";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { linkDocuments } from "@/domain/relations";
import { NotFoundError } from "@/domain/errors";
import { creditAmountCents, creditCapCents, openAmountCents, payableBaseCents } from "@/domain/invoice/amounts";
import { computeTaxBreakdown, type TaxBreakdownEntry } from "@/lib/tax";
import { incrementPaidAmount } from "./paid-amount";
import { disablePayLinkWithinTx } from "@/domain/online-payment/pay-link";
import { cancelOpenAttemptsAfterCommit } from "@/domain/online-payment/cancel-open";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { finalizeWithinTx } from "./finalize";
import { SCHEME_NOTICE_BY_LANG, categoryNoticesToPrint, noticeContained } from "./mandatory";
import { docStrings, resolveDocLanguage } from "@/lib/i18n/doc";
import { formatTaxPercent } from "@/lib/tax-rate";
import { assertMilliConsistent, linePriceFields } from "@/domain/document/lines";
import { settlingFinalOf } from "./quote-billing";
import type { InvoiceLine } from "@/generated/prisma/client";
import { correctionFxOverride } from "@/domain/fx/correction";
import { enqueuePostingWithinTx } from "@/domain/accounting/posting/enqueue";

export class CreditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreditError";
  }
}

export interface PartialCreditLine {
  description: string;
  quantityMilli: number;
  unit?: string;
  unitNetPriceCents: number; // positiv angegeben; intern negiert
  /** Einzelpreis in tausendstel Cent, nur bei mehr als 2 Nachkommastellen. */
  unitNetPriceMilliCents?: number | null;
  discountPermille?: number;
  discountCents?: number;
  taxRate: number;
  /** Ohne Angabe die Kategorie, die die Rechnung zu diesem Steuersatz ausweist. */
  taxCategory?: string;
  /** Position der Rechnung, die gutgeschrieben wird: liefert Artikelnummer, Langtext, Produkt und Zeitraum. */
  sourceLineId?: string;
}

export interface PartialCreditInput {
  lines: PartialCreditLine[];
  notes?: string;
  /** Phase 16b: Kurs (Micros) nur fuer Fremdwaehrungs-Altbelege ohne Kurs-Snapshot (siehe cancel.ts). */
  fxOverrideRate?: number;
}

type OriginalLine = Pick<
  InvoiceLine,
  "id" | "lineType" | "description" | "descriptionLong" | "articleNumber" | "productId" | "ossCategory" | "servicePeriodStart" | "servicePeriodEnd" | "taxRate" | "taxCategory" | "lineNetCents"
>;

/** Gutzuschreibende Position der Rechnung: ausdruecklich benannt, sonst die einzige mit gleicher Bezeichnung und gleichem Satz. */
function originalLineOf(line: PartialCreditLine, index: number, items: readonly OriginalLine[]): OriginalLine | undefined {
  if (line.sourceLineId) {
    const named = items.find((o) => o.id === line.sourceLineId);
    if (!named) throw new CreditError(`Position ${index + 1}: Die angegebene Rechnungsposition gehört nicht zu dieser Rechnung.`);
    return named;
  }
  const same = items.filter((o) => o.description === line.description && o.taxRate === line.taxRate);
  return same.length === 1 ? same[0] : undefined;
}

/** Eine Gutschrift mindert nur, was die Rechnung ausweist: Steuersatz und Kategorie muessen dort vorkommen (§ 14c, § 17 UStG). */
function creditCategory(line: PartialCreditLine, index: number, source: OriginalLine | undefined, items: readonly OriginalLine[]): string {
  const categories = [...new Set(items.filter((o) => o.taxRate === line.taxRate).map((o) => o.taxCategory))];
  const wanted = line.taxCategory ?? (source?.taxRate === line.taxRate ? source.taxCategory : undefined) ?? (categories.length === 1 ? categories[0] : undefined);
  if (wanted && categories.includes(wanted)) return wanted;
  const rate = formatTaxPercent(line.taxRate);
  if (categories.length === 0) throw new CreditError(`Position ${index + 1}: Die Rechnung enthält keinen Steuersatz ${rate}.`);
  throw new CreditError(
    wanted
      ? `Position ${index + 1}: Die Rechnung weist ${rate} mit der Steuerkategorie ${categories.join("/")} aus, nicht mit ${wanted}.`
      : `Position ${index + 1}: Die Rechnung weist ${rate} mit mehreren Steuerkategorien aus (${categories.join("/")}); bitte die Kategorie angeben.`,
  );
}

export async function createPartialCreditNote(
  invoiceId: string,
  input: PartialCreditInput,
  opts: { actor?: string; now?: Date; orgId: string },
) {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  if (input.lines.length === 0) throw new CreditError("Mindestens eine Position erforderlich.");

  const created = await withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b) schliesst das Fenster unter Postgres (SQLite: No-op).
    await lockRow(tx, "Invoice", invoiceId, opts.orgId);
    const original = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true, orgId: true, customerId: true, language: true, number: true, taxScheme: true, currency: true, status: true, type: true, fxRateMicros: true,
        grossTotalCents: true, paidAmountCents: true, payableCents: true, roundingCents: true,
        sellerSnapshotJson: true, buyerSnapshotJson: true, contactSnapshotJson: true,
        documentDiscountPermille: true, documentDiscountCents: true,
        documentChargePermille: true, documentChargeCents: true, documentChargeReason: true,
        buyerReference: true, orderNumber: true, subject: true, deliveryDate: true, deliveryStart: true, deliveryEnd: true, taxBreakdownJson: true,
        lines: {
          select: {
            id: true, lineType: true, description: true, descriptionLong: true, articleNumber: true, productId: true, ossCategory: true,
            servicePeriodStart: true, servicePeriodEnd: true, taxRate: true, taxCategory: true, lineNetCents: true,
          },
        },
      },
    });
    if (!original) throw new CreditError("Rechnung nicht gefunden.");
    // Fremde Organisation: wie "nicht gefunden" (404), keine Existenz preisgeben.
    if (original.orgId !== opts.orgId) throw new NotFoundError("Rechnung nicht gefunden.");
    if (original.status === "CANCELLED") throw new CreditError("Rechnung ist storniert.");
    if (original.status === "DRAFT") throw new CreditError("Nur festgeschriebene Rechnungen können (teil-)gutgeschrieben werden.");
    if (original.type === "CREDIT_NOTE") throw new CreditError("Eine Gutschrift kann nicht gutgeschrieben werden.");
    // Die Schlussrechnung hat den Abschlag in voller Hoehe abgezogen; eine spaetere Gutschrift dazu fehlte dort.
    const final = original.type === "DOWNPAYMENT" ? await settlingFinalOf(tx, original.id) : null;
    if (final) {
      throw new CreditError(
        `Abschlag ist in Schlussrechnung ${final.number ?? "(ohne Nummer)"} verrechnet — die Gutschrift bitte zur Schlussrechnung anlegen oder diese zuerst stornieren.`,
      );
    }

    // Phase 12c Fix 1: Saetze der Teilgutschrift-Positionen pruefen, BEVOR irgendetwas
    // geschrieben wird. Die Saetze des Originals gelten als geerbt (GoBD) — eine
    // Gutschrift gegen eine alte, inzwischen aus der Org-Liste entfernte Rechnung (z. B.
    // historisch 16 %) muss weiterhin moeglich sein.
    await assertAllowedTaxRates(tx, original.orgId, ratesOfLines(input.lines), { existing: ratesOfLines(original.lines) });

    // Original-Positionsnetto VOR Beleganpassung (= taxBreakdown.lineTotalCents beim
    // Festschreiben) — Bezugsgroesse fuer die proportionale Aufteilung der Festbetraege.
    const originalLineTotal = original.lines.reduce((s, l) => s + l.lineNetCents, 0);

    const items = original.lines.filter((l) => l.lineType === "ITEM");
    const creditLines = input.lines.map((l, i) => {
      const source = originalLineOf(l, i, items);
      const unitNetPriceCents = Math.abs(l.unitNetPriceCents);
      const unitNetPriceMilliCents = l.unitNetPriceMilliCents == null ? null : Math.abs(l.unitNetPriceMilliCents);
      assertMilliConsistent({ unitNetPriceCents, unitNetPriceMilliCents });
      const discounts = { discountPermille: l.discountPermille ?? 0, discountCents: l.discountCents ?? 0 };
      return {
        position: i + 1,
        productId: source?.productId ?? null,
        description: l.description,
        descriptionLong: source?.description === l.description ? source.descriptionLong : null,
        articleNumber: source?.articleNumber ?? null,
        quantityMilli: l.quantityMilli,
        unit: l.unit ?? "C62",
        ...linePriceFields({ unitNetPriceCents, unitNetPriceMilliCents }, -1),
        taxRate: l.taxRate,
        taxCategory: creditCategory(l, i, source, items),
        ...discounts,
        lineNetCents: -computeLineNet({ quantityMilli: l.quantityMilli, unitNetPriceCents, unitNetPriceMilliCents, ...discounts }).lineNetCents,
        ossCategory: source?.ossCategory ?? null,
        servicePeriodStart: source?.servicePeriodStart ?? null,
        servicePeriodEnd: source?.servicePeriodEnd ?? null,
      };
    });
    const creditLineTotal = -creditLines.reduce((sum, l) => sum + l.lineNetCents, 0);

    const documentDiscountCents = proportionalCents(original.documentDiscountCents, creditLineTotal, originalLineTotal);
    const documentChargeCents = proportionalCents(original.documentChargeCents, creditLineTotal, originalLineTotal);

    const language = resolveDocLanguage(original.language);
    // Pflichthinweis des Originals (z. B. Steuerschuldnerschaft) erbt die Teilgutschrift.
    const schemeNotice = SCHEME_NOTICE_BY_LANG[language][original.taxScheme];
    const extraNotes = schemeNotice && !noticeContained(original.taxScheme, input.notes ?? "") ? schemeNotice : null;
    // Kategorie-Hinweise (0-%-Positionen K/G/O/E/Z/AE) der erstatteten Positionen wie beim Original:
    // dieselbe Quelle wie die PDF-Ausgabe (categoryNoticesToPrint), je Kategorie genau einmal, in
    // Belegsprache, nicht doppelt wenn Nutzertext oder Schemahinweis den Grund schon nennen.
    const noticesSoFar = [input.notes, extraNotes].filter(Boolean).join(" ");
    const categoryNotes = categoryNoticesToPrint(creditLines.map((l) => l.taxCategory), noticesSoFar, language);
    const notes = [docStrings(language).corrections.partialCredit(original.number ?? ""), input.notes, extraNotes, ...categoryNotes].filter(Boolean).join(" ");

    // Bisher festgeschriebene Gutschriften (BT-112, ohne Rundungsbetrag) gegen die Obergrenze.
    const earlier = await tx.invoice.findMany({
      where: { correctsInvoiceId: original.id, type: "CREDIT_NOTE", status: { notIn: ["DRAFT", "CANCELLED"] } },
      select: { grossTotalCents: true, taxBreakdownJson: true },
    });
    const creditedBefore = Math.abs(earlier.reduce((sum, c) => sum + c.grossTotalCents, 0));
    // Rundungsbetrag BT-114 des Originals: die Gutschrift, die den Gesamtbetrag ausschoepft, uebernimmt ihn
    // mit Gegenvorzeichen. So schliesst sie die Rechnung exakt (offen 0, keine Scheinerstattung), und
    // Obergrenze, Verrechnung, Rest-Storno und Vorschau rechnen mit denselben Betraegen.
    const preview = computeTaxBreakdown(
      creditLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
      {
        discountPermille: original.documentDiscountPermille,
        discountCents: documentDiscountCents,
        chargePermille: original.documentChargePermille,
        chargeCents: documentChargeCents,
      },
    );
    const previewGross = Math.abs(preview.grossTotalCents);
    // Auch je Steuersatz nicht mehr als berechnet (Rundung: 1 Cent je Gutschrift); sonst liesse sich der Rest der
    // Rechnung weder stornieren noch als Abschlag verrechnen.
    const billed = JSON.parse(original.taxBreakdownJson) as TaxBreakdownEntry[];
    const credited = [...earlier.flatMap((c) => JSON.parse(c.taxBreakdownJson) as TaxBreakdownEntry[]), ...preview.breakdown];
    const exceeded = billed.find((r) => {
      const sum = credited.filter((e) => e.taxRate === r.taxRate && e.taxCategory === r.taxCategory).reduce((n, e) => n - e.netCents, 0);
      return sum > r.netCents + earlier.length + 1;
    });
    if (exceeded) throw new CreditError(`Die Gutschriften übersteigen den Betrag der Rechnung ${original.number} zum Steuersatz ${formatTaxPercent(exceeded.taxRate)}.`);
    const takesRounding = original.roundingCents !== 0 && creditedBefore + previewGross === creditCapCents(original);

    const credit = await tx.invoice.create({
      data: {
        orgId: original.orgId,
        customerId: original.customerId,
        language: original.language,
        type: "CREDIT_NOTE",
        status: "DRAFT",
        taxScheme: original.taxScheme,
        currency: original.currency,
        issueDate: now,
        deliveryDate: original.deliveryDate,
        deliveryStart: original.deliveryStart,
        deliveryEnd: original.deliveryEnd,
        buyerReference: original.buyerReference,
        orderNumber: original.orderNumber,
        subject: original.subject,
        notes,
        correctsInvoiceId: original.id,
        fxOverrideMicros: correctionFxOverride(original, input.fxOverrideRate, (m) => new CreditError(m)),
        // Prozentwerte unveraendert uebernehmen (applyDocumentAdjustments ist vorzeichen-
        // invariant, siehe Ruling Task-1-Review); Festbetraege proportional zum Verhaeltnis
        // Teilgutschrift-/Original-Positionsnetto (Ruling Fix-Runde 1).
        documentDiscountPermille: original.documentDiscountPermille,
        documentDiscountCents,
        documentChargePermille: original.documentChargePermille,
        documentChargeCents,
        documentChargeReason: original.documentChargeReason,
        roundingCents: takesRounding ? -original.roundingCents : 0,
        lines: {
          create: creditLines,
        },
      },
    });

    const finalized = await finalizeWithinTx(tx, credit.id, {
      actor,
      now,
      // Teilgutschrift berichtigt genau die Original-Rechnung: gleicher Empfaenger/Verkaeufer wie dort.
      inheritSnapshotFrom: { sellerSnapshotJson: original.sellerSnapshotJson, buyerSnapshotJson: original.buyerSnapshotJson, contactSnapshotJson: original.contactSnapshotJson },
    });

    // Obergrenze: Σ|bisherige festgeschriebene Gutschriften| + |neue| <= Bemessungsgrundlage
    // des Originals (§ 14c UStG: keine Minderung ohne Grundlage). Bei Verstoss bricht der
    // throw die Transaktion ab -> Nummer und Beleg werden zurueckgerollt.
    const creditGross = Math.abs(finalized.grossTotalCents);
    if (creditGross !== previewGross) throw new CreditError("Gutschriftsbetrag weicht von der Vorberechnung ab; bitte erneut versuchen.");
    const base = creditCapCents(original);
    if (creditedBefore + creditGross > base) {
      const remaining = Math.max(0, base - creditedBefore);
      throw new CreditError(
        `Gutschrift übersteigt den gutschreibbaren Rest der Rechnung ${original.number}: verfügbar ${remaining} Cent, beantragt ${creditGross} Cent (bereits gutgeschrieben ${creditedBefore} Cent).`,
      );
    }

    // Verrechnung: der gutgeschriebene Betrag mindert zuerst den offenen Rest der Rechnung
    // (Zahlung "CREDIT_NOTE"); ein darueber hinausgehender Teil ist zu erstatten.
    // Gutschriftsbetrag inklusive eines uebernommenen Rundungsbetrags (Zahlbetrag der Gutschrift).
    const creditCents = creditAmountCents(finalized);
    const openBefore = openAmountCents(original);
    const offsetCents = Math.min(creditCents, Math.max(openBefore, 0));
    if (offsetCents > 0) {
      // Verrechnung ist keine Zahlung im Sinne der Regeln nach Zahlungseingang: es entstehen bewusst keine Laeufe.
      const offset = await tx.payment.create({
        data: {
          invoiceId: original.id,
          amountCents: offsetCents,
          paidAt: now,
          method: "CREDIT_NOTE",
          reference: finalized.number,
          note: `Verrechnung mit Gutschrift ${finalized.number}`,
        },
        select: { id: true },
      });
      // Buchhaltung (Outbox): die Verrechnungszeile bekommt eine Aufgabe (der Lauf uebergeht sie, CREDIT_OFFSET).
      await enqueuePostingWithinTx(tx, { orgId: original.orgId, origin: "PAYMENT", originId: offset.id, createdBy: actor });
      const payBase = payableBaseCents(original);
      const newPaid = await incrementPaidAmount(tx, original.id, payBase, offsetCents);
      if (newPaid === null) throw new CreditError(`Die Rechnung ${original.number} wurde parallel geändert (Zahlung/Gutschrift); bitte erneut versuchen.`);
      const newStatus = newPaid >= payBase ? "PAID" : "PARTIALLY_PAID";
      await tx.invoice.update({ where: { id: original.id }, data: { status: newStatus } });
      if (newStatus === "PAID") await disablePayLinkWithinTx(tx, original.orgId, original.id, "INVOICE_PAID", actor, now);
      await appendChangeLog(tx, {
        orgId: original.orgId,
        entity: "INVOICE",
        entityId: original.id,
        action: "PAYMENT",
        actor,
        at: now,
        diff: { creditOffsetCents: offsetCents, creditNote: finalized.number, paidAmountCents: newPaid, status: newStatus },
      });
      // Bewusst KEIN Webhook (payment.recorded/invoice.paid): eine Verrechnung ist keine
      // Kundenzahlung; ein angebundener Shop wuerde sie sonst als Zahlungseingang deuten.
    }
    const refundDueCents = creditCents - offsetCents;

    await linkDocuments(tx, { orgId: original.orgId, fromType: "INVOICE", fromId: finalized.id, toType: "INVOICE", toId: original.id, relationType: "CORRECTS" });

    await appendChangeLog(tx, {
      orgId: original.orgId,
      entity: "INVOICE",
      entityId: original.id,
      action: "UPDATE",
      actor,
      at: now,
      diff: { partialCreditNote: finalized.number, grossTotalCents: finalized.grossTotalCents },
    });
    await logActivity(tx, {
      orgId: original.orgId,
      entityType: "INVOICE",
      entityId: original.id,
      type: "CREDIT_NOTE_CREATED",
      actor,
      at: now,
      data: { creditNote: finalized.number },
    });

    return { originalId: original.id, originalNumber: original.number, creditNote: finalized, offsetCents, refundDueCents };
  }));
  if (created.offsetCents > 0) cancelOpenAttemptsAfterCommit(opts.orgId, invoiceId);
  return created;
}
