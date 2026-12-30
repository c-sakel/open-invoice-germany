/**
 * Erzeugt eine CII-Rechnung (UN/CEFACT Cross Industry Invoice) im EN-16931-
 * Profil — das XML, das ZUGFeRD/Factur-X in ein PDF/A-3 einbettet.
 *
 * Validierung: offizielles EN-16931-CII-Schematron (siehe scripts/validate-erechnung.ts).
 * Gutschriften (CREDIT_NOTE) werden mit positiven Beträgen + TypeCode 381 erzeugt.
 */
import { create } from "xmlbuilder2";
import { berlinDateKey } from "@/lib/berlin-time";
import { parseRichText, plainText } from "@/lib/richtext";
import { deductionsNoteText } from "./deduction-note";
import { exemptionReasonCode, exemptionReasonText, hasNotSubjectToVat } from "./exemption";
import { docStrings } from "@/lib/i18n/doc";
import { fxOf, fxRateNoteText } from "./fx-note";
import { milliCentsToDecimal } from "@/lib/money";
import { normalizeIban } from "@/lib/iban";
import type { EInvoiceData, EInvoiceLine } from "./types";

type XmlNode = ReturnType<typeof create>;

const NS = {
  rsm: "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
  ram: "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
  udt: "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
  qdt: "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
};

function money(cents: number): string {
  return (cents / 100).toFixed(2);
}
function quantity(milli: number): string {
  const v = Math.abs(milli) / 1000;
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
}
function ciiDate(date: Date): string {
  // Berliner Kalendertag, unabhaengig von der Prozess-TZ.
  return berlinDateKey(date).replace(/-/g, "");
}
function typeCode(type: string): string {
  // Phase 5 — UNTDID 1001: Abschlagsrechnung 386, PARTIAL/FINAL bleiben 380.
  if (type === "CREDIT_NOTE") return "381";
  if (type === "CORRECTION") return "384";
  if (type === "DOWNPAYMENT") return "386";
  return "380";
}
// BR-DE-23: PayeePartyCreditorFinancialAccount nur bei Überweisung/Lastschrift.
const ACCOUNT_REQUIRING_CODES = new Set(["58", "30"]); // 59: BG-19 statt BG-17 (BR-DE-25-b)

/** Phase 4b (§8): nur ITEM-Zeilen gehen ins XML — HEADING/TEXT/SUBTOTAL sind reine
 * PDF-Gliederungszeilen. Fehlt lineType (Alt-Fixtures), wird ITEM angenommen. */
function isItemLine(line: EInvoiceLine): boolean {
  return (line.lineType ?? "ITEM") === "ITEM";
}

/** BG-27/BG-20 — SpecifiedTradeAllowanceCharge (ChargeIndicator false = Rabatt). */
function appendAllowanceCharge(
  parent: XmlNode,
  opts: {
    isCharge: boolean;
    amountCents: number;
    baseCents: number;
    reason: string;
    reasonCode?: string;
    calculationPercent?: number;
    categoryTax?: { categoryCode: string; taxRate: number };
  },
): void {
  const ac = parent.ele("ram:SpecifiedTradeAllowanceCharge");
  ac.ele("ram:ChargeIndicator").ele("udt:Indicator").txt(opts.isCharge ? "true" : "false").up().up();
  if (opts.calculationPercent !== undefined) {
    ac.ele("ram:CalculationPercent").txt((opts.calculationPercent / 10).toFixed(2)).up();
  }
  ac.ele("ram:BasisAmount").txt(money(opts.baseCents)).up();
  ac.ele("ram:ActualAmount").txt(money(opts.amountCents)).up();
  if (opts.reasonCode) ac.ele("ram:ReasonCode").txt(opts.reasonCode).up();
  ac.ele("ram:Reason").txt(opts.reason).up();
  if (opts.categoryTax) {
    const cat = ac.ele("ram:CategoryTradeTax");
    cat.ele("ram:TypeCode").txt("VAT").up();
    cat.ele("ram:CategoryCode").txt(opts.categoryTax.categoryCode).up();
    // EN 16931 BR-O-06/-07: Kategorie O traegt keinen Steuersatz.
    if (opts.categoryTax.categoryCode !== "O") cat.ele("ram:RateApplicablePercent").txt(String(opts.categoryTax.taxRate)).up();
    cat.up();
  }
  ac.up();
}

