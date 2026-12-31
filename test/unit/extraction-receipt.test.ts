/** Kassenbons, englische Rechnungen und Text aus der Texterkennung in der Heuristik. Alle Belege sind erfunden. */
import { describe, expect, it } from "vitest";
import { extractHeader, type HeuristicContext } from "@/domain/incoming/extract/heuristic";

const ctx: HeuristicContext = { receivedAt: new Date("2026-12-20T10:00:00Z"), ownIbans: [], ownVatIds: [], ownNames: ["Eigene Firma GmbH"] };

const MARKT = [
  "MUSTERMARKT FRISCHE",
  "Beispielstr. 12",
  "12345 Musterstadt",
  "UID Nr. DE123456788",
  "MILCH 3,5% 1,29 B",
  "SPUELMITTEL 0,95 A",
  "SUMME EUR 8,40",
  "Geg. BAR EUR 10,00",
  "Rueckgeld BAR EUR 1,60",
  "Steuer % Netto Steuer Brutto",
  "A= 19,0% 2,47 0,47 2,94",
  "B= 7,0% 5,10 0,36 5,46",
  "Gesamtbetrag 7,57 0,83 8,40",
  "Datum: 14.11.2026 Uhrzeit: 10:32",
];
const TAXES = [
  { rateBasisPoints: 1900, netCents: 247, taxCents: 47 },
  { rateBasisPoints: 700, netCents: 510, taxCents: 36 },
];

describe("Kassenbon", () => {
  it("liest Summe, Steuertabelle A/B, Datum und Haendler", () => {
    const r = extractHeader(MARKT, ctx);
    expect(r.suggestion).toMatchObject({ supplierName: "MUSTERMARKT FRISCHE", issueDate: "2026-11-14", grossCents: 840, netCents: 757, taxCents: 83, taxes: TAXES, docType: "RECEIPT" });
    expect(r.plausible).toBe(true);
  });

  it.each([["1 19,00% 2,47 0,47 2,94", "2 7,00% 5,10 0,36 5,46"], ["19% 2,47 0,47 2,94", "7% 5,10 0,36 5,46"], ["A: 19 % 2,47 0,47 2,94", "B: 7 % 5,10 0,36 5,46"]])("kennt weitere Schreibweisen der Steuertabelle: %s", (a, b) => {
    const lines = MARKT.map((l) => (l.startsWith("A=") ? a : l.startsWith("B=") ? b : l));
    expect(extractHeader(lines, ctx).suggestion.taxes).toEqual(TAXES);
  });

  it("haelt Prozentangaben im Artikelnamen nicht fuer Steuer", () => {
    expect(extractHeader(["Laden Probe", "MILCH 3,5% 1,29", "Summe 1,29", "Gegeben 2,00"], ctx).suggestion.taxes).toEqual([]);
  });

  it("nimmt auf Bons das Datum neben der Uhrzeit auch ohne Beschriftung", () => {
    const r = extractHeader(["TANKSTELLE BEISPIEL GMBH", "Aktion bis 31.12.2026", "zu zahlen 69,96 EUR", "MwSt 19,00% 58,79 11,17", "Kartenzahlung girocard", "02.12.2026 07:41"], ctx);
    expect(r.suggestion).toMatchObject({ issueDate: "2026-12-02", grossCents: 6996, netCents: 5879, taxCents: 1117, docType: "RECEIPT" });
  });

  it("ohne Uhrzeit nur bei genau einem Datum, sonst bleibt es leer", () => {
    const base = ["Laden Probe", "Summe 5,00", "Rückgeld 0,00"];
    expect(extractHeader([...base, "03.12.2026"], ctx).suggestion.issueDate).toBe("2026-12-03");
    expect(extractHeader([...base, "03.12.2026", "Umtausch bis 17.12.2026"], ctx).suggestion.issueDate).toBeNull();
    // Kein Bon: ein loses Datum bleibt ungenutzt wie bisher.
    expect(extractHeader(["Rechnung", "Gesamtbetrag 5,00 EUR", "03.12.2026"], ctx).suggestion.issueDate).toBeNull();
  });

  it("wertet eine Zwischensumme in Hoehe der Summe nicht als Netto", () => {
    const lines = MARKT.flatMap((l) => (l.startsWith("SUMME") ? ["Zwischensumme 8,40", l] : [l]));
    expect(extractHeader(lines, ctx).suggestion).toMatchObject({ grossCents: 840, netCents: 757 });
  });
});

describe("Texterkennung: Summen gegen die Steuertabelle", () => {
  const misread = MARKT.map((l) => (l.startsWith("Gesamtbetrag") ? "Gesamtbetrag 7,57 6,83 8,49" : l));

  it("waehlt die Summe, die zur Steuertabelle passt", () => {
    const r = extractHeader(misread, ctx, { ocr: true });
    expect(r.suggestion.grossCents).toBe(840);
    expect(r.plausible).toBe(true);
  });

  it("ohne Texterkennung wird nichts umgedeutet, der Widerspruch wird gemeldet", () => {
    const r = extractHeader(misread, ctx);
    expect(r.suggestion.grossCents).toBe(849);
    expect(r.hints).toContain("SUM_MISMATCH");
  });

  it("leitet eine unlesbare Summe nur ab, wenn Netto und Steuer rechnerisch passen", () => {
    const lines = ["Nordlicht Buerobedarf GmbH", "Rechnung", "Zwischensumme netto 57,50 €", "zzgl. 19 % USt 10,93 €", "sesantbetrag 68,43 €"];
    expect(extractHeader(lines, ctx, { ocr: true }).suggestion.grossCents).toBe(6843);
    expect(extractHeader(lines, ctx).suggestion.grossCents).toBeNull();
    expect(extractHeader(lines.map((l) => l.replace("10,93", "19,93")), ctx, { ocr: true }).suggestion.grossCents).toBeNull();
  });
});

describe("Rechnung in Fremdwährung", () => {
  it("liest englische Betraege, Waehrung und Datum", () => {
    const r = extractHeader(
      ["Cloudworks Example Inc.", "INVOICE", "Invoice number: INV-20931", "Date of issue November 8, 2026", "Date due November 22, 2026", "Pro plan $1,020.00", "Subtotal $1,020.00", "Tax $0.00", "Total $1,020.00", "Amount due $0.00"],
      ctx,
    );
    expect(r.suggestion).toMatchObject({ supplierName: "Cloudworks Example Inc.", number: "INV-20931", issueDate: "2026-11-08", dueDate: "2026-11-22", currency: "USD", grossCents: 102000, docType: "INVOICE" });
  });

  it("deutet Zahlen mit Punkt in deutschen Belegen nicht um", () => {
    const r = extractHeader(["Beispiel GmbH", "Rechnung", "Version 10.25", "Gesamtbetrag 1.190,00 EUR"], ctx);
    expect(r.suggestion).toMatchObject({ grossCents: 119000, currency: "EUR" });
  });

  it("die Waehrung der Summenzeile gilt vor einer Umrechnung im Kleingedruckten", () => {
    expect(extractHeader(["Example Ltd", "Invoice", "Total USD 20.00", "Equivalent EUR amount on request"], ctx).suggestion.currency).toBe("USD");
    expect(extractHeader(["Example Inc", "Invoice", "Total CA$20.00"], ctx).suggestion.currency).toBeNull();
  });
});
