/**
 * Live-Vorschau eines ungespeicherten Editor-Entwurfs (Rechnung, Geschaeftsdokument, Lieferschein) als PDF.
 *
 * Schreibt nichts: kein Nummernkreis, kein ChangeLog, kein Aktivitaetseintrag, kein `create`/`update`, und
 * ruft keine fremden Dienste (Fremdwaehrungskurse kommen aus der eigenen Kurstabelle).
 *
 * Rechnet und loest Vorgaben mit denselben Funktionen auf wie der echte Beleg, es gibt keine zweite Logik:
 * - Rechnung: `prepareDraftInvoice` (Anlage) und `buildLoadedEInvoiceData` (PDF/E-Rechnung),
 * - Dokument: `prepareBusinessDocument` (Anlage) und `buildDocEInvoiceData`,
 * - Lieferschein: `buildDeliveryNoteSnapshots` und `buildDeliveryNotePdfData`.
 * Parteien, Ansprechpartner und Zahlungsmethode kommen als Snapshot hinein, wie sie das Festschreiben einfrieren
 * wuerde. Belegnummer immer „ENTWURF", Wasserzeichen „VORSCHAU" auf jeder Seite, `internalNotes` nie im PDF.
 *
 * Neuer Beleg: fehlende Angaben fuellt dieselbe Vorgabenkette wie beim Anlegen. Bestehender Entwurf
 * (`draftId`): ein leeres Feld bleibt leer, wie nach dem Speichern der Aenderung.
 * Ohne Kunden (`customerId` fehlt oder ist leer) steht ein Platzhalter im Empfaengerfeld. Ein Kunde, eine
 * Zahlungsmethode oder ein Entwurf einer anderen Organisation ergibt 404; ein unbekannter Ansprechpartner oder
 * eine unbekannte Adresse gilt als nicht gewaehlt.
 */
