/**
 * Storno einer festgeschriebenen Rechnung.
 *
 * GoBD-konform: Das Original bleibt UNVERÄNDERT erhalten. Es wird eine
 * betragsspiegelbildliche Storno-Gutschrift (type=CREDIT_NOTE) mit eigener
 * Nummer aus dem Kreis angelegt und festgeschrieben; das Original erhält den
 * Status CANCELLED und einen Verweis auf die Gutschrift (§ 31 Abs. 5 UStDV).
 */
import { lockRow } from "@/lib/db-lock";
import { dbInternal } from "@/lib/db";
import { grossOf } from "@/lib/tax-rate";
import { rateKey, type CreditedState } from "@/lib/pricing/credit";
import { reconcileNetsForGross } from "@/lib/pricing/partial";
import { appendChangeLog } from "@/domain/audit";
import { withChangeLogRetry, CHAIN_RETRY_ATTEMPTS } from "@/lib/chain-retry";
import { logActivity } from "@/domain/activity/log";
import { linkDocuments } from "@/domain/relations";
import { emitEvent } from "@/domain/webhook/emit";
import { serializeInvoice } from "@/api/serializers/invoice";
import { NotFoundError } from "@/domain/errors";
import { docStrings, resolveDocLanguage } from "@/lib/i18n/doc";
import { finalizeWithinTx, loadFinalizedInvoice } from "./finalize";
import { disablePayLinkWithinTx } from "@/domain/online-payment/pay-link";
import { cancelOpenAttemptsAfterCommit } from "@/domain/online-payment/cancel-open";
import { correctionFxOverride } from "@/domain/fx/correction";
import { creditAmountCents, stornoRefundCents } from "./amounts";
import { downpaymentSettlement, isRoundingCent, loadCredited, lockSettlingFinals, stornoRest } from "./credit-rest";
import { linePriceFields } from "@/domain/document/lines";
import { bookCancelWithinTx } from "@/domain/stock/document";

/** Zeilentypen, die keinen Betrag tragen (§8: HEADING/TEXT/SUBTOTAL nie in Summen/XML). */
const NON_ITEM_LINE_TYPES = new Set(["HEADING", "TEXT", "SUBTOTAL"]);

interface StornoCreateLine {
  position: number;
  lineType: string;
  productId: string | null;
  description: string;
  descriptionLong: string | null;
  articleNumber: string | null;
  quantityMilli: number;
  unit: string;
  unitNetPriceCents: number;
  unitNetPriceMilliCents?: number | null;
  servicePeriodStart?: Date | null;
  servicePeriodEnd?: Date | null;
  taxRate: number;
  taxCategory: string;
  discountPermille: number;
  discountCents: number;
  lineNetCents: number;
  ossCategory?: string | null;
}

/**
 * Storno-Zeilen fuer eine normale (nicht FINAL) Rechnung: betragsspiegelbildliches
 * 1:1-Abbild aller Original-Zeilen (Zeilentyp/Langtext/Artikelnummer erhalten, damit die
 * Struktur der Rechnung im Storno erkennbar bleibt — §8).
 */
function mirrorLines(original: { lines: readonly { position: number; lineType: string; productId: string | null; description: string; descriptionLong: string | null; articleNumber: string | null; quantityMilli: number; unit: string; unitNetPriceCents: number; unitNetPriceMilliCents: number | null; servicePeriodStart: Date | null; servicePeriodEnd: Date | null; taxRate: number; taxCategory: string; discountPermille: number; discountCents: number; lineNetCents: number; ossCategory: string | null }[] }): StornoCreateLine[] {
  return original.lines.map((l) => {
    const isItem = !NON_ITEM_LINE_TYPES.has(l.lineType);
    return {
      position: l.position,
      lineType: l.lineType,
      productId: l.productId,
      description: l.description,
      descriptionLong: l.descriptionLong,
      articleNumber: l.articleNumber,
      quantityMilli: l.quantityMilli,
      unit: l.unit,
      // Phase 18f: Cent- und Milli-Preis gespiegelt, Leistungszeitraum des Originals uebernommen.
      ...(isItem ? linePriceFields(l, -1) : { unitNetPriceCents: 0, unitNetPriceMilliCents: null }),
      servicePeriodStart: isItem ? l.servicePeriodStart : null,
      servicePeriodEnd: isItem ? l.servicePeriodEnd : null,
      taxRate: l.taxRate,
      taxCategory: l.taxCategory,
      discountPermille: l.discountPermille,
      discountCents: l.discountCents,
      lineNetCents: isItem ? -l.lineNetCents : 0,
      // Phase 16e: Kategorie-Snapshot des Originals (Storno zieht in derselben Kategorie ab).
      ossCategory: l.ossCategory,
    };
  });
}