/** BT-34/BT-49: ram:URIUniversalCommunication nach der Anschrift (TradePartyType-Reihenfolge). */
function appendUri(parent: XmlNode, party: EInvoiceData["seller"]) {
  const endpoint =
    party.endpoint !== undefined
      ? party.endpoint
      : (party.electronicAddress ?? party.email)
        ? { scheme: "EM", id: (party.electronicAddress ?? party.email) as string }
        : null;
  if (!endpoint) return;
  parent.ele("ram:URIUniversalCommunication").ele("ram:URIID", { schemeID: endpoint.scheme }).txt(endpoint.id).up().up();
}

/** BG-6 (Verkaeufer) / BG-9 (Kaeufer, nur Name BT-56): TradePartyType verlangt den Kontakt vor der Anschrift. */
function appendContact(parent: XmlNode, contact: { name: string; phone?: string | null; email?: string | null }) {
  const c = parent.ele("ram:DefinedTradeContact");
  c.ele("ram:PersonName").txt(contact.name).up();
  if (contact.phone) c.ele("ram:TelephoneUniversalCommunication").ele("ram:CompleteNumber").txt(contact.phone).up().up();
  if (contact.email) c.ele("ram:EmailURIUniversalCommunication").ele("ram:URIID").txt(contact.email).up().up();
  c.up();
}

function appendAddress(parent: XmlNode, party: EInvoiceData["seller"]) {
  const addr = parent.ele("ram:PostalTradeAddress");
  addr.ele("ram:PostcodeCode").txt(party.postalCode).up();
  addr.ele("ram:LineOne").txt(party.addressLine1).up();
  if (party.addressLine2) addr.ele("ram:LineTwo").txt(party.addressLine2).up();
  addr.ele("ram:CityName").txt(party.city).up();
  addr.ele("ram:CountryID").txt(party.countryCode).up();
  addr.up();
}

