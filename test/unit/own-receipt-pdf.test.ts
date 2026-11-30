import { describe, expect, it } from "vitest";
import { OWN_RECEIPT_NOTICE, renderOwnReceiptPdf, type OwnReceiptPdfData } from "@/domain/accounting/bank/own-receipt-pdf";
import { parsePdf } from "../helpers/pdf-theme";

const base: OwnReceiptPdfData = {
  reference: "EB-1A2B3C4D",
  day: "2466-03-09",
  amountCents: 123_456,
  payee: "Papier und Mehr Muster",
  reason: "Kassenbon verloren, Zahlung bar im Laden",
  categoryName: "Bürobedarf",
  issuer: { name: "Muster Beratung GmbH", addressLine1: "Beispielweg 1", postalCode: "12345", city: "Teststadt" },
  createdBy: "tester",
  createdAt: new Date("2466-03-10T09:30:00.000Z"),
};

describe("Eigenbeleg-PDF", () => {
  it("enthält die Pflichtangaben und den festen Hinweis", async () => {
    const pdf = await renderOwnReceiptPdf(base, { compress: false });
    const { text } = await parsePdf(pdf);
    for (const needle of ["Eigenbeleg", OWN_RECEIPT_NOTICE, "EB-1A2B3C4D", "09.03.2466", "1.234,56", "Papier und Mehr Muster", "Bürobedarf", "Kassenbon verloren, Zahlung bar im Laden", "Muster Beratung GmbH", "Beispielweg 1", "12345 Teststadt", "tester", "10.03.2466"]) {
      expect(text, needle).toContain(needle);
    }
  });

  it("ist PDF/A-3b mit eingebetteter Schrift und ohne Klartext-IBAN oder interne Felder", async () => {
    const pdf = await renderOwnReceiptPdf(base, { compress: false });
    const raw = pdf.toString("latin1");
    expect(raw.startsWith("%PDF-1.7")).toBe(true);
    expect(raw).toContain("<pdfaid:part>3</pdfaid:part>");
    expect(raw).toContain("<pdfaid:conformance>B</pdfaid:conformance>");
    expect(raw).toContain("/FontFile2");
    expect(raw).not.toMatch(/IBAN|Notiz|internalNote/i);
  });

  it("gleiche Eingabe ergibt dieselben Bytes, andere Eingabe andere", async () => {
    const a = await renderOwnReceiptPdf(base);
    const b = await renderOwnReceiptPdf({ ...base });
    expect(a.equals(b)).toBe(true);
    const c = await renderOwnReceiptPdf({ ...base, amountCents: 123_457 });
    expect(a.equals(c)).toBe(false);
  });

  it("langer Grund bricht um und bleibt auf der Seite lesbar", async () => {
    const reason = `${"Der Beleg wurde nie ausgestellt. ".repeat(14)}Ende`;
    const { text, numpages } = await parsePdf(await renderOwnReceiptPdf({ ...base, reason }, { compress: false }));
    expect(numpages).toBe(1);
    expect(text).toContain("Ende");
  });
});
