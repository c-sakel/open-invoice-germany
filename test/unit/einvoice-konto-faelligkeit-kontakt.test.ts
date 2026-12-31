/**
 * Ein Konto fuer PDF, GiroCode und E-Rechnung (BT-84 bis BT-86), Faelligkeit BT-9 auch im CII,
 * Kontakte BG-6 (Verkaeufer) und BT-56 (Kaeufer) in beiden Formaten. Kein DB-Zugriff.
 */
import { describe, it, expect } from "vitest";
import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { buildEInvoiceData, type MapInput } from "@/lib/einvoice/mapper";
import { buildXRechnungUBL } from "@/lib/einvoice/xrechnung";
import { buildFacturXCII } from "@/lib/einvoice/cii";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { testPdfTheme } from "../helpers/pdf-theme";

const FIRM = { iban: "DE02120300000000202051", bic: "BYLADEM1001", bankName: "Firmenbank", accountHolder: "Test Inhaber" };
const OWN = { bankIban: "DE89370400440532013000", bankBic: "COBADEFFXXX", bankName: "Zweitbank" };
const method = (over: Partial<Record<"bankIban" | "bankBic" | "bankName", string | null>> = {}, untdidCode = "58") =>
  JSON.stringify({ code: "TRANSFER", name: "Überweisung", invoiceText: null, untdidCode, bankIban: null, bankBic: null, bankName: null, ...over });

function build(over: Partial<MapInput> = {}, customer: Partial<MapInput["customer"]> = {}) {
  const data = buildEInvoiceData({
    number: "RE-2403-0001", type: "INVOICE",
    issueDate: new Date("2403-06-09"), dueDate: new Date("2403-07-09"), deliveryDate: new Date("2403-06-01"),
    currency: "EUR", buyerReference: null, paymentTerms: null, notes: null,
    netTotalCents: 10000, taxTotalCents: 1900, grossTotalCents: 11900, paidAmountCents: 0,
    taxBreakdownJson: JSON.stringify([{ taxRate: 19, taxCategory: "S", netCents: 10000, taxCents: 1900 }]),
    org: {
      legalName: "Test GmbH", addressLine1: "Hauptstr. 1", addressLine2: null, postalCode: "21339", city: "Lüneburg", country: "DE",
      vatId: "DE123456789", taxNumber: null, email: "info@example.org", phone: "+49 4131 1", electronicAddress: null, ...FIRM,
    },
    customer: {
      name: "Kunde AG", contactName: null, addressLine1: "Marktplatz 2", addressLine2: null, postalCode: "20095", city: "Hamburg",
      countryCode: "DE", vatId: null, email: "einkauf@example.org", leitwegId: null, ...customer,
    },
    lines: [{ id: "1", description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, lineNetCents: 10000, taxRate: 19, taxCategory: "S" }],
    ...over,
  });
  const flat = (x: string) => x.replace(/>\s+</g, "><");
  return { data, ubl: flat(buildXRechnungUBL(data)), cii: flat(buildFacturXCII(data)) };
}

