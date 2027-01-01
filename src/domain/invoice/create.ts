/**
 * Erstellt eine Rechnung als Entwurf (DRAFT). Berechnet Positions-Netto und
 * Steueraufschlüsselung, schreibt einen CREATE-Audit-Eintrag.
 *
 * `createDraftInvoiceWithinTx` laeuft in einer vom Aufrufer uebergebenen Transaktion
 * (Muster: finalizeWithinTx in ./finalize.ts) — genutzt vom Rechnungs-Duplikat
 * (src/domain/document/duplicate.ts), damit Erstellung, Relation und ChangeLog
 * atomar bleiben (Lastenheft 50).
 */
import { berlinDayPlus } from "@/lib/berlin-time";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { computeLineNet } from "@/lib/pricing/line";
import { computeTaxBreakdown } from "@/lib/tax";
import { appendChangeLog } from "@/domain/audit";
import { assertOverrideAllowed } from "@/domain/fx/correction";
import { logActivity } from "@/domain/activity/log";
import { normalizeLines } from "@/domain/document/lines";
import { resolveLineOssCategories } from "@/domain/product/oss-snapshot";
import { loadDocumentSettings } from "@/domain/document/settings";
import { pickTextTemplate } from "@/domain/text-template/pick";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { assertAssignable } from "@/domain/cost-center/manage";
import { assertProjectAssignable } from "@/domain/project/manage";
import { NotFoundError } from "@/domain/errors";
import { normalizeCardFields } from "./direct-debit";
import { draftPayableCents, roundingAllowedFor } from "./amounts";
import { grossRoundingCents } from "@/domain/document/price-input";
import type { CreateInvoiceInput } from "@/schemas";


export interface CreateOptions {
  actor?: string;
  now?: Date;
  // Phase 12c: Saetze eines Quellbelegs (Duplikat/Konvertierung/Teil-/Abschlags-/
  // Schlussrechnung) — gelten als zusaetzlich erlaubt (GoBD, kein Bypass, siehe
  // src/domain/settings/tax-rates.ts).
  inheritedTaxRates?: readonly number[];
  /** Projekt des Quellbelegs oder der Zeiten: gilt auch, wenn es schon abgeschlossen ist. */
  inheritedProjectId?: string | null;
  // Phase 14a, Task 1 (R1-R5): interne Verknuepfung zu einem Abo-Lauf. Bewusst NICHT Teil
  // von createInvoiceSchema — nur src/domain/recurring/run.ts setzt dieses Feld, kein
  // Bypass ueber Formular/REST/MCP moeglich.
  recurringInvoiceId?: string;
  /**
   * Brutto-Eingabe (REST/MCP, `resolvePriceInput`): Zielbetrag brutto. Die Differenz zum berechneten
   * Gesamtbetrag (max. 1 Cent je Steuersatz) wird als Rundungsbetrag BT-114 gespeichert, sodass der
   * Zahlbetrag BT-115 dem Ziel entspricht. Bewusst nicht Teil von createInvoiceSchema.
   */
  grossTargetCents?: number;
  // Herkunft je Position (Sammelrechnung): gleiche Laenge und Reihenfolge wie input.lines, intern.
  lineRecurringIds?: readonly (string | null)[];
  // Phase 14a, Task 1 (Fix-Welle 1, must): zusaetzlicher Kontext (z. B. { recurring, period })
  // fuer den ChangeLog-Diff UND den ActivityLog-Eintrag (data) DIESES CREATE-Eintrags —
  // verhindert je einen zweiten Eintrag je erzeugter Rechnung, der Abo-Lauf muesste sonst
  // selbst appendChangeLog/logActivity aufrufen (Belegverlauf zeigte "Rechnung erstellt"
  // vorher doppelt).
  changeLogExtra?: Record<string, unknown>;
}

/** Kundenvorgaben, die in einen neuen Entwurf einfliessen. */
export interface DraftCustomerDefaults {
  id: string;
  defaultPaymentMethodId: string | null;
  defaultPaymentTermsDays: number | null;
  defaultCurrency: string | null;
  defaultDiscountPermille: number | null;
  orderReference: string | null;
  paymentTermsText: string | null;
  language: string | null;
}

