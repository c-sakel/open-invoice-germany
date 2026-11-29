import { describe, expect, it } from "vitest";
import { findAmountsDe, parseAmountDe } from "@/domain/incoming/extract/amount-de";

describe("parseAmountDe", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["12,00 €", 1200],
    ["EUR 12,00", 1200],
    ["-5,00", -500],
    ["5,00-", -500],
    ["0,05", 5],
    ["12,5", 1250],
    ["12.50", 1250],
    ["1.234.567,89", 123456789],
    ["  7,00 EUR ", 700],
    ["12,00 € ", 1200],
  ])("%s -> %i", (input, cents) => {
    expect(parseAmountDe(input)).toBe(cents);
  });

  it.each(["1.234", "1,234.56", "12", "abc", "", "1.2.3,00", "12,345", "99999999999999,00", "1 234,56"])("mehrdeutig/ungueltig %j -> null", (input) => {
    expect(parseAmountDe(input)).toBeNull();
  });

  it("findAmountsDe findet nur Betraege mit Komma, keine Daten oder Mengen", () => {
    expect(findAmountsDe("Summe 119,00 EUR davon 19,00")).toEqual([11900, 1900]);
    expect(findAmountsDe("Datum 12.03.2026 Menge 3 Preis 1.299,95")).toEqual([129995]);
    expect(findAmountsDe("Gutschrift -5,00 EUR")).toEqual([-500]);
  });
});