export function buildFacturXCII(data: EInvoiceData): string {
  const cur = data.currency;
  const isCredit = data.type === "CREDIT_NOTE";
  const amt = (cents: number) => money(isCredit ? Math.abs(cents) : cents);
  // BT-146: exakter Milli-Preis mit 5 Nachkommastellen (Phase 18f), sonst zweistellig wie bisher.
  const priceText = (l: EInvoiceLine): string =>
    l.unitNetPriceMilliCents != null
      ? milliCentsToDecimal(isCredit ? Math.abs(l.unitNetPriceMilliCents) : l.unitNetPriceMilliCents)
      : amt(l.unitNetPriceCents);
  const fx = fxOf(data);

  const root = create({ version: "1.0", encoding: "UTF-8" }).ele("rsm:CrossIndustryInvoice", {
    "xmlns:rsm": NS.rsm,
    "xmlns:ram": NS.ram,
    "xmlns:udt": NS.udt,
    "xmlns:qdt": NS.qdt,
  });

  // Kontext / Profil
  root
    .ele("rsm:ExchangedDocumentContext")
    .ele("ram:GuidelineSpecifiedDocumentContextParameter")
    .ele("ram:ID")
    .txt("urn:cen.eu:en16931:2017")
    .up()
    .up()
    .up();

  // Kopf
  const doc = root.ele("rsm:ExchangedDocument");
  doc.ele("ram:ID").txt(data.number).up();
  doc.ele("ram:TypeCode").txt(typeCode(data.type)).up();
  doc.ele("ram:IssueDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(data.issueDate)).up().up();
  if (data.notes) doc.ele("ram:IncludedNote").ele("ram:Content").txt(data.notes).up().up();
  // Phase 13b — Betreff als BT-22 (Note) mit Subjektcode BT-21 "AAI" (UNTDID 4451,
  // "General information"). XSD-Reihenfolge innerhalb ram:IncludedNote: ram:ContentCode?,
  // ram:Content*, ram:SubjectCode? — ram:Content steht VOR ram:SubjectCode; eine
  // vertauschte Reihenfolge scheitert bereits an der Schema-, nicht erst an der
  // Schematron-Pruefung.
  // Nachtrag Task 7: leer/nur Whitespace -> keine Note (getrimmt, nicht nur der rohe Wert).
  const subjectTrimmed = data.subject?.trim();
  if (subjectTrimmed) doc.ele("ram:IncludedNote").ele("ram:Content").txt(subjectTrimmed).up().ele("ram:SubjectCode").txt("AAI").up().up();
  // BT-22 (Phase 5) — Abzugsaufstellung der Schlussrechnung als ZUSÄTZLICHES
  // IncludedNote-Element (mehrfach zulässig), ergänzt einen ggf. vorhandenen Hinweis.
  if (data.deductions?.length) doc.ele("ram:IncludedNote").ele("ram:Content").txt(deductionsNoteText(data.deductions, data.language ?? "de")).up().up();
  // § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 Satz 5 UStG — Aufbewahrungshinweis, als ZUSAETZLICHES
  // IncludedNote-Element (mehrfach zulaessig), Phase 12b Task 5.
  if (data.consumerRetentionHint) doc.ele("ram:IncludedNote").ele("ram:Content").txt(docStrings(data.language ?? "de").notes.consumerRetentionHint).up().up();
  // Phase 16b — Umrechnungskurs als BT-22 (zusaetzliche IncludedNote), nur bei Fremdwaehrung.
  if (fx) doc.ele("ram:IncludedNote").ele("ram:Content").txt(fxRateNoteText(data, fx)).up().up();
  doc.up();

  const tx = root.ele("rsm:SupplyChainTradeTransaction");

  // Positionen. Phase 4b (§8): nur ITEM-Zeilen; LineID fortlaufend NEU über die
  // gefilterten ITEMs (nicht die gespeicherte Position, die auch HEADING/TEXT/SUBTOTAL zählt).
  const itemLines = data.lines.filter(isItemLine);
  itemLines.forEach((line, i) => {
    const li = tx.ele("ram:IncludedSupplyChainTradeLineItem");
    li.ele("ram:AssociatedDocumentLineDocument").ele("ram:LineID").txt(String(i + 1)).up().up();
    const product = li.ele("ram:SpecifiedTradeProduct");
    // BT-155 — Artikelnummer. XSD-Reihenfolge: SellerAssignedID VOR Name.
    if (line.articleNumber) product.ele("ram:SellerAssignedID").txt(line.articleNumber).up();
    product.ele("ram:Name").txt(line.description).up();
    // BT-154 — Langtext als Klartext (kein Markdown). XSD-Reihenfolge: Description NACH Name.
    if (line.descriptionLong) {
      const text = plainText(parseRichText(line.descriptionLong));
      if (text) product.ele("ram:Description").txt(text).up();
    }
    product.up();
    li
      .ele("ram:SpecifiedLineTradeAgreement")
      .ele("ram:NetPriceProductTradePrice")
      .ele("ram:ChargeAmount")
      .txt(priceText(line))
      .up()
      .up()
      .up();
    li
      .ele("ram:SpecifiedLineTradeDelivery")
      .ele("ram:BilledQuantity", { unitCode: line.unit })
      .txt(quantity(line.quantityMilli))
      .up()
      .up();
    const ls = li.ele("ram:SpecifiedLineTradeSettlement");
    const ltax = ls.ele("ram:ApplicableTradeTax");
    ltax.ele("ram:TypeCode").txt("VAT").up();
    ltax.ele("ram:CategoryCode").txt(line.taxCategory).up();
    // EN 16931 BR-O-05: Kategorie O traegt keinen Positionssteuersatz (BT-152).
    if (line.taxCategory !== "O") ltax.ele("ram:RateApplicablePercent").txt(String(line.taxRate)).up();
    ltax.up();
    // BG-26 (BT-134/BT-135) — Leistungszeitraum der Position. CII-XSD: nach ApplicableTradeTax,
    // vor SpecifiedTradeAllowanceCharge.
    if (line.servicePeriodStart && line.servicePeriodEnd) {
      const period = ls.ele("ram:BillingSpecifiedPeriod");
      period.ele("ram:StartDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(line.servicePeriodStart)).up().up();
      period.ele("ram:EndDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(line.servicePeriodEnd)).up().up();
      period.up();
    }
    // BG-27 — Zeilenrabatt.
    if (line.discountCents) {
      appendAllowanceCharge(ls, {
        isCharge: false,
        amountCents: Math.abs(line.discountCents),
        baseCents: Math.abs(line.grossLineCents ?? line.lineNetCents),
        reason: docStrings(data.language ?? "de").notes.allowanceReason,
        reasonCode: "95",
        calculationPercent: line.discountPermille,
      });
    }
    ls.ele("ram:SpecifiedTradeSettlementLineMonetarySummation").ele("ram:LineTotalAmount").txt(amt(line.lineNetCents)).up().up();
    ls.up();
    li.up();
  });

  // Parteien (HeaderTradeAgreement)
  const agr = tx.ele("ram:ApplicableHeaderTradeAgreement");
  agr.ele("ram:BuyerReference").txt(data.buyerReference || data.number).up();

  const seller = agr.ele("ram:SellerTradeParty");
  // BT-29 — Verkäuferkennung (ram:ID, unqualifiziert). Phase 12b: BR-CO-26 verlangt BT-29,
  // BT-30 ODER BT-31 — BT-32 (Steuernummer, s.u.) genügt der Kernregel NICHT (nur BR-DE).
  // Ohne USt-IdNr. (Kleinunternehmer) wird daher die Steuernummer zusätzlich als
  // generische Verkäuferkennung ausgewiesen, damit BR-CO-26 erfüllt ist.
  // EN 16931 BR-O-02: bei Kategorie O weder BT-31 noch BT-48 -> Steuernummer als BT-29/BT-32.
  const omitVatIds = hasNotSubjectToVat(data);
  const sellerId = !data.seller.vatId ? data.seller.taxNumber : omitVatIds ? (data.seller.taxNumber ?? data.seller.vatId) : null;
  if (sellerId) {
    seller.ele("ram:ID").txt(sellerId).up();
  }
  seller.ele("ram:Name").txt(data.seller.name).up();
  appendContact(seller, { name: data.seller.contactName ?? data.seller.name, phone: data.seller.phone, email: data.seller.email });
  appendAddress(seller, data.seller);
  appendUri(seller, data.seller);
  if (data.seller.vatId && !omitVatIds) {
    seller.ele("ram:SpecifiedTaxRegistration").ele("ram:ID", { schemeID: "VA" }).txt(data.seller.vatId).up().up();
  }
  if (data.seller.taxNumber) {
    seller.ele("ram:SpecifiedTaxRegistration").ele("ram:ID", { schemeID: "FC" }).txt(data.seller.taxNumber).up().up();
  }
  seller.up();

  const buyer = agr.ele("ram:BuyerTradeParty");
  buyer.ele("ram:Name").txt(data.buyer.name).up();
  // BT-47: SpecifiedLegalOrganization steht nach Name und vor der Anschrift.
  if (data.buyer.legalRegistrationId) {
    buyer.ele("ram:SpecifiedLegalOrganization").ele("ram:ID").txt(data.buyer.legalRegistrationId).up().up();
  }
  if (data.buyer.contactName) appendContact(buyer, { name: data.buyer.contactName });
  appendAddress(buyer, data.buyer);
  appendUri(buyer, data.buyer);
  if (data.buyer.vatId && !omitVatIds) {
    buyer.ele("ram:SpecifiedTaxRegistration").ele("ram:ID", { schemeID: "VA" }).txt(data.buyer.vatId).up().up();
  }
  buyer.up();

  // BT-13 — Bestellnummer des Kunden (Phase 4b). CII-Reihenfolge: nach BuyerTradeParty,
  // vor SpecifiedTradeSettlement/HeaderTradeDelivery.
  if (data.orderNumber) {
    agr.ele("ram:BuyerOrderReferencedDocument").ele("ram:IssuerAssignedID").txt(data.orderNumber).up().up();
  }
  agr.up();

  // Lieferung (BG-13/BG-15). CII-Reihenfolge: ShipToTradeParty VOR ActualDeliverySupplyChainEvent.
  const del = tx.ele("ram:ApplicableHeaderTradeDelivery");
  const deliverTo = data.deliverTo ?? null;
  const deliverToCountry = data.deliverToCountryCode ?? data.buyer.countryCode ?? null;
  if (deliverToCountry) {
    // I2 (Fix-Welle Final-Review): BR-DE-10/BR-DE-11 verlangen PLZ/Ort in
    // ShipToTradeParty/PostalTradeAddress, sobald BG-15 uebermittelt wird — bislang nur in
    // der UBL-Delivery ergaenzt (xrechnung.ts), hier fehlte das Gegenstueck (die CII-Datei
    // war als eigenstaendige XRechnung damit KoSIT-invalid, im EN16931-ZUGFeRD-Profil
    // folgenlos, weil dort nur die EN-Kernregeln pruefen). Ohne eigene Lieferanschrift
    // (Ruling) aus der Kaeuferadresse ergaenzt, identisch zu appendAddress/UBL. XSD-
    // Reihenfolge TradeAddressType: PostcodeCode, ... LineOne, ... CityName, ... CountryID
    // (siehe appendAddress oben).
    // Phase 14a (Task 5): mit eigener Lieferanschrift (deliverTo) zusaetzlich ram:Name
    // (BT-70, aus CustomerAddress.label; TradePartyType-Reihenfolge wie bei Seller-/
    // BuyerTradeParty: Name VOR der Adresse) und ram:LineOne/LineTwo aus dieser Adresse.
    // Ohne deliverTo bleibt der bisherige Fallback auf die Kaeuferadresse OHNE Name/LineOne
    // erhalten (byte-gleich zum Bestand, keine eigene Lieferstrasse erfasst, s. LIMITATIONEN.md).
    const shipTo = del.ele("ram:ShipToTradeParty");
    if (deliverTo?.name) shipTo.ele("ram:Name").txt(deliverTo.name).up();
    const shipToAddr = shipTo.ele("ram:PostalTradeAddress");
    shipToAddr.ele("ram:PostcodeCode").txt(deliverTo?.postalCode ?? data.buyer.postalCode).up();
    if (deliverTo) {
      shipToAddr.ele("ram:LineOne").txt(deliverTo.addressLine1).up();
      if (deliverTo.addressLine2) shipToAddr.ele("ram:LineTwo").txt(deliverTo.addressLine2).up();
    }
    shipToAddr.ele("ram:CityName").txt(deliverTo?.city ?? data.buyer.city).up();
    shipToAddr.ele("ram:CountryID").txt(deliverToCountry).up();
    shipToAddr.up();
    shipTo.up();
  }
  if (data.deliveryDate) {
    del.ele("ram:ActualDeliverySupplyChainEvent").ele("ram:OccurrenceDateTime")
      .ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(data.deliveryDate)).up().up().up();
  }
  del.up();

  // Abrechnung
  const set = tx.ele("ram:ApplicableHeaderTradeSettlement");
  // BT-90 — Glaeubiger-ID nur bei BG-19; CII-XSD: erstes Kind der Abrechnung (vor TaxCurrencyCode).
  if (data.paymentMeans?.directDebit) {
    set.ele("ram:CreditorReferenceID").txt(data.paymentMeans.directDebit.creditorId).up();
  }
  // BT-6 — Steuerwaehrung EUR; CII-XSD: TaxCurrencyCode unmittelbar VOR InvoiceCurrencyCode.
  if (fx) set.ele("ram:TaxCurrencyCode").txt("EUR").up();
  set.ele("ram:InvoiceCurrencyCode").txt(cur).up();
  // Zahlungsweg (BT-81 ff.) — Phase 4a: data.paymentMeans, sonst der bisherige
  // reine IBAN-Fallback (byte-identisch zum bisherigen Verhalten).
  if (data.paymentMeans) {
    const pmMeans = data.paymentMeans;
    const pm = set.ele("ram:SpecifiedTradeSettlementPaymentMeans");
    pm.ele("ram:TypeCode").txt(pmMeans.code).up();
    // CII-XSD PaymentMeans: TypeCode, FinancialCard, PayerPartyDebtorFinancialAccount, PayeePartyCreditorFinancialAccount.
    // CII (BG-18) kennt kein Kartennetz: network wird hier bewusst nicht ausgegeben (nur UBL: cbc:NetworkID).
    if (pmMeans.card) {
      const card = pm.ele("ram:ApplicableTradeSettlementFinancialCard");
      card.ele("ram:ID").txt(pmMeans.card.panTruncated).up();
      if (pmMeans.card.holderName) card.ele("ram:CardholderName").txt(pmMeans.card.holderName).up();
      card.up();
    }
    if (pmMeans.directDebit) {
      pm.ele("ram:PayerPartyDebtorFinancialAccount").ele("ram:IBANID").txt(pmMeans.directDebit.debtorIban).up().up();
    }
    if (pmMeans.iban && ACCOUNT_REQUIRING_CODES.has(pmMeans.code)) {
      // BT-85 (Kontoinhaber, Fix): AccountName NACH IBANID (CII-Syntaxbindung
      // EN16931 fuer PayeePartyCreditorFinancialAccount) — nur der PRIMAERE Pfad
      // (data.paymentMeans, siehe mapper.ts#payeeAccountName), der `else if
      // (data.iban)`-Fallback unten bleibt bewusst byte-identisch (Alt-/Test-Fixtures
      // ohne paymentMeans).
      const acc = pm.ele("ram:PayeePartyCreditorFinancialAccount");
      acc.ele("ram:IBANID").txt(pmMeans.iban).up();
      if (pmMeans.accountName) acc.ele("ram:AccountName").txt(pmMeans.accountName).up();
      acc.up();
      // BT-86 — BIC: CII-XSD nach PayeePartyCreditorFinancialAccount.
      if (pmMeans.bic?.trim()) pm.ele("ram:PayeeSpecifiedCreditorFinancialInstitution").ele("ram:BICID").txt(normalizeIban(pmMeans.bic)).up().up();
    }
    pm.up();
  } else if (data.iban) {
    // Fix-Runde (Review): in der Produktion tot (mapper.ts setzt paymentMeans immer), bleibt nur fuer Test-Fixtures ohne paymentMeans (z. B. test/unit/einvoice.test.ts) — Entfernen wuerde deren XML aendern.
    const pm = set.ele("ram:SpecifiedTradeSettlementPaymentMeans");
    pm.ele("ram:TypeCode").txt("58").up();
    pm.ele("ram:PayeePartyCreditorFinancialAccount").ele("ram:IBANID").txt(data.iban).up().up();
    pm.up();
  }
  for (const sub of data.taxSubtotals) {
    const t = set.ele("ram:ApplicableTradeTax");
    t.ele("ram:CalculatedAmount").txt(amt(sub.taxCents)).up();
    t.ele("ram:TypeCode").txt("VAT").up();
    const reason = exemptionReasonText(sub.taxCategory, data.language ?? "de");
    if (reason) t.ele("ram:ExemptionReason").txt(reason).up();
    t.ele("ram:BasisAmount").txt(amt(sub.netCents)).up();
    t.ele("ram:CategoryCode").txt(sub.taxCategory).up();
    // CII-XSD (TradeTaxType): ExemptionReasonCode NACH CategoryCode, VOR RateApplicablePercent.
    const reasonCode = exemptionReasonCode(sub.taxCategory);
    if (reasonCode) t.ele("ram:ExemptionReasonCode").txt(reasonCode).up();
    // BT-119 bleibt auch bei O (Wert 0): XRechnung BR-DE-14 verlangt ihn fuer jede Steuergruppe.
    t.ele("ram:RateApplicablePercent").txt(String(sub.taxRate)).up();
    t.up();
  }
  // BG-14 (BT-73/BT-74). CII-XSD: nach ApplicableTradeTax, vor SpecifiedTradeAllowanceCharge.
  if (data.deliveryStart && data.deliveryEnd) {
    const period = set.ele("ram:BillingSpecifiedPeriod");
    period.ele("ram:StartDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(data.deliveryStart)).up().up();
    period.ele("ram:EndDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(data.deliveryEnd)).up().up();
    period.up();
  }
  // BG-20/BG-21 — Beleg-Rabatt/-Aufschlag je Steuersatz-Gruppe, NACH ApplicableTradeTax
  // und VOR SpecifiedTradePaymentTerms (CII-XSD-Reihenfolge).
  for (const allowance of data.documentAllowances ?? []) {
    appendAllowanceCharge(set, {
      isCharge: false,
      amountCents: allowance.amountCents,
      baseCents: allowance.baseCents,
      reason: allowance.reason,
      reasonCode: "95",
      categoryTax: { categoryCode: allowance.taxCategory, taxRate: allowance.taxRate },
    });
  }
  for (const charge of data.documentCharges ?? []) {
    appendAllowanceCharge(set, {
      isCharge: true,
      amountCents: charge.amountCents,
      baseCents: charge.baseCents,
      reason: charge.reason,
      categoryTax: { categoryCode: charge.taxCategory, taxRate: charge.taxRate },
    });
  }
  // BT-20 — Zahlungsbedingungen (Skonto-Syntax siehe mapper.ts).
  const paymentTermsNote = data.paymentTermsNote ?? data.paymentTerms;
  // BT-89 (Mandatsreferenz) lebt in SpecifiedTradePaymentTerms: Description, DueDateDateTime (BT-9), DirectDebitMandateID.
  const mandateRef = data.paymentMeans?.directDebit?.mandateReference;
  if (paymentTermsNote || mandateRef || data.dueDate) {
    const terms = set.ele("ram:SpecifiedTradePaymentTerms");
    if (paymentTermsNote) terms.ele("ram:Description").txt(paymentTermsNote).up();
    if (data.dueDate) terms.ele("ram:DueDateDateTime").ele("udt:DateTimeString", { format: "102" }).txt(ciiDate(data.dueDate)).up().up();
    if (mandateRef) terms.ele("ram:DirectDebitMandateID").txt(mandateRef).up();
    terms.up();
  }
  const lineTotal = data.lineTotalCents ?? data.netTotalCents;
  const allowanceTotal = data.allowanceTotalCents ?? 0;
  const chargeTotal = data.chargeTotalCents ?? 0;
  const sum = set.ele("ram:SpecifiedTradeSettlementHeaderMonetarySummation");
  sum.ele("ram:LineTotalAmount").txt(amt(lineTotal)).up();
  // Fix-Runde 1 (Befund A): Gutschrift-Buckets sind vorzeichen-gespiegelt (negativ) —
  // Gate auf !== 0 und Math.abs() statt amt()/isCredit.
  // XSD-Reihenfolge (CII D16B): ChargeTotalAmount VOR AllowanceTotalAmount (umgekehrt zu UBL).
  if (chargeTotal !== 0) sum.ele("ram:ChargeTotalAmount").txt(money(Math.abs(chargeTotal))).up();
  if (allowanceTotal !== 0) sum.ele("ram:AllowanceTotalAmount").txt(money(Math.abs(allowanceTotal))).up();
  sum.ele("ram:TaxBasisTotalAmount").txt(amt(data.netTotalCents)).up();
  sum.ele("ram:TaxTotalAmount", { currencyID: cur }).txt(amt(data.taxTotalCents)).up();
  // BT-111 — USt-Gesamtbetrag in EUR (zweites TaxTotalAmount direkt nach dem ersten).
  if (fx) sum.ele("ram:TaxTotalAmount", { currencyID: "EUR" }).txt(amt(fx.taxTotalEurCents)).up();
  // BT-114 — Rundungsbetrag nur, wenn gesetzt; XSD-Reihenfolge: RoundingAmount vor GrandTotalAmount.
  // Bei der Gutschrift wie alle Betraege gespiegelt (nicht Math.abs).
  if (data.roundingCents) sum.ele("ram:RoundingAmount").txt(money(isCredit ? -data.roundingCents : data.roundingCents)).up();
  sum.ele("ram:GrandTotalAmount").txt(amt(data.grossTotalCents)).up();
  if (data.paidCents) sum.ele("ram:TotalPrepaidAmount").txt(amt(data.paidCents)).up();
  sum.ele("ram:DuePayableAmount").txt(amt(data.payableCents)).up();
  sum.up();

  // BG-3 — Bezug zur Originalrechnung (Gutschrift/Korrektur) bzw. Phase 5: je abgesetzter
  // Abschlagsrechnung ein Vorgaenger-Eintrag. Reihenfolge laut CII-XSD
  // (HeaderTradeSettlementType): NACH SpecifiedTradeSettlementHeaderMonetarySummation,
  // VOR ReceivableSpecifiedTradeAccountingAccount. precedingInvoices hat Vorrang, wenn
  // gesetzt (nicht leer) — ohne dieses Feld (Alt-/Nicht-FINAL-Belege) bleibt das
  // Einzelverhalten (precedingInvoiceNumber/-Date) unveraendert.
  //
  // ANDERS ALS UBL (cac:BillingReference ist laut XSD mehrfach zulaessig): die CII-XSD
  // erlaubt ram:InvoiceReferencedDocument in ApplicableHeaderTradeSettlement nur EINMAL
  // (kein maxOccurs -> Default 1) — ein zweites Vorkommen ist ein echter Schemafehler
  // (cvc-complex-type.2.4.a, nicht nur eine Reihenfolgefrage; siehe
  // CrossIndustryInvoice_ReusableAggregateBusinessInformationEntity_100pD16B.xsd,
  // HeaderTradeSettlementType). Bei zwei oder mehr abgesetzten Abschlaegen (Schlussrechnung)
  // wird daher nur der ZULETZT ausgestellte Abschlag strukturiert referenziert (BT-25/BT-26);
  // die vollstaendige Aufstellung ALLER Abschlaege bleibt ueber das bereits vorhandene
  // BT-22-Freitext-IncludedNote (deductionsNoteText, oben) inhaltlich vollstaendig erhalten.
  const precedingInvoices = data.precedingInvoices?.length
    ? data.precedingInvoices
    : data.precedingInvoiceNumber
      ? [{ number: data.precedingInvoiceNumber, issueDate: data.precedingInvoiceDate ?? undefined }]
      : [];
  const precedingInvoiceForHeader = precedingInvoices[precedingInvoices.length - 1];
  if (precedingInvoiceForHeader) {
    const ref = set.ele("ram:InvoiceReferencedDocument");
    ref.ele("ram:IssuerAssignedID").txt(precedingInvoiceForHeader.number).up();
    if (precedingInvoiceForHeader.issueDate) {
      ref.ele("ram:FormattedIssueDateTime").ele("qdt:DateTimeString", { format: "102" }).txt(ciiDate(precedingInvoiceForHeader.issueDate)).up().up();
    }
    ref.up();
  }

  set.up();
  tx.up();

  return root.end({ prettyPrint: true });
}