describe("Empfaengerkonto", () => {
  it("Zahlungsmethode mit eigener IBAN: PDF-/GiroCode-Daten und beide XML nennen dieses Konto", async () => {
    const { data, ubl, cii } = build({ paymentMethodSnapshotJson: method(OWN), footerText: "Konto {{payment.iban}} {{payment.bic}}" });
    expect(data).toMatchObject({ iban: OWN.bankIban, bic: OWN.bankBic, bankName: OWN.bankName, accountHolder: FIRM.accountHolder });
    expect(data.footerText).toBe(`Konto ${OWN.bankIban} ${OWN.bankBic}`);
    expect(ubl).toContain(
      `<cac:PayeeFinancialAccount><cbc:ID>${OWN.bankIban}</cbc:ID><cbc:Name>Test Inhaber</cbc:Name><cac:FinancialInstitutionBranch><cbc:ID>${OWN.bankBic}</cbc:ID></cac:FinancialInstitutionBranch></cac:PayeeFinancialAccount>`,
    );
    expect(cii).toContain(
      `<ram:IBANID>${OWN.bankIban}</ram:IBANID><ram:AccountName>Test Inhaber</ram:AccountName></ram:PayeePartyCreditorFinancialAccount><ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${OWN.bankBic}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>`,
    );
    for (const xml of [ubl, cii]) expect(xml).not.toContain(FIRM.iban);
    const { text } = await pdfParse(await renderInvoicePdf(data, testPdfTheme()));
    expect(text).toContain("DE89 3704 0044 0532 0130 00");
    expect(text).toContain("Zweitbank");
    expect(text).not.toContain("DE02 1203");
    expect(text).not.toContain("Firmenbank");
  });

  it("eigene IBAN ohne BIC: nie der BIC oder Bankname der Firma", () => {
    const { data, ubl, cii } = build({ paymentMethodSnapshotJson: method({ bankIban: OWN.bankIban }) });
    expect(data).toMatchObject({ iban: OWN.bankIban, bic: null, bankName: null });
    for (const xml of [ubl, cii]) expect(xml).not.toContain(FIRM.bic);
  });

  it.each([
    ["ohne Zahlungsmethode", null],
    ["Methode ohne eigenes Konto", method()],
    ["Methode mit der IBAN der Firma (andere Schreibweise)", method({ bankIban: "de02 1203 0000 0000 2020 51" })],
  ])("%s: Firmenkonto wie bisher", (_n, paymentMethodSnapshotJson) => {
    const { data, ubl, cii } = build({ paymentMethodSnapshotJson });
    expect(data).toMatchObject(FIRM);
    for (const xml of [ubl, cii]) {
      expect(xml).toContain(FIRM.iban);
      expect(xml).toContain(FIRM.bic);
    }
  });
});

describe("Faelligkeit (BT-9) im CII", () => {
  it("steht auch ohne Zahlungsbedingungstext (BR-CO-25)", () => {
    const { cii } = build();
    expect(cii).toContain('<ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">24030709</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>');
  });

  it("steht zwischen Zahlungsbedingungen (BT-20) und Mandatsreferenz (BT-89)", () => {
    const { cii } = build({
      paymentTerms: "Einzug per Lastschrift.",
      paymentMethodSnapshotJson: method({}, "59"),
      directDebitSnapshotJson: JSON.stringify({ creditorId: "DE98ZZZ09999999999", mandateReference: "M-1", mandateSignedAt: "2403-01-15", debtorIban: FIRM.iban, debtorAccountName: "Erika Beispiel" }),
    });
    expect(cii).toMatch(/<ram:Description>Einzug per Lastschrift\.<\/ram:Description><ram:DueDateDateTime>.*?<\/ram:DueDateDateTime><ram:DirectDebitMandateID>M-1</);
  });

  it("ohne Faelligkeit und Text entsteht keine leere Gruppe", () => {
    expect(build({ dueDate: null }).cii).not.toContain("SpecifiedTradePaymentTerms");
  });
});

describe("Kontakte", () => {
  it("Verkaeuferkontakt (BG-6) im CII wie im UBL, Kaeufer-Ansprechpartner (BT-56) in beiden", () => {
    const { ubl, cii } = build({}, { contactName: "Kim Beispiel" });
    expect(cii).toContain(
      "<ram:Name>Test GmbH</ram:Name><ram:DefinedTradeContact><ram:PersonName>Test GmbH</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>+49 4131 1</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID>info@example.org</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact><ram:PostalTradeAddress>",
    );
    expect(cii).toContain("<ram:Name>Kunde AG</ram:Name><ram:DefinedTradeContact><ram:PersonName>Kim Beispiel</ram:PersonName></ram:DefinedTradeContact><ram:PostalTradeAddress>");
    expect(ubl).toContain("</cac:PartyLegalEntity><cac:Contact><cbc:Name>Kim Beispiel</cbc:Name></cac:Contact></cac:Party></cac:AccountingCustomerParty>");
  });

  it("ohne Ansprechpartner kein Kaeuferkontakt", () => {
    const { ubl, cii } = build();
    expect(cii.match(/DefinedTradeContact>/g)).toHaveLength(2);
    expect(ubl.match(/<cac:Contact>/g)).toHaveLength(1);
  });
});