import type { Customer, Organization } from "@/generated/prisma/client";
import { docStrings, resolveDocLanguage, type DocLanguage } from "@/lib/i18n/doc";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { pickTextTemplate } from "@/domain/text-template/pick";
import { ratesOfLines } from "@/domain/settings/tax-rates";
import { prepareDraftInvoice } from "@/domain/invoice/create";
import { samePricedLines } from "@/domain/invoice/update";
import { draftPayableCents } from "@/domain/invoice/amounts";
import { buildDirectDebitSnapshot } from "@/domain/invoice/direct-debit";
import { prepareBusinessDocument } from "@/domain/document/create";
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import { buildLoadedEInvoiceData } from "@/lib/einvoice/load";
import { DIRECT_DEBIT_CODE } from "@/lib/einvoice/payment-means";
import { loadDeliveryNoteSource } from "@/domain/delivery-note/source";
import { buildDeliveryNoteSnapshots } from "@/domain/delivery-note/parties";
import { loadDocumentSettings } from "@/domain/document/settings";
import { loadPdfTheme } from "@/domain/settings/theme";
import { invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { buildDeliveryNotePdfData } from "@/lib/pdf/delivery-note-data";
import { renderDeliveryNotePdf } from "@/lib/pdf/delivery-note-pdf";
import type { PdfTheme } from "@/lib/pdf/theme";
import type { LayoutDocType, LayoutId } from "@/lib/pdf/layouts/ids";
import { buildContactSnapshot } from "@/domain/snapshot";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { createInvoiceSchema, createDocumentSchema, createDeliveryNoteSchema } from "@/schemas";

/** Belegarten, die der Editor als Entwurf vorschauen kann. */
export const PREVIEW_KINDS = ["INVOICE", "DOCUMENT", "DELIVERY_NOTE"] as const;
export type PreviewKind = (typeof PREVIEW_KINDS)[number];

/** Body von `POST /api/pdf/preview`; `payload` wird erst hier gegen das Anlage-Schema geparst. */
export interface PreviewBody {
  kind: PreviewKind;
  payload: Record<string, unknown>;
  layoutId?: LayoutId;
  /** Id des bearbeiteten Entwurfs; fehlt bei einem neuen Beleg. */
  draftId?: string;
}

const NO_CUSTOMER_ID = "kein-kunde";

/** Platzhalter, solange im Formular noch kein Kunde gewaehlt ist (nie gespeichert). */
function placeholderCustomer(orgId: string): Customer {
  const now = new Date(0);
  return {
    id: NO_CUSTOMER_ID, orgId, type: "BUSINESS", name: "Kunde noch nicht ausgewählt", contactName: null,
    addressLine1: "Straße und Hausnummer", addressLine2: null, postalCode: "PLZ", city: "Ort", countryCode: "DE",
    deliveryChannel: "EMAIL", email: null, phone: null, vatId: null, vatIdValidatedAt: null, leitwegId: null, peppolId: null,
    peppolScheme: null, legalRegistrationId: null, defaultPaymentTermsDays: null, notes: null, isArchived: false,
    customerNumber: null, createdAt: now, updatedAt: now, onlinePaymentProvider: null, defaultPaymentMethodId: null,
    defaultCurrency: null, defaultDiscountPermille: 0, invoiceEmail: null, invoiceCc: null, quoteEmail: null,
    eInvoicePreferred: false, orderReference: null, deliveryTermsText: null, paymentTermsText: null, language: "de",
    customFieldsJson: null, sepaMandateReference: null, sepaMandateSignedAt: null, sepaDebitIban: null,
    sepaDebitAccountName: null, datevAccount: null, datevCreditorAccount: null,
  };
}

const hasCustomer = (payload: Record<string, unknown>) => payload.customerId !== undefined && payload.customerId !== null && payload.customerId !== "";
const withCustomerId = (payload: Record<string, unknown>) => (hasCustomer(payload) ? payload : { ...payload, customerId: NO_CUSTOMER_ID });

async function loadPreviewCustomer(orgId: string, payload: Record<string, unknown>, customerId: string): Promise<Customer> {
  if (!hasCustomer(payload)) return placeholderCustomer(orgId);
  const customer = await dbInternal.customer.findFirst({ where: { id: customerId, orgId } });
  if (!customer) throw new NotFoundError("Kunde nicht gefunden.");
  return customer;
}

/** Unbekannter oder fremder Ansprechpartner gilt als keiner; `undefined` bleibt (Vorgabe des Kunden greift). */
async function ownContactId(orgId: string, customerId: string, id: string | null | undefined): Promise<string | null | undefined> {
  if (!id) return id === undefined ? undefined : null;
  return (await dbInternal.contactPerson.findFirst({ where: { id, orgId, customerId }, select: { id: true } }))?.id ?? null;
}

async function ownAddressId(orgId: string, customerId: string, id: string | null | undefined): Promise<string | null | undefined> {
  if (!id) return id === undefined ? undefined : null;
  return (await dbInternal.customerAddress.findFirst({ where: { id, orgId, customerId }, select: { id: true } }))?.id ?? null;
}

async function loadPreviewTheme(orgId: string, docType: LayoutDocType, body: PreviewBody, printOptionsJson: string | null, compress: boolean | undefined, lang: DocLanguage): Promise<PdfTheme> {
  const theme = await loadPdfTheme(orgId, printOptionsJson, docType);
  if (body.layoutId) theme.layoutId = body.layoutId;
  theme.watermark = docStrings(lang).system.previewWatermark;
  if (compress === false) theme.compress = false;
  return theme;
}

/** Snapshot der Zahlungsmethode samt Lastschriftdaten wie beim Festschreiben. */
async function paymentSnapshots(orgId: string, type: string, paymentMethodId: string | null | undefined, org: Organization, customer: Customer) {
  const method = paymentMethodId
    ? await dbInternal.paymentMethod.findFirst({
        where: { id: paymentMethodId, orgId },
        select: { code: true, name: true, invoiceText: true, untdidCode: true, bankIban: true, bankBic: true, bankName: true },
      })
    : null;
  if (!method) return { paymentMethodSnapshotJson: null, directDebitSnapshotJson: null };
  const debit = method.untdidCode === DIRECT_DEBIT_CODE && type !== "CREDIT_NOTE" ? buildDirectDebitSnapshot(org, customer) : null;
  return { paymentMethodSnapshotJson: JSON.stringify(method), directDebitSnapshotJson: debit ? JSON.stringify(debit) : null };
}

async function buildInvoicePreview(org: Organization, body: PreviewBody, compress: boolean | undefined): Promise<Buffer> {
  const orgId = org.id;
  const parsed = createInvoiceSchema.parse(withCustomerId(body.payload));
  const customer = await loadPreviewCustomer(orgId, body.payload, parsed.customerId);
  const existing = body.draftId
    ? await dbInternal.invoice.findFirst({
        where: { id: body.draftId, orgId, status: "DRAFT" },
        include: { lines: { orderBy: { position: "asc" } }, finalDeductions: { orderBy: { issueDate: "asc" } } },
      })
    : null;
  if (body.draftId && !existing) throw new NotFoundError("Entwurf nicht gefunden.");

  // Beim Bearbeiten ist ein leeres Feld eine Entscheidung des Nutzers, keine Einladung zur Vorgabe.
  const unset = existing ? null : undefined;
  const input = {
    ...parsed,
    ...(existing
      ? {
          currency: parsed.currency ?? existing.currency,
          language: parsed.language ?? resolveDocLanguage(existing.language),
          issueDate: parsed.issueDate ?? existing.issueDate,
          documentDiscountPermille: parsed.documentDiscountPermille ?? 0,
        }
      : {}),
    contactPersonId: await ownContactId(orgId, customer.id, parsed.contactPersonId ?? unset),
    billingAddressId: await ownAddressId(orgId, customer.id, parsed.billingAddressId ?? unset),
    shippingAddressId: await ownAddressId(orgId, customer.id, parsed.shippingAddressId ?? unset),
  };
  // Ein nicht freigegebener Steuersatz wird beim Speichern gemeldet, die Vorschau zeigt ihn trotzdem.
  const { data, lines } = await prepareDraftInvoice(dbInternal, orgId, input, { customer, inheritedTaxRates: ratesOfLines(parsed.lines) });
  const type = existing?.type ?? data.type;
  const asSaved = existing
    ? {
        dueDate: parsed.dueDate ?? null,
        deliveryDate: parsed.deliveryDate ?? null,
        orderNumber: parsed.orderNumber ?? null,
        headerText: parsed.headerText ?? null,
        footerText: parsed.footerText ?? null,
        paymentTerms: parsed.paymentTerms ?? null,
        paymentMethodId: parsed.paymentMethodId ?? null,
        roundingCents: data.grossTotalCents === existing.grossTotalCents && samePricedLines(lines, existing.lines) ? existing.roundingCents : 0,
      }
    : {};
  const merged = { ...data, ...asSaved, type };

  const contact = merged.contactPersonId
    ? await dbInternal.contactPerson.findFirst({ where: { id: merged.contactPersonId, orgId, customerId: customer.id } })
    : null;
  const inherited = existing?.snapshotSource === "INHERITED" && existing.sellerSnapshotJson && existing.buyerSnapshotJson ? existing : null;
  const language = resolveDocLanguage(merged.language);

  const einvoice = await buildLoadedEInvoiceData({
    ...merged,
    id: existing?.id ?? "",
    status: "DRAFT",
    number: docStrings(language).system.draftNumber,
    org,
    customer,
    lines: lines.map((l) => ({ ...l, id: String(l.position) })),
    deliveryDate: merged.deliveryDate ?? null,
    buyerReference: merged.buyerReference ?? null,
    paymentTerms: merged.paymentTerms ?? null,
    notes: merged.notes ?? null,
    payableCents: draftPayableCents(type, merged.grossTotalCents, merged.roundingCents),
    paidAmountCents: 0,
    prepaidCents: existing?.prepaidCents ?? 0,
    sourceType: existing?.sourceType ?? null,
    sourceId: existing?.sourceId ?? null,
    correctsInvoiceId: existing?.correctsInvoiceId ?? null,
    finalDeductions: existing?.finalDeductions ?? [],
    paymentMethodId: merged.paymentMethodId ?? null,
    fxRateMicros: null,
    ...(await paymentSnapshots(orgId, type, merged.paymentMethodId, org, customer)),
    sellerSnapshotJson: inherited?.sellerSnapshotJson ?? null,
    buyerSnapshotJson:
      inherited?.buyerSnapshotJson ??
      JSON.stringify(await resolveBuyerSnapshot(dbInternal, orgId, customer, merged.contactPersonId, merged.billingAddressId, merged.shippingAddressId)),
    contactSnapshotJson: inherited ? inherited.contactSnapshotJson : contact ? JSON.stringify(buildContactSnapshot(contact)) : null,
  });
  const theme = await loadPreviewTheme(orgId, invoiceTypeToLayoutDocType(type), body, existing?.printOptionsJson ?? null, compress, language);
  return renderInvoicePdf(einvoice, theme);
}

async function buildDocumentPreview(org: Organization, body: PreviewBody, compress: boolean | undefined): Promise<Buffer> {
  const orgId = org.id;
  const parsed = createDocumentSchema.parse(withCustomerId(body.payload));
  const customer = await loadPreviewCustomer(orgId, body.payload, parsed.customerId);
  const existing = body.draftId
    ? await dbInternal.quote.findFirst({
        where: { id: body.draftId, orgId },
        select: { currency: true, language: true, issueDate: true, printOptionsJson: true },
      })
    : null;
  if (body.draftId && !existing) throw new NotFoundError("Dokument nicht gefunden.");

  const unset = existing ? null : undefined;
  const input = {
    ...parsed,
    ...(existing
      ? {
          currency: parsed.currency ?? existing.currency,
          language: parsed.language ?? resolveDocLanguage(existing.language),
          documentDiscountPermille: parsed.documentDiscountPermille ?? 0,
        }
      : {}),
    contactPersonId: await ownContactId(orgId, customer.id, parsed.contactPersonId ?? unset),
    billingAddressId: await ownAddressId(orgId, customer.id, parsed.billingAddressId ?? unset),
  };
  const { data, lines } = await prepareBusinessDocument(dbInternal, orgId, input, { customer, inheritedTaxRates: ratesOfLines(parsed.lines) });
  const merged = {
    ...data,
    ...(existing
      ? {
          issueDate: existing.issueDate,
          validUntil: parsed.validUntil ?? null,
          headerText: parsed.headerText ?? null,
          footerText: parsed.footerText ?? null,
          deliveryTerms: parsed.deliveryTerms ?? null,
          paymentTerms: parsed.paymentTerms ?? null,
          customerReference: parsed.customerReference ?? null,
        }
      : {}),
  };
  const language = resolveDocLanguage(merged.language);
  const doc = buildDocEInvoiceData({
    ...merged,
    number: docStrings(language).system.draftNumber,
    notes: merged.notes ?? null,
    org,
    customer,
    lines,
  });
  const theme = await loadPreviewTheme(orgId, invoiceTypeToLayoutDocType(parsed.kind), body, existing?.printOptionsJson ?? null, compress, language);
  return renderInvoicePdf(doc, theme);
}

async function buildDeliveryNotePreview(org: Organization, body: PreviewBody, compress: boolean | undefined): Promise<Buffer> {
  const orgId = org.id;
  const payload = createDeliveryNoteSchema.parse(withCustomerId(body.payload));
  const customer = await loadPreviewCustomer(orgId, body.payload, payload.customerId);
  const existing = body.draftId
    ? await dbInternal.deliveryNote.findFirst({ where: { id: body.draftId, orgId }, select: { printOptionsJson: true, language: true } })
    : null;
  if (body.draftId && !existing) throw new NotFoundError("Lieferschein nicht gefunden.");
  const lang = payload.language ?? resolveDocLanguage(existing?.language ?? customer.language);

  const defaultOf = <T,>(given: T | null | undefined, load: () => Promise<T | null>) =>
    given === undefined && !existing ? load() : Promise.resolve(given ?? null);
  const contactPersonId = await defaultOf(await ownContactId(orgId, customer.id, payload.contactPersonId), async () =>
    (await dbInternal.contactPerson.findFirst({ where: { orgId, customerId: customer.id, isDefault: true }, select: { id: true } }))?.id ?? null,
  );
  const defaultShipping = await dbInternal.customerAddress.findFirst({ where: { orgId, customerId: customer.id, type: "SHIPPING", isDefault: true } });
  const shippingAddressId = await defaultOf(await ownAddressId(orgId, customer.id, payload.shippingAddressId), async () => defaultShipping?.id ?? null);
  const headerText = await defaultOf(payload.headerText, () => pickTextTemplate(dbInternal, orgId, "DELIVERY_NOTE", "HEAD", lang));
  const footerText = await defaultOf(payload.footerText, () => pickTextTemplate(dbInternal, orgId, "DELIVERY_NOTE", "FOOT", lang));

  // Fehlt ein Anzeige-Schalter, greift die Einstellung der Organisation wie bei `createDeliveryNoteWithinTx`.
  const settings = await loadDocumentSettings(orgId);
  // Der Editor schickt den Quellbezug je Position; alle zeigen auf dieselbe Quelle (assertLineSourcesMatchHead).
  const origin = payload.sourceId ? payload : payload.lines.find((l) => l.sourceId);
  const source = await loadDeliveryNoteSource(orgId, { sourceType: origin?.sourceType ?? null, sourceId: origin?.sourceId ?? null });

  const data = buildDeliveryNotePdfData(
    {
      id: body.draftId ?? "",
      number: docStrings(lang).system.draftNumber,
      language: lang,
      issueDate: new Date(),
      deliveryDate: payload.deliveryDate ?? null,
      shippingDate: payload.shippingDate ?? null,
      showPrices: payload.showPrices ?? settings.dnShowPrices,
      showTax: payload.showTax ?? false,
      showArticleNumber: payload.showArticleNumber ?? settings.dnShowArticleNumber,
      showDescription: payload.showDescription ?? true,
      showDeliveryAddress: payload.showDeliveryAddress ?? settings.dnShowDeliveryAddress,
      headerText,
      footerText,
      notes: payload.notes ?? null,
      ...(await buildDeliveryNoteSnapshots(dbInternal, orgId, customer, contactPersonId, shippingAddressId)),
      lines: payload.lines.map((l, i) => ({
        position: i + 1,
        articleNumber: l.articleNumber ?? null,
        description: l.description,
        quantityMilli: l.quantityMilli,
        unit: l.unit,
        unitNetPriceCents: l.unitNetPriceCents ?? null,
        taxRate: l.taxRate ?? null,
      })),
    },
    org,
    customer,
    source?.number ?? null,
    defaultShipping,
    source?.currency ?? "EUR",
  );
  const theme = await loadPreviewTheme(orgId, "DELIVERY_NOTE", body, existing?.printOptionsJson ?? null, compress, lang);
  return renderDeliveryNotePdf(data, theme);
}

/**
 * Rendert die Vorschau als PDF. `orgId` hat die Route bereits aus der Anmeldung aufgeloest. `compress` ist nur
 * fuer Tests gedacht (`?compress=0` unter NODE_ENV=test), Produktionsaufrufe lassen es weg.
 */
export async function buildDraftPreview(orgId: string, body: PreviewBody, compress?: boolean): Promise<Buffer> {
  const org = await dbInternal.organization.findUnique({ where: { id: orgId } });
  if (!org) throw new NotFoundError("Organisation nicht gefunden.");
  if (body.kind === "DELIVERY_NOTE") return buildDeliveryNotePreview(org, body, compress);
  if (body.kind === "DOCUMENT") return buildDocumentPreview(org, body, compress);
  return buildInvoicePreview(org, body, compress);
}
