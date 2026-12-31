import { describe, expect, it } from "vitest";
import { defaultScheme, editRow, emptyRow, readUploadReply, rowOf, rowsGross, rowsToLines } from "@/components/income/income-ui";
import { findBuyerAddress, suggestionFromText, type IncomeExtractContext } from "@/domain/income/extract";
import { categoryFor, incomeState, numberKeyOf, schemeFromCategory, schemesFor } from "@/domain/income/types";

const ctx: IncomeExtractContext = { receivedAt: new Date("2026-12-01T10:00:00Z"), ownIbans: [], ownVatIds: ["DE123456789"], ownNames: ["Muster Handwerk GmbH"], smallBusiness: false };
const invoiceText = (over: string[] = []) => [
  "Muster Handwerk GmbH, Lindenstr. 5, 21337 Lüneburg", "Muster Steuerberatung Kunde AG", "Marktplatz 2", "20095 Hamburg", "Rechnung", "Rechnungsnummer: ALT-2026-101",
  "Rechnungsdatum: 10.11.2026", "Leistungsdatum: 05.11.2026", "Zahlbar bis: 24.11.2026", "Nettobetrag: 1.000,00 EUR", "Umsatzsteuer 19 %: 190,00 EUR", "Rechnungsbetrag: 1.190,00 EUR", "USt-IdNr. DE123456789", ...over,
];

describe("Beträge der Maske", () => {
  it("rechnet aus Brutto, Netto oder Steuer die übrigen Werte", () => {
    expect(editRow(emptyRow(19), "gross", "1.190,00")).toMatchObject({ net: "1.000,00", tax: "190,00" });
    expect(editRow(emptyRow(7), "net", "100")).toMatchObject({ tax: "7,00", gross: "107,00" });
    const corrected = editRow(editRow(emptyRow(19), "net", "10,00"), "tax", "1,91");
    expect(corrected).toMatchObject({ net: "10,00", tax: "1,91", gross: "11,91" });
    expect(editRow(rowOf({ taxRate: 19, netCents: 10_000, taxCents: 1_900 }), "rate", "7")).toMatchObject({ rate: 7, gross: "119,00", net: "111,21", tax: "7,79" });
  });

  it("lässt Unlesbares stehen und meldet es erst beim Speichern; leere Zeilen fallen weg", () => {
    const bad = editRow(emptyRow(19), "gross", "abc");
    expect(bad.gross).toBe("abc");
    expect(rowsToLines([bad], true)).toBeNull();
    expect(rowsToLines([{ ...emptyRow(), gross: "-5" }], false)).toBeNull();
    const rows = [rowOf({ taxRate: 19, netCents: 100, taxCents: 19 }), emptyRow(7)];
    expect(rowsToLines(rows, true)).toEqual([{ taxRate: 19, netCents: 100, taxCents: 19 }]);
    expect(rowsGross(rows)).toBe(119);
    expect(rowsToLines([{ ...emptyRow(0), gross: "50,00" }], false)).toEqual([{ taxRate: 0, netCents: 5_000, taxCents: 0 }]);
  });

  it("belegt den Steuerfall nach Art und Firma vor", () => {
    expect(defaultScheme("INVOICE", false)).toBe("REGULAR");
    expect(defaultScheme("MARKETPLACE", true)).toBe("KLEINUNTERNEHMER");
    expect(defaultScheme("INTEREST", true)).toBe("NONE");
    expect(defaultScheme("OTHER", false)).toBeNull();
    for (const kind of ["INVOICE", "CREDIT_NOTE", "MARKETPLACE"] as const) expect(schemesFor(kind)).not.toContain("NONE");
  });

  it("liest die Antworten des Uploads", () => {
    expect(readUploadReply(201, { result: { id: "a", number: "ALT-1", buyerName: null, grossCents: 11_900 } })).toMatchObject({ kind: "accepted", id: "a" });
    expect(readUploadReply(409, { error: "x", code: "DUPLICATE_FILE", incomeId: "b" })).toMatchObject({ kind: "present", id: "b" });
    expect(readUploadReply(422, { error: "Die Datei ist leer.", code: "EMPTY" })).toEqual({ kind: "rejected", text: "Die Datei ist leer." });
    expect(readUploadReply(500, "kaputt").kind).toBe("rejected");
  });
});

describe("Auslese einer fremden Ausgangsrechnung", () => {
  it("nimmt den Kunden aus dem Anschriftenfeld, nie die eigene Firma", () => {
    const s = suggestionFromText(invoiceText(), ctx, false);
    expect(s).toMatchObject({
      kind: "INVOICE", number: "ALT-2026-101", issueDate: "2026-11-10", deliveryDate: "2026-11-05", dueDate: "2026-11-24", taxScheme: "REGULAR", grossCents: 119_000,
      buyer: { name: "Muster Steuerberatung Kunde AG", street: "Marktplatz 2", postalCode: "20095", city: "Hamburg", vatId: null },
      lines: [{ taxRate: 19, netCents: 100_000, taxCents: 19_000 }], hints: [],
    });
  });

  it("überspringt den eigenen Adressblock und fremde Verkäufer fallen auf", () => {
    expect(findBuyerAddress(["Muster Handwerk GmbH", "Lindenstr. 5", "21337 Lüneburg", "Kunde Beispiel", "Weg 3", "12345 Musterstadt"], ctx.ownNames)).toMatchObject({ name: "Kunde Beispiel", city: "Musterstadt" });
    expect(suggestionFromText(invoiceText().slice(1), ctx, false).hints).toContain("SELLER_OTHER");
  });

  it("leitet Steuerfall und Schlüssel ab", () => {
    expect(schemeFromCategory("AE", "FR")).toBe("IG_LEISTUNG");
    expect(schemeFromCategory("AE", "DE")).toBe("REVERSE_CHARGE");
    expect(schemeFromCategory("AE", null)).toBeNull();
    expect(schemeFromCategory("K", "FR")).toBe("IG_LIEFERUNG");
    expect(categoryFor("REGULAR", 19)).toBe("S");
    expect(categoryFor("NONE", 0)).toBe("O");
    expect(numberKeyOf(" re-2026/001 ")).toBe("RE2026001");
  });

  it("zeigt überfällig erst nach dem Fälligkeitstag", () => {
    const today = new Date("2026-11-24T00:00:00Z");
    const row = { kind: "INVOICE", status: "CONFIRMED", openCents: 100, settledCents: 0, dueDate: today };
    expect(incomeState(row, today)).toBe("OPEN");
    expect(incomeState(row, new Date("2026-11-25T00:00:00Z"))).toBe("OVERDUE");
    expect(incomeState({ ...row, settledCents: 50 }, today)).toBe("PARTIAL");
    expect(incomeState({ ...row, openCents: 0 }, today)).toBe("PAID");
  });
});
