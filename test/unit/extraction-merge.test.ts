import { describe, expect, it } from "vitest";
import { isIncompleteSuggestion, mergeSuggestions, type MergeRow } from "@/domain/incoming/extract/merge";
import type { ExtractionSuggestion } from "@/schemas/extraction";

const EMPTY: ExtractionSuggestion = {
  supplierName: null,
  supplierVatId: null,
  number: null,
  issueDate: null,
  dueDate: null,
  currency: null,
  grossCents: null,
  netCents: null,
  taxCents: null,
  taxes: [],
  iban: null,
  docType: null,
};
const at = (m: number) => new Date(Date.UTC(2416, 0, 1, 10, m));
const row = (id: string, source: string, m: number, s: Partial<ExtractionSuggestion> | null, over: Partial<MergeRow> = {}): MergeRow => ({
  id,
  source,
  status: "OK",
  suggestion: s === null ? null : { ...EMPTY, ...s },
  hints: [],
  createdAt: at(m),
  ...over,
});

describe("mergeSuggestions", () => {
  it("Vorrang je Feld: E-Rechnung vor KI vor PDF-Text", () => {
    const m = mergeSuggestions([
      row("p", "PDF_TEXT", 1, { supplierName: "Aus Text", number: "T-1", currency: "EUR" }),
      row("a", "AI", 2, { supplierName: "Aus KI", number: "K-1" }),
      row("e", "EINVOICE", 3, { supplierName: "Aus Datei" }),
    ]);
    expect(m.fields.supplierName).toEqual({ value: "Aus Datei", origin: "EINVOICE", extractionId: "e" });
    expect(m.fields.number).toEqual({ value: "K-1", origin: "AI", extractionId: "a" });
    expect(m.fields.currency).toEqual({ value: "EUR", origin: "PDF_TEXT", extractionId: "p" });
    expect(m.fields.iban).toBeUndefined();
  });

  it("je Quelle gewinnt die neueste Zeile", () => {
    const m = mergeSuggestions([row("alt", "AI", 1, { number: "ALT" }), row("neu", "AI", 5, { number: "NEU" }), row("mitte", "AI", 3, { number: "MITTE" })]);
    expect(m.fields.number).toEqual({ value: "NEU", origin: "AI", extractionId: "neu" });
  });

  it("FAILED und EMPTY werden ignoriert, auch wenn sie neuer sind", () => {
    const m = mergeSuggestions([
      row("ok", "AI", 1, { number: "OK-1" }),
      row("fail", "AI", 9, null, { status: "FAILED" }),
      row("leer", "AI", 8, { number: "LEER" }, { status: "EMPTY" }),
    ]);
    expect(m.fields.number).toEqual({ value: "OK-1", origin: "AI", extractionId: "ok" });
  });

  it("Feld null in der KI: der Wert aus dem PDF-Text bleibt", () => {
    const m = mergeSuggestions([row("p", "PDF_TEXT", 1, { issueDate: "2416-01-05", grossCents: 1190 }), row("a", "AI", 2, { issueDate: null, number: "K-9" })]);
    expect(m.fields.issueDate).toEqual({ value: "2416-01-05", origin: "PDF_TEXT", extractionId: "p" });
    expect(m.fields.number?.origin).toBe("AI");
    expect(m.fields.grossCents?.origin).toBe("PDF_TEXT");
  });

  it("Hinweise der beteiligten Zeilen werden vereinigt, ohne Doppelte", () => {
    const m = mergeSuggestions([
      row("p", "PDF_TEXT", 1, { number: "1" }, { hints: ["RATE_UNKNOWN", "IBAN_INVALID"] }),
      row("a", "AI", 2, { supplierName: "X" }, { hints: ["IBAN_INVALID", "IBAN_OWN"] }),
    ]);
    expect(m.hints.sort()).toEqual(["IBAN_INVALID", "IBAN_OWN", "RATE_UNKNOWN"]);
  });

  it("leere Steuerzeilen gelten als fehlend, vorhandene kommen aus der staerksten Quelle", () => {
    const tax = { rateBasisPoints: 1900, netCents: 1000, taxCents: 190 };
    const m = mergeSuggestions([row("p", "PDF_TEXT", 1, { taxes: [tax] }), row("a", "AI", 2, { taxes: [] })]);
    expect(m.fields.taxes).toEqual({ value: [tax], origin: "PDF_TEXT", extractionId: "p" });
  });

  it("plausibel: nur ohne IMPLAUSIBLE-Beitrag und mit stimmigen zusammengesetzten Summen", () => {
    expect(mergeSuggestions([row("a", "AI", 1, { netCents: 1000, taxCents: 190, grossCents: 1190 })]).plausible).toBe(true);
    expect(mergeSuggestions([row("a", "AI", 1, { netCents: 1000 }, { status: "IMPLAUSIBLE" })]).plausible).toBe(false);
    // Brutto aus der KI, Netto und Steuer aus dem Text: passen nicht zusammen.
    const mixed = mergeSuggestions([row("p", "PDF_TEXT", 1, { netCents: 1000, taxCents: 190 }), row("a", "AI", 2, { grossCents: 5000 })]);
    expect(mixed.plausible).toBe(false);
    expect(mixed.hints).toContain("SUM_MISMATCH");
    // Unbeteiligte unplausible Zeile (alle Werte von der staerkeren Quelle) stoert nicht.
    expect(mergeSuggestions([row("p", "PDF_TEXT", 1, { number: "X" }, { status: "IMPLAUSIBLE" }), row("a", "AI", 2, { number: "Y" })]).plausible).toBe(true);
  });

  it("Summen aus mehreren Quellen: Brutto aus der KI, Netto und Steuer aus dem Text, stimmig oder nicht", () => {
    const ok = mergeSuggestions([row("p", "PDF_TEXT", 1, { netCents: 1000, taxCents: 190 }), row("a", "AI", 2, { grossCents: 1190 })]);
    expect(ok.plausible).toBe(true);
    expect(ok.hints).not.toContain("SUM_MISMATCH");
    const bad = mergeSuggestions([row("p", "PDF_TEXT", 1, { netCents: 1000, taxCents: 190 }), row("a", "AI", 2, { grossCents: 1195 })]);
    expect(bad.plausible).toBe(false);
    expect(bad.hints).toContain("SUM_MISMATCH");
  });

  it("IBAN aus der KI gilt als unbestaetigt, aus Datei oder Text nicht", () => {
    expect(mergeSuggestions([row("a", "AI", 1, { iban: "DE89370400440532013000" })]).ibanUnconfirmed).toBe(true);
    expect(mergeSuggestions([row("p", "PDF_TEXT", 1, { iban: "DE89370400440532013000" })]).ibanUnconfirmed).toBe(false);
    expect(mergeSuggestions([row("e", "EINVOICE", 1, { iban: "DE89370400440532013000" }), row("a", "AI", 2, { iban: "DE02120300000000202051" })]).ibanUnconfirmed).toBe(false);
    expect(mergeSuggestions([row("a", "AI", 1, { number: "1" })]).ibanUnconfirmed).toBe(false);
  });

  it("ohne Zeilen: nichts, plausibel", () => {
    expect(mergeSuggestions([])).toEqual({ fields: {}, hints: [], plausible: true, ibanUnconfirmed: false });
  });

  it("unvollstaendig, wenn Lieferant, Datum oder Brutto fehlt", () => {
    const full = { supplierName: "A", issueDate: "2416-01-01", grossCents: 100 };
    expect(isIncompleteSuggestion(mergeSuggestions([row("a", "AI", 1, full)]))).toBe(false);
    expect(isIncompleteSuggestion(mergeSuggestions([row("a", "AI", 1, { ...full, grossCents: null })]))).toBe(true);
    expect(isIncompleteSuggestion(mergeSuggestions([row("a", "AI", 1, { ...full, supplierName: null })]))).toBe(true);
    expect(isIncompleteSuggestion(mergeSuggestions([]))).toBe(true);
  });
});