/**
 * Loest Vorgaben auf und rechnet Positionen und Summen eines Entwurfs. Liest nur und schreibt nichts:
 * Anlage (`createDraftInvoiceWithinTx`) und Editor-Vorschau (`src/domain/settings/preview-draft.ts`)
 * nutzen dieselbe Funktion, damit die Vorschau nie anders rechnet als der Beleg.
 * `customer` gibt nur die Vorschau an, solange im Formular noch kein Kunde gewaehlt ist.
 */
export async function prepareDraftInvoice(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: CreateInvoiceInput,
  opts: CreateOptions & { customer?: DraftCustomerDefaults } = {},
) {
  const now = opts.now ?? new Date();

  // normalizeLines vergibt Positionsnummern und erzwingt defensiv, dass Nicht-ITEM-Zeilen
  // (HEADING/TEXT/SUBTOTAL) keine Betraege tragen (Lastenheft §8) — Zod erzwingt das bereits
  // am Boundary, dies ist die zweite Verteidigungslinie fuer Aufrufer ohne Zod-Lauf.
  if (opts.lineRecurringIds && opts.lineRecurringIds.length !== input.lines.length) {
    throw new Error("lineRecurringIds muss genau eine Angabe je Position enthalten.");
  }
  const normalized = normalizeLines(input.lines);
  await assertAllowedTaxRates(tx, orgId, ratesOfLines(normalized), { existing: opts.inheritedTaxRates });
  // Phase 16e: OSS-Kategorie als Snapshot (explizit > Produkt der Org > null); nur ITEM-Zeilen.
  const ossCategories = await resolveLineOssCategories(tx, orgId, normalized);
  const lines = normalized.map((line, i) => ({
    position: line.position,
    lineType: line.lineType,
    productId: line.productId,
    description: line.description,
    descriptionLong: line.descriptionLong,
    articleNumber: line.articleNumber,
    quantityMilli: line.quantityMilli,
    unit: line.unit,
    unitNetPriceCents: line.unitNetPriceCents,
    unitNetPriceMilliCents: line.unitNetPriceMilliCents ?? null,
    servicePeriodStart: line.servicePeriodStart ?? null,
    servicePeriodEnd: line.servicePeriodEnd ?? null,
    taxRate: line.taxRate,
    taxCategory: line.taxCategory,
    discountPermille: line.discountPermille,
    discountCents: line.discountCents,
    ossCategory: line.lineType === "ITEM" ? ossCategories[i] : null,
    recurringInvoiceId: opts.lineRecurringIds?.[i] ?? null,
    // Nicht-ITEM-Zeilen tragen quantityMilli=0/unitNetPriceCents=0 -> lineNetCents ohnehin 0;
    // computeLineNet trotzdem nur fuer ITEM aufrufen (gleiche Regel wie bei der
    // Summenbildung unten, §8: Nicht-ITEM nie in Berechnung).
    lineNetCents: line.lineType === "ITEM" ? computeLineNet(line).lineNetCents : 0,
  }));

  // Nicht-ITEM-Zeilen (HEADING/TEXT/SUBTOTAL) gehen nie in Summen/Steuerberechnung ein.
  const itemLines = lines.filter((l) => l.lineType === "ITEM");

  // Kunde muss zur Organisation gehören (kein Cross-Tenant-Bezug).
  const customer = opts.customer ?? await tx.customer.findFirst({
    where: { id: input.customerId, orgId },
    select: {
      id: true,
      defaultPaymentMethodId: true,
      defaultPaymentTermsDays: true,
      // Phase 8a (§28): Kundenvorgaben-Prioritaetskette (Eingabe > Kunde > Settings/
      // TextTemplate > Systemdefault) — siehe Kommentare unten je Feld.
      defaultCurrency: true,
      defaultDiscountPermille: true,
      orderReference: true,
      paymentTermsText: true,
      language: true,
    },
  });
  // NotFoundError statt generischem Error (Review-Fund Task 6, Phase 13d): REST/MCP
  // mappen NotFoundError bereits auf 404 (src/api/errors.ts) — ein einfacher `Error`
  // fiel bisher auf 500 durch, sichtbar u. a. ueber applyTemplate (ungueltiger Kunde
  // im Vorlagen-Payload/`customerId`-Override).
  if (!customer) throw new NotFoundError("Kunde nicht gefunden.");

  const settings = await loadDocumentSettings(orgId, tx);
  // Waehrung (§28): Eingabe > Customer.defaultCurrency > DocumentSettings.defaultCurrency
  // (selbstheilend geladen, Default darin bereits "EUR") > "EUR".
  const currency = input.currency ?? customer.defaultCurrency ?? settings.defaultCurrency ?? "EUR";
  assertOverrideAllowed(currency, input.fxOverrideRate);

  // Fehlt die Zahlungsmethode, greift zuerst die Standard-Zahlungsmethode des Kunden
  // (Selbstheilung), danach die Org-weite Standard-Zahlungsmethode aus den Einstellungen
  // (Phase 7, `defaultPaymentMethodId`).
  const paymentMethodId = input.paymentMethodId ?? customer.defaultPaymentMethodId ?? settings.defaultPaymentMethodId ?? undefined;
  let method: { id: string; paymentTermsDays: number | null; untdidCode: string } | null = null;
  if (paymentMethodId) {
    method = await tx.paymentMethod.findFirst({ where: { id: paymentMethodId, orgId }, select: { id: true, paymentTermsDays: true, untdidCode: true } });
    if (!method) throw new NotFoundError("Zahlungsmethode nicht gefunden.");
  }

  const issueDate = input.issueDate ?? now;
  // Faelligkeit (Phase 7, §33; S1 Fix-Welle): explizite Eingabe schlaegt alles; sonst
  // Customer.defaultPaymentTermsDays (der Kunde ist die spezifischste Zusage — z.B. ein
  // vertraglich vereinbartes 30-Tage-Ziel), danach die Zahlungsfrist der Zahlungsmethode,
  // danach DocumentSettings.invoiceDueDays, danach 14 Tage. Faelligkeit liegt
  // konstruktionsbedingt nie vor dem Rechnungsdatum, da sie stets als issueDate + Tage
  // berechnet wird.
  const paymentTermsDays = customer.defaultPaymentTermsDays ?? method?.paymentTermsDays ?? settings.invoiceDueDays ?? 14;
  const dueDate = input.dueDate ?? berlinDayPlus(issueDate, paymentTermsDays);

  // autoDeliveryDate (Phase 7, §33): fehlt jedes der drei Leistungsdatum-Felder, wird das
  // Rechnungsdatum als Leistungsdatum uebernommen, wenn die Einstellung aktiv ist.
  const hasDeliveryInfo = input.deliveryDate != null || input.deliveryStart != null || input.deliveryEnd != null;
  const deliveryDate = hasDeliveryInfo ? input.deliveryDate : settings.autoDeliveryDate ? issueDate : input.deliveryDate;

  // Kopffelder (Phase 4b) — org- UND kundengeprueft (Fix-Runde 1): Ansprechpartner/
  // Rechnungs-/Lieferadresse muessen zur Organisation UND zum ausgewaehlten Kunden
  // gehoeren, sonst koennte ein fremder Ansprechpartner/eine fremde Adresse (anderer
  // Kunde derselben Org) unbemerkt an die Rechnung gehaengt werden.
  //
  // Phase 8a (§29/§30): fehlt die Angabe komplett (`undefined`, nicht explizit `null`),
  // greift die Default-Adresse/der Default-Ansprechpartner des Kunden (Prioritaetskette
  // Eingabe > Default). Explizites `null` (Formular geleert) uebernimmt bewusst KEINEN
  // Default — der Nutzer hat die Auswahl aktiv entfernt.
  let contactPersonId = input.contactPersonId;
  if (contactPersonId) {
    const contact = await tx.contactPerson.findFirst({ where: { id: contactPersonId, orgId, customerId: input.customerId }, select: { id: true } });
    if (!contact) throw new Error("Ansprechpartner nicht gefunden.");
  } else if (contactPersonId === undefined) {
    const defaultContact = await tx.contactPerson.findFirst({ where: { orgId, customerId: input.customerId, isDefault: true }, select: { id: true } });
    contactPersonId = defaultContact?.id ?? null;
  }
  let billingAddressId = input.billingAddressId;
  if (billingAddressId) {
    const address = await tx.customerAddress.findFirst({ where: { id: billingAddressId, orgId, customerId: input.customerId }, select: { id: true } });
    if (!address) throw new Error("Rechnungsadresse nicht gefunden.");
  } else if (billingAddressId === undefined) {
    const defaultAddress = await tx.customerAddress.findFirst({ where: { orgId, customerId: input.customerId, type: "BILLING", isDefault: true }, select: { id: true } });
    billingAddressId = defaultAddress?.id ?? null;
  }
  let shippingAddressId = input.shippingAddressId;
  if (shippingAddressId) {
    const address = await tx.customerAddress.findFirst({ where: { id: shippingAddressId, orgId, customerId: input.customerId }, select: { id: true } });
    if (!address) throw new Error("Lieferadresse nicht gefunden.");
  } else if (shippingAddressId === undefined) {
    const defaultAddress = await tx.customerAddress.findFirst({ where: { orgId, customerId: input.customerId, type: "SHIPPING", isDefault: true }, select: { id: true } });
    shippingAddressId = defaultAddress?.id ?? null;
  }

  // Rabatt (§28): Eingabe > Customer.defaultDiscountPermille — nur wenn BEIDE
  // Rabattfelder am Beleg fehlen (Task-2-Facts). Ein expliziter Wert (auch 0) gewinnt
  // immer gegen die Kundenvorgabe.
  const hasExplicitDiscount = input.documentDiscountPermille !== undefined || input.documentDiscountCents !== undefined;
  const documentDiscountPermille = hasExplicitDiscount ? (input.documentDiscountPermille ?? 0) : (customer.defaultDiscountPermille ?? 0);
  const documentDiscountCents = hasExplicitDiscount ? (input.documentDiscountCents ?? 0) : 0;

  if (input.costCenterId) await assertAssignable(tx, orgId, input.costCenterId);
  if (input.projectId && input.projectId !== opts.inheritedProjectId) await assertProjectAssignable(tx, orgId, input.projectId);

  // Bestellreferenz (§28): Eingabe > Customer.orderReference (BT-13).
  const orderNumber = input.orderNumber ?? customer.orderReference ?? undefined;

  // Texte (§28): Eingabe > Kunden-Text (nur Zahlungsbedingungen — Invoice kennt kein
  // eigenes Kopf-/Fusstext-Kundenfeld) > TextTemplate. createDraftInvoiceWithinTx wandte
  // bislang GAR KEINE Textvorlage an (anders als createBusinessDocumentWithinTx) — mit
  // Phase 8a nachgezogen.
  // Belegsprache (Phase 16b): Eingabe > Kundensprache; Snapshot am Beleg, spaetere
  // Aenderungen der Kundensprache wirken nie auf bestehende Belege.
  const language = input.language ?? resolveDocLanguage(customer.language);
  const headerText = input.headerText ?? (await pickTextTemplate(tx, orgId, "INVOICE", "HEAD", language)) ?? undefined;
  const footerText = input.footerText ?? (await pickTextTemplate(tx, orgId, "INVOICE", "FOOT", language)) ?? undefined;
  const paymentTerms = input.paymentTerms ?? customer.paymentTermsText ?? (await pickTextTemplate(tx, orgId, "INVOICE", "TERMS_PAYMENT", language)) ?? undefined;

  const totals = computeTaxBreakdown(
    itemLines.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
    {
      discountPermille: documentDiscountPermille,
      discountCents: documentDiscountCents,
      chargePermille: input.documentChargePermille,
      chargeCents: input.documentChargeCents,
    },
  );
  // Rundungsbetrag BT-114 nur bei Brutto-Eingabe (Ziel minus berechneter Gesamtbetrag), sonst 0.
  // Rundungsbetrag BT-114 nur fuer normale Rechnungen (`roundingAllowedFor`); sonst bleibt die Abweichung ausgewiesen.
  const roundingCents = opts.grossTargetCents !== undefined && roundingAllowedFor(input.type) ? grossRoundingCents(opts.grossTargetCents, totals) : 0;

  // Phase 18e: Kartenfelder nur bei Kartenmethode (48/54/55), sonst null (REST/MCP/UI gleich).
  const card = normalizeCardFields(method?.untdidCode, input);

  const data = {
    orgId,
    customerId: input.customerId,
    language,
    type: input.type,
    taxScheme: input.taxScheme,
    currency,
    issueDate,
    deliveryDate,
    deliveryStart: input.deliveryStart,
    deliveryEnd: input.deliveryEnd,
    dueDate,
    buyerReference: input.buyerReference,
    subject: input.subject,
    orderNumber,
    internalReference: input.internalReference,
    costCenterId: input.costCenterId ?? null,
    projectId: input.projectId ?? null,
    contactPersonId,
    billingAddressId,
    shippingAddressId,
    notes: input.notes,
    paymentTerms,
    internalNotes: input.internalNotes,
    // § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 S. 5 UStG — Aufbewahrungshinweis (Phase 12b, Task 5).
    consumerRetentionHint: input.consumerRetentionHint ?? false,
    // § 286 Abs. 3 BGB: nur eine ausdrueckliche Vorgabe speichern, sonst automatisch (NULL).
    consumerDefaultNotice: input.consumerDefaultNotice ?? null,
    // Phase 16b: manueller Kurs je Beleg (Quelle MANUAL beim Festschreiben).
    fxOverrideMicros: input.fxOverrideRate ?? null,
    headerText,
    footerText,
    documentDiscountPermille,
    documentDiscountCents,
    documentChargePermille: input.documentChargePermille,
    documentChargeCents: input.documentChargeCents,
    documentChargeReason: input.documentChargeReason,
    skonto1Permille: input.skonto1Permille,
    skonto1Days: input.skonto1Days,
    skonto2Permille: input.skonto2Permille,
    skonto2Days: input.skonto2Days,
    paymentMethodId,
    ...card,
    recurringInvoiceId: opts.recurringInvoiceId,
    netTotalCents: totals.netTotalCents,
    taxTotalCents: totals.taxTotalCents,
    grossTotalCents: totals.grossTotalCents,
    taxBreakdownJson: JSON.stringify(totals.breakdown),
    roundingCents,
    payableCents: draftPayableCents(input.type, totals.grossTotalCents, roundingCents),
  };
  return { data, lines };
}

