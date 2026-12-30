/**
 * Angaben, die der Empfaenger auf dem Beleg erwartet: Gueltigkeit, Bedingungen, Referenzen und Positionsrabatt am
 * Angebot, Bestellnummer/Leitweg-ID an der Rechnung, Hinweis und Quellwaehrung am Lieferschein. Alle Layouts,
 * auch mit schmalem Infoblock und langen Werten. Kein DB-Zugriff.
 */
import { describe, it, expect } from "vitest";
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { renderDeliveryNotePdf } from "@/lib/pdf/delivery-note-pdf";
import { LAYOUT_IDS } from "@/lib/pdf/layouts/ids";
import { presetConfig } from "@/lib/pdf/layouts/presets";
import type { PdfTheme } from "@/lib/pdf/theme";
import { referenzInvoice } from "../helpers/pdf-referenz-fixture";
import { sampleDeliveryNote } from "../helpers/pdf-fixtures";
import { parsePdf, testPdfTheme } from "../helpers/pdf-theme";

const compact = (t: string): string => t.replace(/\s+/g, "");
const LEITWEG = "04011000-1234512345-06";
const LONG = "Rahmenvertrag 2074/000123 Abruf 17 Werk Musterstadt Abteilung Einkauf Zentrale Dienste";

type Doc = Parameters<typeof buildDocEInvoiceData>[0];
const quote = (over: Partial<Doc> = {}): Doc => ({
  number: "AN-2074-00001", kind: "ANGEBOT", issueDate: new Date("2074-03-01T00:00:00Z"), validUntil: new Date("2074-03-31T00:00:00Z"), currency: "EUR", notes: null,
  paymentTerms: "Zahlbar 14 Tage netto.", deliveryTerms: "frei Haus ab {{document.number}}", customerReference: "PROJEKT-7",
  org: { legalName: "Test GmbH", addressLine1: "Hauptstr. 1", addressLine2: null, postalCode: "21339", city: "Musterstadt", country: "DE", vatId: "DE123456789", taxNumber: null, email: null, phone: null, electronicAddress: null, iban: null, bic: null, bankName: null, accountHolder: null },
  customer: { name: "Kunde AG", contactName: null, addressLine1: "Marktplatz 2", addressLine2: null, postalCode: "20095", city: "Hamburg", countryCode: "DE", vatId: null, email: null, leitwegId: null, customerNumber: "KD-1" },
  lines: [{ description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, discountPermille: 150, lineNetCents: 85000, taxRate: 19, taxCategory: "S" }],
  ...over,
});
const textOf = async (pdf: Promise<Buffer>) => (await parsePdf(await pdf)).text;

const themes: { name: string; theme: () => PdfTheme }[] = [
  ...LAYOUT_IDS.flatMap((id) => [
    { name: id, theme: () => testPdfTheme({ layoutId: id }) },
    { name: `${id}, rechter Rand 40 mm`, theme: () => { const t = testPdfTheme({ layoutId: id }); t.brand.marginRightMm = 40; return t; } },
  ]),
  { name: "Design", theme: () => testPdfTheme({ layoutConfig: presetConfig("standard") }) },
];

describe("Angebot, Auftragsbestaetigung, Proforma", () => {
  it.each(themes)("$name: Gueltigkeit, Referenz und beide Bedingungen vollstaendig, auch mit langen Werten", async ({ theme }) => {
    const text = compact(await textOf(renderInvoicePdf(buildDocEInvoiceData(quote({ customerReference: LONG })), theme())));
    expect(text).toMatch(/Gültigbis:?31\.03\.2074/);
    expect(text).toContain("IhreReferenz");
    expect(text).toContain(compact(LONG));
    expect(text).toContain("Zahlbar14Tagenetto.");
    expect(text).toContain("Lieferbedingungen:freiHausabAN-2074-00001");
    expect(text).not.toContain("…");
  });

  it.each(["AUFTRAGSBESTAETIGUNG", "PROFORMA"])("%s druckt dieselben Angaben", async (kind) => {
    const text = compact(await textOf(renderInvoicePdf(buildDocEInvoiceData(quote({ kind })), testPdfTheme())));
    for (const s of ["PROJEKT-7", "Zahlbar14Tagenetto.", "Lieferbedingungen:"]) expect(text).toContain(s);
  });

  it("englischer Beleg traegt englische Beschriftungen", async () => {
    const text = await textOf(renderInvoicePdf(buildDocEInvoiceData(quote({ language: "en" })), testPdfTheme()));
    for (const s of ["Valid until", "Your reference", "Delivery terms: "]) expect(text).toContain(s);
  });

  it("ohne Werte erscheint keine Zeile; Zahlungsbedingungen folgen der Einstellung", async () => {
    const empty = await textOf(renderInvoicePdf(buildDocEInvoiceData(quote({ validUntil: null, paymentTerms: null, deliveryTerms: null, customerReference: null })), testPdfTheme()));
    for (const s of ["Gültig bis", "Ihre Referenz", "Lieferbedingungen"]) expect(empty).not.toContain(s);
    const off = await textOf(renderInvoicePdf(buildDocEInvoiceData(quote()), testPdfTheme({ showPaymentTermsText: false })));
    expect(off).not.toContain("Zahlbar 14 Tage netto.");
  });
});

