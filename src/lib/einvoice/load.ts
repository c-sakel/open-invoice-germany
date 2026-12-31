/**
 * Lädt eine Rechnung samt Org/Kunde/Positionen und baut die E-Rechnungs-Daten.
 * Bei Gutschrift/Korrektur wird die Vorgänger-Referenz (BG-3) mit aufgelöst.
 * Phase 5: bei type FINAL zusätzlich der Abzugs-Snapshot (FinalInvoiceDeduction, je
 * Abschlagsrechnung über alle Steuersätze aggregiert); bei PARTIAL/DOWNPAYMENT/FINAL
 * zusätzlich die Nummer/Art der Quelle (Angebot/Auftragsbestätigung/Lieferschein) — NUR
 * fürs PDF ("Bezug zu ..."), nie ins XML.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { openAmountCents } from "@/domain/invoice/amounts";
import { docStrings, resolveDocLanguage } from "@/lib/i18n/doc";
import { toEurCents } from "@/domain/fx/convert";
import { fxStichtag } from "@/domain/fx/pick-rate";
import { rateFor } from "@/domain/fx/rate-for";
import { loadDeductedTaxEurCents } from "@/domain/fx/snapshot";
import { taxBreakdownSchema } from "@/schemas";
import { buildDirectDebitSnapshot } from "@/domain/invoice/direct-debit";
import { documentPayLinkUrl } from "@/domain/online-payment/document-link";
import { DIRECT_DEBIT_CODE } from "./payment-means";
import { buildEInvoiceData, type MapInput } from "./mapper";
import { resolveConsumerDefaultNotice } from "@/domain/invoice/checks";
import { loadDocumentSettings } from "@/domain/document/settings";

const INCLUDE = {
  lines: { orderBy: { position: "asc" as const } },
  org: true,
  customer: true,
  finalDeductions: { orderBy: { issueDate: "asc" as const } },
} as const;

/**
 * Entwurf in Fremdwaehrung: Kurs live per rateFor (Vorschau, nicht festgeschrieben; das Ergebnis
 * wird als `fx.preview` markiert und nie gespeichert — beim Festschreiben friert
 * resolveFxSnapshot den verbindlichen Kurs ein, der von der Vorschau abweichen kann).
 * Kein Kurs oder nicht abbildbar -> kein EUR-Block (die Vorschau darf nicht scheitern).
 * Unlesbares taxBreakdownJson wird protokolliert und ebenfalls ohne EUR-Block behandelt.
 */
async function previewFx(invoice: {
  orgId: string;
  currency: string;
  fxOverrideMicros: number | null;
  deliveryDate: Date | null;
  deliveryEnd?: Date | null;
  issueDate: Date;
  netTotalCents: number;
  taxBreakdownJson: string;
}): Promise<Pick<MapInput, "fxRateMicros" | "fxRateDate" | "fxRateSource" | "taxTotalEurCents" | "netTotalEurCents">> {
  const none = { fxRateMicros: null, fxRateDate: null, fxRateSource: null, taxTotalEurCents: null, netTotalEurCents: null };
  if (invoice.currency === "EUR") return none;
  const stichtag = fxStichtag({ ...invoice, deliveryEnd: invoice.deliveryEnd ?? null });
  const pick =
    invoice.fxOverrideMicros != null
      ? { rateMicros: invoice.fxOverrideMicros, rateDate: stichtag, source: "MANUAL" as const }
      : await rateFor(invoice.orgId, invoice.currency, stichtag, undefined, new Date());
  if (!pick) return none;
  let rawBreakdown: unknown;
  try {
    rawBreakdown = JSON.parse(invoice.taxBreakdownJson);
  } catch {
    console.warn("load: taxBreakdownJson des Entwurfs nicht lesbar (kein JSON), EUR-Vorschau entfaellt");
    return none;
  }
  const breakdown = taxBreakdownSchema.safeParse(rawBreakdown);
  if (!breakdown.success) {
    console.warn("load: taxBreakdownJson des Entwurfs ungueltig, EUR-Vorschau entfaellt");
    return none;
  }
  try {
    return {
      fxRateMicros: pick.rateMicros,
      fxRateDate: pick.rateDate,
      fxRateSource: pick.source,
      taxTotalEurCents: breakdown.data.reduce((sum, b) => sum + toEurCents(b.taxCents, pick.rateMicros), 0),
      netTotalEurCents: toEurCents(invoice.netTotalCents, pick.rateMicros),
    };
  } catch (e) {
    if (e instanceof RangeError) return none;
    throw e;
  }
}