/**
 * Storno-Zeilen als Summenzeilen (Fix-Runde 1, MEDIUM — Ruling Koordinator): GENAU EINE
 * Zeile je Steuersatz/-kategorie, nicht die gespiegelten Gesamtleistungs-Zeilen zzgl.
 * Ausgleichszeilen (das fuehrte bei einem Beleg-Rabatt/-Aufschlag mit mehreren Steuersaetzen
 * zu gemischten Vorzeichen je Bucket und liess `applyDocumentAdjustments` mit einem
 * PricingError abbrechen). Verwendet fuer
 *   - FINAL-Rechnungen (Restbetrag nach Abzug der Abschlaege) und
 *   - Rechnungen mit festgeschriebenen Teilgutschriften (Rest-Storno, nur der noch nicht
 *     gutgeschriebene Teil wird erstattet).
 * Je Satz: net = -(Netto laut `taxBreakdownJson`, also nach Beleg-Rabatt/-Aufschlag, minus Abzug der Abschlaege minus
 * Teilgutschriften), siehe `stornoRest`. Das Storno-Dokument selbst traegt documentDiscount/Charge = 0. Der Zahlbetrag
 * trifft den Rest immer genau: ist er mit ganzzahligem Netto nicht erreichbar (ein Steuersatz: net + round(net * satz)
 * ueberspringt einzelne Bruttowerte, und einen krummen Steuerbetrag verbietet BR-CO-17), gleicht der Aufrufer die
 * uebrigen Cent als Rundungsbetrag (BT-114) aus. Netto und Steuer werden dabei nie ueber den Rest hinaus erstattet.
 */
function summaryStornoLines(rest: ReturnType<typeof stornoRest>["nets"], targetGrossCents: number, description: string, credited: CreditedState, isRestStorno: boolean): StornoCreateLine[] {
  const known = new Set(rest.map((r) => rateKey(r.entry)));
  if (Object.keys(credited.netByKey).some((key) => !known.has(key))) {
    throw new CancelError("Eine Teilgutschrift enthält einen Steuersatz, der in der Rechnung nicht vorkommt — der Restbetrag kann nicht ermittelt werden.");
  }
  const buckets = rest.map(({ entry, netCents }) => ({ taxRate: entry.taxRate, netCents: isRoundingCent(netCents, credited) ? 0 : netCents }));
  if (credited.creditCount > 0 && buckets.some((b) => b.netCents < 0)) {
    throw new CancelError(
      `Die Teilgutschriften übersteigen den Rechnungsbetrag in mindestens einem Steuersatz — ein Storno des Rests ist nicht möglich. Den Rest von ${targetGrossCents} Cent bitte als Teilgutschrift zurücknehmen.`,
    );
  }
  // Zwei unabhaengig gerundete Steuerbetraege addieren sich nicht immer zum Ziel: ein Netto um 1 Cent verschieben,
  // danach senken, bis die Summe nicht mehr ueber dem Ziel liegt.
  const nets = reconcileNetsForGross(buckets, targetGrossCents);
  const grossSum = (): number => nets.reduce((sum, n, i) => sum + grossOf(n, buckets[i].taxRate), 0);
  for (let guard = 0; guard < 20 && grossSum() > targetGrossCents; guard++) {
    const idx = nets.findIndex((n) => n > 0);
    if (idx < 0) break;
    nets[idx] -= 1;
  }

  const lines = rest.map(({ entry }, i) => ({ entry, netCents: nets[i] }));
  // Rest-Storno: vollstaendig gutgeschriebene Saetze entfallen (keine 0-Zeilen im Beleg), ausser es bleibt nur ein
  // Rundungsbetrag.
  const open = isRestStorno ? lines.filter((l) => l.netCents !== 0) : lines;

  return (open.length > 0 ? open : lines.slice(0, 1)).map(({ entry, netCents }, i) => ({
    position: i + 1,
    lineType: "ITEM",
    productId: null,
    description,
    descriptionLong: null,
    articleNumber: null,
    quantityMilli: 1000,
    unit: "C62",
    unitNetPriceCents: netCents === 0 ? 0 : -netCents,
    taxRate: entry.taxRate,
    taxCategory: entry.taxCategory,
    discountPermille: 0,
    discountCents: 0,
    lineNetCents: netCents === 0 ? 0 : -netCents,
  }));
}