export async function createDraftInvoiceWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: CreateInvoiceInput,
  opts: CreateOptions = {},
) {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  const { data, lines } = await prepareDraftInvoice(tx, orgId, input, { ...opts, now });
  const { grossTotalCents, roundingCents } = data;

  const invoice = await tx.invoice.create({
    data: { ...data, lines: { create: lines } },
    include: { lines: { orderBy: { position: "asc" } } },
  });

  await appendChangeLog(tx, {
    orgId,
    entity: "INVOICE",
    entityId: invoice.id,
    action: "CREATE",
    actor,
    at: now,
    diff: { type: input.type, taxScheme: input.taxScheme, grossTotalCents, ...(roundingCents !== 0 ? { roundingCents } : {}), ...(input.fxOverrideRate != null ? { fxOverrideMicros: input.fxOverrideRate } : {}), ...opts.changeLogExtra },
  });
  await logActivity(tx, {
    orgId,
    entityType: "INVOICE",
    entityId: invoice.id,
    type: "CREATED",
    actor,
    at: now,
    ...(opts.changeLogExtra ? { data: opts.changeLogExtra } : {}),
  });

  return invoice;
}

export async function createDraftInvoice(
  orgId: string,
  input: CreateInvoiceInput,
  opts: CreateOptions = {},
) {
  return dbInternal.$transaction((tx) => createDraftInvoiceWithinTx(tx, orgId, input, opts));
}