describe("Positionsrabatt am Angebot", () => {
  it("Prozentrabatt: Betrag vor Rabatt, Rabatt und Satz wie auf der Rechnung", async () => {
    const data = buildDocEInvoiceData(quote());
    expect(data.lines[0]).toMatchObject({ grossLineCents: 100000, discountCents: 15000, discountPermille: 150, lineNetCents: 85000 });
    expect(data.netTotalCents).toBe(85000);
    const text = compact(await textOf(renderInvoicePdf(data, testPdfTheme())));
    expect(text).toContain("abzgl.15%Rabatt");
    expect(text).toContain("–150,00€");
  });

  it("Festbetrag (auch mit Prozent) nennt nur den Betrag; ohne Rabatt bleibt die Position unveraendert", () => {
    const line = quote().lines[0]!;
    const mixed = buildDocEInvoiceData(quote({ lines: [{ ...line, discountCents: 1000, lineNetCents: 84000 }] }));
    expect(mixed.lines[0]).toMatchObject({ discountCents: 16000, discountPermille: undefined });
    const plain = buildDocEInvoiceData(quote({ lines: [{ ...line, discountPermille: 0, discountCents: 0, lineNetCents: 100000 }] }));
    expect(plain.lines[0]).not.toHaveProperty("discountCents");
  });
});

describe("Rechnung: Bestellnummer und Kaeuferreferenz", () => {
  it.each(themes)("$name: beide vollstaendig", async ({ theme }) => {
    const text = compact(await textOf(renderInvoicePdf({ ...referenzInvoice(), orderNumber: LONG, buyerReference: LEITWEG }, theme())));
    expect(text).toContain("IhreBestellnummer");
    expect(text).toContain(compact(LONG));
    expect(text).toMatch(new RegExp(`Leitweg-ID:?${LEITWEG}`));
    expect(text).not.toContain("…");
  });

  it("andere Kaeuferreferenz heisst nicht Leitweg-ID; gleiche Nummer in beiden Feldern steht einmal", async () => {
    const other = await textOf(renderInvoicePdf({ ...referenzInvoice(), buyerReference: "KST 4711" }, testPdfTheme()));
    expect(other).toContain("Ihre Referenz: KST 4711");
    expect(other).not.toContain("Leitweg-ID");
    const same = await textOf(renderInvoicePdf({ ...referenzInvoice(), orderNumber: "PO-9", buyerReference: "PO-9" }, testPdfTheme()));
    expect(same.match(/PO-9/g)).toHaveLength(1);
  });

  it("ohne Werte keine Zeilen", async () => {
    const text = await textOf(renderInvoicePdf(referenzInvoice(), testPdfTheme()));
    for (const s of ["Bestellnummer", "Leitweg", "Ihre Referenz"]) expect(text).not.toContain(s);
  });
});

describe("Lieferschein", () => {
  it.each(themes)("$name: druckt den Hinweis und Preise in der uebergebenen Waehrung", async ({ theme }) => {
    const dn = { ...sampleDeliveryNote(), showPrices: true, currency: "USD", notes: "Bitte an Rampe 3 anliefern.", footerText: "Fusstext" };
    const text = await textOf(renderDeliveryNotePdf(dn, theme()));
    expect(compact(text)).toContain("BitteanRampe3anliefern.");
    expect(text).toContain("$");
    expect(text).not.toContain("€");
  });

  it("langer Hinweis bricht auf die naechste Seite um, statt in die Fusszeile zu laufen", async () => {
    const notes = Array.from({ length: 120 }, (_, i) => `Hinweiszeile ${i + 1}`).join("\n");
    const { numpages, text } = await parsePdf(await renderDeliveryNotePdf({ ...sampleDeliveryNote(), notes }, testPdfTheme()));
    expect(numpages).toBeGreaterThan(1);
    expect(text).toContain("Hinweiszeile 120");
  });
});