export class CancelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CancelError";
  }
}

export interface CancelOptions {
  actor?: string;
  now?: Date;
  /** Pflicht: die Rechnung muss zu dieser Organisation gehoeren (sonst NotFoundError). */
  orgId: string;
  /** Optionaler Stornogrund — landet in den Notizen des Stornobelegs und im ChangeLog-Diff. */
  reason?: string;
  /**
   * Phase 16b: Kurs (Micros) fuer den Storno eines Fremdwaehrungs-Altbelegs OHNE Kurs-Snapshot.
   * Reihenfolge beim Festschreiben: Kurs des Originals > dieser Override > Kurstabelle.
   * Traegt das Original einen Kurs, wird der Override nicht gespeichert (Originalkurs gilt).
   */
  fxOverrideRate?: number;
  /** Phase 18c: Kennung eines Sammel-Stornos — landet in ChangeLog-Diff und ActivityLog-Daten (`batch`). */
  batchId?: string;
}

export async function cancelInvoice(invoiceId: string, opts: CancelOptions) {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  // Kettenkonflikt mit einem parallelen ChangeLog-Schreiber: die ganze Transaktion (Storno-Nummer inklusive)
  // rollt zurueck und wird wiederholt; ist das Original zwischenzeitlich storniert, wird der Erfolgssatz geliefert.
  const cancelled = await withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    // Zeilensperre (17b): Doppel-Storno unter Postgres ausgeschlossen (SQLite: No-op).
    await lockRow(tx, "Invoice", invoiceId, opts.orgId);
    const original = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: { orderBy: { position: "asc" } }, finalDeductions: true },
    });
    if (!original) throw new CancelError("Rechnung nicht gefunden.");
    // Org-Scope (B2): fremde Belege sind "nicht gefunden" (Muster payment.ts).
    if (original.orgId !== opts.orgId) throw new NotFoundError("Rechnung nicht gefunden.");
    if (original.status === "DRAFT") throw new CancelError("Entwürfe werden gelöscht, nicht storniert.");
    if (original.status === "CANCELLED") throw new CancelError("Rechnung ist bereits storniert.");
    if (original.type === "CREDIT_NOTE") throw new CancelError("Eine Gutschrift/Storno kann nicht erneut storniert werden.");
    const fxOverrideMicros = correctionFxOverride(original, opts.fxOverrideRate, (m) => new CancelError(m));

    // B7: Abschlagsrechnung, die in einer nicht stornierten Schlussrechnung verrechnet ist,
    // darf nicht storniert werden (die Schlussrechnung zoege sonst einen stornierten Abschlag ab).
    // Ist die Schlussrechnung selbst schon durch Gutschriften aufgehoben, erstattet das Storno nur noch deren Rest.
    if (original.type === "DOWNPAYMENT") await lockSettlingFinals(tx, original.orgId, original.id);
    const settlement = original.type === "DOWNPAYMENT" ? await downpaymentSettlement(tx, original.id) : null;
    if (settlement?.cancelFinalFirst) {
      throw new CancelError(`Abschlag ist in Schlussrechnung ${settlement.number} verrechnet — zuerst die Schlussrechnung stornieren, danach den Abschlag.`);
    }

    // B6: bereits festgeschriebene Teilgutschriften -> Rest-Storno (nur der noch nicht
    // gutgeschriebene Betrag wird erstattet, Summe aller Gutschriften = Originalbetrag).
    const partialCredits = await tx.invoice.findMany({
      where: { correctsInvoiceId: original.id, type: "CREDIT_NOTE", status: { not: "DRAFT" } },
      select: { number: true },
      orderBy: { createdAt: "asc" },
    });
    const credited = await loadCredited(tx, original.id);

    // Phase 5 (Fix-Runde 1, MEDIUM — Ruling Koordinator): Storno einer Schlussrechnung
    // erstattet nur den tatsaechlich offenen Rest (payableCents), nicht die volle
    // Gesamtleistung — als GENAU EINE Summenzeile je Steuersatz (summaryStornoLines), NICHT
    // als gespiegelte Gesamtleistungs-Zeilen zzgl. separater Ausgleichszeilen. Gleiches gilt
    // fuer den Rest-Storno nach Teilgutschriften. documentDiscount/Charge = 0 auf dem
    // Storno-Dokument, weil die Beleganpassung bereits im taxBreakdownJson eingepreist ist.
    const isFinalStorno = original.type === "FINAL";
    const rest = stornoRest(original, credited, settlement);
    const isRestStorno = partialCredits.length > 0 || rest.reduced;
    const summaryMode = isFinalStorno || isRestStorno;
    const creditNumbers = [...partialCredits.map((c) => c.number), ...(rest.reduced ? (settlement?.creditNumbers ?? []) : [])];

    const texts = docStrings(resolveDocLanguage(original.language)).corrections;
    let stornoLines = mirrorLines(original);
    let roundingCents = -original.roundingCents;
    if (summaryMode) {
      const { targetCents, nets } = rest;
      if (isRestStorno && targetCents <= 0) {
        const how = settlement ? ` Erstattet wurde über die Gutschriften ${creditNumbers.join(", ")} (Schlussrechnung ${settlement.number}).` : isFinalStorno ? " Verrechnete Abschläge lassen sich über den Abschlag oder als Gutschrift zur Schlussrechnung zurücknehmen." : "";
        throw new CancelError(`Rechnung ist bereits vollständig gutgeschrieben.${how}`);
      }
      const description = isFinalStorno ? texts.remainderOfFinal(original.number ?? "", isRestStorno) : texts.remainderAfterCredit(original.number ?? "");
      // Gesamtbetrag ohne Rundungsbetrag (BT-114); der geht getrennt mit Gegenvorzeichen zurueck.
      stornoLines = summaryStornoLines(nets, Math.max(0, targetCents - original.roundingCents), description, credited, isRestStorno);
      roundingCents = stornoLines.reduce((sum, l) => sum + grossOf(-l.lineNetCents, l.taxRate), 0) - targetCents;
    }

    const reason = opts.reason?.trim() || undefined;
    const notes = [
      texts.cancellation(original.number ?? "", isRestStorno ? creditNumbers.join(", ") : null),
      reason ? texts.reason(reason) : null,
      original.notes,
    ];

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
        internalReference: original.internalReference,
        costCenterId: original.costCenterId,
        projectId: original.projectId,
        consumerRetentionHint: original.consumerRetentionHint,
        notes: notes.filter(Boolean).join(" "),
        // B8: ein Storno traegt keine Zahlungsbedingungen des Originals.
        paymentTerms: null,
        correctsInvoiceId: original.id,
        fxOverrideMicros,
        // Phase 5: Verweis auf dieselbe Quelle wie das Original (PARTIAL/DOWNPAYMENT/FINAL) —
        // rein informativ (denormalisierter Schnellzugriff, keine eigene Relation).
        sourceType: original.sourceType,
        sourceId: original.sourceId,
        // Beleg-Rabatt/-Aufschlag: bei FINAL-Storno bewusst 0 (bereits in finalStornoLines
        // eingepreist, siehe dort); sonst unveraendert (positiv) uebernommen —
        // applyDocumentAdjustments ist vorzeichen-invariant und rechnet bei ausschliesslich
        // negativen Zeilen-Buckets auf den negierten (positiven) Betraegen wie im Original
        // (Ruling Task-1-Review).
        documentDiscountPermille: summaryMode ? 0 : original.documentDiscountPermille,
        documentDiscountCents: summaryMode ? 0 : original.documentDiscountCents,
        documentChargePermille: summaryMode ? 0 : original.documentChargePermille,
        documentChargeCents: summaryMode ? 0 : original.documentChargeCents,
        documentChargeReason: summaryMode ? null : original.documentChargeReason,
        // Rundungsbetrag BT-114: Original, Gutschriften und Storno ergeben auch im Zahlbetrag genau 0.
        roundingCents: roundingCents === 0 ? 0 : roundingCents,
        // Betragsspiegelbild: negierte Betraege, damit Original + Storno = 0 ergibt
        // (bei FINAL: Summe = -payableCents, siehe finalStornoLines). Zeilentyp/Langtext/
        // Artikelnummer bei einer normalen Rechnung 1:1 uebernommen (§8: die Struktur bleibt
        // im Storno erkennbar); bei FINAL eine Summenzeile je Steuersatz (siehe oben).
        lines: {
          create: stornoLines,
        },
      },
    });

    const finalizedCredit = await finalizeWithinTx(tx, credit.id, {
      actor,
      now,
      // Storno berichtigt genau das Original: gleicher Empfaenger/Verkaeufer wie dort.
      inheritSnapshotFrom: { sellerSnapshotJson: original.sellerSnapshotJson, buyerSnapshotJson: original.buyerSnapshotJson, contactSnapshotJson: original.contactSnapshotJson },
    });

    const cancelledOriginal = await tx.invoice.update({
      where: { id: original.id },
      data: { status: "CANCELLED", reversedByInvoiceId: finalizedCredit.id },
    });

    await bookCancelWithinTx(tx, { orgId: original.orgId, lineIds: original.lines.map((l) => l.id), creditId: finalizedCredit.id, actor, now });

    // Online-Zahlung: Bezahllink der stornierten Rechnung endgueltig deaktivieren (der Abbruch offener
    // Vorgaenge beim Anbieter erfolgt ausserhalb der Transaktion).
    await disablePayLinkWithinTx(tx, original.orgId, original.id, "INVOICE_CANCELLED", actor, now);

    await linkDocuments(tx, { orgId: original.orgId, fromType: "INVOICE", fromId: finalizedCredit.id, toType: "INVOICE", toId: original.id, relationType: "REVERSES" });
    await linkDocuments(tx, { orgId: original.orgId, fromType: "INVOICE", fromId: finalizedCredit.id, toType: "INVOICE", toId: original.id, relationType: "CORRECTS" });

    await appendChangeLog(tx, {
      orgId: original.orgId,
      entity: "INVOICE",
      entityId: original.id,
      action: "CANCEL",
      actor,
      at: now,
      diff: { status: "CANCELLED", reversedBy: finalizedCredit.number, ...(reason ? { reason } : {}), ...(opts.batchId ? { batch: opts.batchId } : {}) },
    });
    await logActivity(tx, {
      orgId: original.orgId,
      entityType: "INVOICE",
      entityId: original.id,
      type: "CANCELLED",
      actor,
      at: now,
      data: { reversedBy: finalizedCredit.number, ...(reason ? { reason } : {}), ...(opts.batchId ? { batch: opts.batchId } : {}) },
    });

    // Webhook-Outbox (Phase 10, Task 5): "invoice.cancelled" bezieht sich auf das
    // Original (jetzt Status CANCELLED) — die Storno-Gutschrift selbst hat bereits ihr
    // eigenes "invoice.finalized" ausgeloest (finalizeWithinTx oben).
    await emitEvent(tx, {
      orgId: original.orgId,
      type: "invoice.cancelled",
      objectName: "Invoice",
      objectId: original.id,
      data: serializeInvoice({ ...cancelledOriginal, lines: original.lines }, new Set()),
      now,
    });

    // Erstattung: tatsaechlich eingegangenes Geld (ohne Verrechnungen mit Gutschriften und Skonto-Buchungen).
    const payments = await tx.payment.findMany({
      where: { invoiceId: original.id },
      select: { amountCents: true, method: true, isSkonto: true },
    });
    const refundDueCents = stornoRefundCents(payments, creditAmountCents(finalizedCredit), isRestStorno);

    return { originalId: original.id, originalNumber: original.number, creditNote: finalizedCredit, refundDueCents };
  }), {
    attempts: CHAIN_RETRY_ATTEMPTS,
    alreadyDone: async () => {
      const done = await dbInternal.invoice.findUnique({
        where: { id: invoiceId },
        select: { id: true, orgId: true, number: true, status: true, reversedByInvoiceId: true },
      });
      if (!done || done.orgId !== opts.orgId || done.status !== "CANCELLED" || !done.reversedByInvoiceId) return undefined;
      const creditNote = await loadFinalizedInvoice(done.reversedByInvoiceId);
      if (!creditNote) return undefined;
      const payments = await dbInternal.payment.findMany({
        where: { invoiceId: done.id },
        select: { amountCents: true, method: true, isSkonto: true },
      });
      const credits = await dbInternal.invoice.count({
        where: { correctsInvoiceId: done.id, type: "CREDIT_NOTE", status: { not: "DRAFT" }, id: { not: creditNote.id } },
      });
      return { originalId: done.id, originalNumber: done.number, creditNote, refundDueCents: stornoRefundCents(payments, creditAmountCents(creditNote), credits > 0) };
    },
  });
  cancelOpenAttemptsAfterCommit(opts.orgId, invoiceId);
  return cancelled;
}