interface AggregatedDeduction {
  downpaymentInvoiceId: string;
  number: string;
  issueDate: Date;
  netCents: number;
  taxCents: number;
  grossCents: number;
  creditNumbers?: string[];
}

/** Aggregiert die (ggf. je Steuersatz mehrfachen) Abzugs-Snapshot-Zeilen einer
 * Abschlagsrechnung zu EINEM Eintrag über alle Steuersätze (netCents/taxCents/grossCents
 * summiert) — Reihenfolge/Werte für BG-3, BT-22-Aufstellung und PDF-Abzugsblock. */
function aggregateDeductions(
  rows: { downpaymentInvoiceId: string; number: string; issueDate: Date; netCents: number; taxCents: number; grossCents: number }[],
): AggregatedDeduction[] {
  const byDownpayment = new Map<string, AggregatedDeduction>();
  for (const row of rows) {
    const existing = byDownpayment.get(row.downpaymentInvoiceId);
    if (existing) {
      existing.netCents += row.netCents;
      existing.taxCents += row.taxCents;
      existing.grossCents += row.grossCents;
    } else {
      byDownpayment.set(row.downpaymentInvoiceId, {
        downpaymentInvoiceId: row.downpaymentInvoiceId,
        number: row.number,
        issueDate: row.issueDate,
        netCents: row.netCents,
        taxCents: row.taxCents,
        grossCents: row.grossCents,
      });
    }
  }
  return [...byDownpayment.values()].sort((a, b) => a.issueDate.getTime() - b.issueDate.getTime() || a.number.localeCompare(b.number));
}

/**
 * Abzuege einer Schlussrechnung mit den Gutschriften, um die ein Abschlag darin gemindert ist. Der Abzugs-Snapshot
 * bleibt massgeblich: genannt werden Gutschriften nur, wenn sie den Unterschied zum Abschlagsbetrag erklaeren
 * (aeltere Schlussrechnungen haben den vollen Abschlag abgezogen).
 */
async function deductionsWithCredits(orgId: string, rows: Parameters<typeof aggregateDeductions>[0]): Promise<AggregatedDeduction[]> {
  const deductions = aggregateDeductions(rows);
  const ids = deductions.map((d) => d.downpaymentInvoiceId);
  const [originals, credits] = await Promise.all([
    dbInternal.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, grossTotalCents: true } }),
    dbInternal.invoice.findMany({
      where: { orgId, type: "CREDIT_NOTE", correctsInvoiceId: { in: ids }, status: { notIn: ["DRAFT", "CANCELLED"] } },
      select: { number: true, correctsInvoiceId: true, grossTotalCents: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return deductions.map((d) => {
    const own = credits.filter((c) => c.correctsInvoiceId === d.downpaymentInvoiceId);
    const original = originals.find((o) => o.id === d.downpaymentInvoiceId)?.grossTotalCents ?? d.grossCents;
    const remaining = original + own.reduce((s, c) => s + c.grossTotalCents, 0);
    const explained = Math.abs(d.grossCents - remaining) < Math.abs(d.grossCents - original);
    return explained ? { ...d, creditNumbers: own.map((c) => c.number as string) } : d;
  });
}

/**
 * Entwurfsvorschau bei Lastschrift (Methode 59) oder Methode mit eigener IBAN (keine Gutschrift):
 * Zahlungsmethoden- und Lastschrift-Snapshot live bauen (rein, nichts speichern), damit die Vorschau
 * dem spaeteren Beleg entspricht. Andere Methoden bleiben unveraendert.
 */
async function previewPaymentMethod(invoice: {
  orgId: string;
  type: string;
  paymentMethodId: string | null;
  org: { sepaCreditorId: string | null };
  customer: Parameters<typeof buildDirectDebitSnapshot>[1];
}): Promise<{ paymentMethodSnapshotJson: string; directDebitSnapshotJson: string | null } | null> {
  if (invoice.type === "CREDIT_NOTE" || !invoice.paymentMethodId) return null;
  const pm = await dbInternal.paymentMethod.findFirst({
    where: { id: invoice.paymentMethodId, orgId: invoice.orgId },
    select: { code: true, name: true, invoiceText: true, untdidCode: true, bankIban: true, bankBic: true, bankName: true },
  });
  if (!pm || (pm.untdidCode !== DIRECT_DEBIT_CODE && !pm.bankIban)) return null;
  if (pm.untdidCode !== DIRECT_DEBIT_CODE) return { paymentMethodSnapshotJson: JSON.stringify(pm), directDebitSnapshotJson: null };
  const snap = buildDirectDebitSnapshot(invoice.org, invoice.customer);
  return { paymentMethodSnapshotJson: JSON.stringify(pm), directDebitSnapshotJson: snap ? JSON.stringify(snap) : null };
}

export async function loadEInvoiceData(invoiceId: string, orgId?: string) {
  const invoice = orgId
    ? await dbInternal.invoice.findFirst({ where: { id: invoiceId, orgId }, include: INCLUDE })
    : await dbInternal.invoice.findUnique({ where: { id: invoiceId }, include: INCLUDE });
  if (!invoice) return null;
  return { invoice, data: await buildLoadedEInvoiceData(invoice) };
}

type LoadedInvoice = Prisma.InvoiceGetPayload<{ include: { org: true; customer: true } }>;

/** Rechnung, wie sie `buildLoadedEInvoiceData` braucht: gespeichert oder nur im Editor vorbereitet. */
export type EInvoiceSource = MapInput &
  Pick<
    LoadedInvoice,
    | "id" | "orgId" | "status" | "org" | "customer" | "sourceType" | "sourceId" | "correctsInvoiceId" | "paymentMethodId"
    | "fxOverrideMicros" | "fxRateMicros" | "payableCents" | "consumerDefaultNotice" | "paymentMethodSnapshotJson"
  > & {
    finalDeductions: Parameters<typeof aggregateDeductions>[0];
  };

/**
 * E-Rechnungs-/PDF-Daten einer Rechnung samt Kurs, Zahlungsmethode, Quellbezug und Hinweisen. Liest nur.
 * Gemeinsam fuer gespeicherte Rechnungen und fuer die Vorschau eines ungespeicherten Entwurfs
 * (`src/domain/settings/preview-draft.ts`, `id` leer).
 */
export async function buildLoadedEInvoiceData(invoice: EInvoiceSource) {
  const lang = resolveDocLanguage(invoice.language);
  const sourceLabels = docStrings(lang).sourceLabels;
  let sourceNumber: string | null = null;
  let sourceLabel: string | null = null;
  if (invoice.sourceType === "QUOTE" && invoice.sourceId) {
    const quote = await dbInternal.quote.findUnique({ where: { id: invoice.sourceId }, select: { number: true, kind: true } });
    if (quote) {
      sourceNumber = quote.number;
      sourceLabel = (sourceLabels as Record<string, string>)[quote.kind] ?? sourceLabels.ANGEBOT;
    }
  } else if (invoice.sourceType === "DELIVERY_NOTE" && invoice.sourceId) {
    const deliveryNote = await dbInternal.deliveryNote.findUnique({ where: { id: invoice.sourceId }, select: { number: true } });
    if (deliveryNote) {
      sourceNumber = deliveryNote.number;
      sourceLabel = sourceLabels.DELIVERY_NOTE;
    }
  }

  // BT-113 nennt nur echte Zahlungen: Verrechnungen mit Teilgutschriften (method CREDIT_NOTE)
  // stehen schon als eigene Gutschriftsbelege und duerfen den Zahlbetrag des Originals nicht senken.
  const offsets = await dbInternal.payment.aggregate({
    where: { invoiceId: invoice.id, method: "CREDIT_NOTE" },
    _sum: { amountCents: true },
  });
  // Nur Entwuerfe rechnen live; festgeschriebene Belege tragen den eingefrorenen Snapshot.
  const draftFx = invoice.status === "DRAFT" && invoice.fxRateMicros == null ? await previewFx(invoice) : null;
  // Entwurf mit Lastschrift oder eigenem Konto: Snapshot live bauen (rein, nichts speichern), damit die Vorschau dem
  // spaeteren Beleg entspricht. Festgeschriebene Belege lesen unveraendert nur ihren Snapshot.
  const livePaymentMethod =
    invoice.status === "DRAFT" && invoice.paymentMethodSnapshotJson == null ? await previewPaymentMethod(invoice) : null;
  const payLinkUrl = await documentPayLinkUrl(invoice.orgId, invoice, openAmountCents(invoice));
  // § 286 Abs. 3 BGB: festgeschrieben nur der eingefrorene Wert; Entwurf Vorgabe oder Kundentyp + Einstellung.
  const consumerDefaultNotice = resolveConsumerDefaultNotice({
    status: invoice.status,
    type: invoice.type,
    stored: invoice.consumerDefaultNotice,
    customerType: invoice.customer.type,
    settingEnabled:
      invoice.status === "DRAFT" && invoice.consumerDefaultNotice === null
        ? (await loadDocumentSettings(invoice.orgId)).consumerDefaultNotice
        : false,
  });
  const data = buildEInvoiceData({
    ...invoice,
    consumerDefaultNotice,
    ...draftFx,
    payLinkUrl,
    ...(livePaymentMethod ?? {}),
    paidAmountCents: invoice.paidAmountCents - (offsets._sum.amountCents ?? 0),
    deductions: invoice.type === "FINAL" ? await deductionsWithCredits(invoice.orgId, invoice.finalDeductions) : undefined,
    sourceNumber,
    sourceLabel,
  });
  // Phase 7 (§37) — offener Betrag zum Renderzeitpunkt fürs GiroCode-Layout (Ruling:
  // openAmountCents(invoice) = payableBaseCents(invoice) - paidAmountCents, NICHT das
  // XML-BT-115 payableCents). Fix-Runde 1 (Koordinator): bestehende Domain-Funktion
  // wiederverwenden statt sie hier erneut abzuleiten.
  data.giroAmountCents = openAmountCents(invoice);
  if (draftFx && data.fx) data.fx.preview = true;
  if (data.fx && invoice.type === "FINAL" && !draftFx) data.fx.deductedTaxEurCents = await loadDeductedTaxEurCents(dbInternal, invoice.id);

  if (invoice.correctsInvoiceId) {
    const original = await dbInternal.invoice.findUnique({
      where: { id: invoice.correctsInvoiceId },
      select: { number: true, issueDate: true, reversedByInvoiceId: true },
    });
    if (original) {
      data.precedingInvoiceNumber = original.number;
      data.precedingInvoiceDate = original.issueDate;
      // Phase 12b: ein CREDIT_NOTE entsteht auf zwei Wegen (cancel.ts = Vollstorno,
      // credit.ts = Teilgutschrift) — beide setzen correctsInvoiceId. Unterscheidbar
      // allein ueber den Rueckverweis: nur der Vollstorno setzt
      // Invoice.reversedByInvoiceId (cancel.ts:229).
      if (invoice.type === "CREDIT_NOTE") {
        data.creditNoteKind = original.reversedByInvoiceId === invoice.id ? "STORNO" : "KORREKTUR";
      }
    }
  }

  return data;
}
