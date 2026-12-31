import { describe, expect, it } from "vitest";
import { fixOcrLine, isValidGermanVatNumber, linesFromTsv } from "@/domain/incoming/extract/ocr-text";

/** Zeile der TSV-Ausgabe von tesseract: level page block par line word left top width height conf text. */
const word = (line: number, left: number, text: string, conf = 95, height = 20) => `5\t1\t1\t1\t${line}\t1\t${left}\t${line * 30}\t${text.length * 10}\t${height}\t${conf}\t${text}`;
const tsv = (...rows: string[]) => ["level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext", ...rows].join("\n");

describe("Text der Texterkennung", () => {
  it("setzt Woerter zu Zeilen zusammen und zaehlt sicher gelesene Woerter", () => {
    const r = linesFromTsv(tsv(word(1, 100, "SUMME"), word(1, 300, "8,40"), word(2, 100, "BAR"), word(2, 300, "10,00", 60)));
    expect(r.lines).toEqual(["SUMME 8,40", "BAR 10,00"]);
    expect(r.sureWords).toBe(3);
  });

  it("sortiert Papierkanten und Bildrauschen aus, behaelt aber das Eurozeichen am Zeilenende", () => {
    const r = linesFromTsv(
      tsv(word(1, 5, "|", 30, 60), word(1, 100, "SUMME"), word(1, 300, "8,40"), word(1, 400, "€", 40), word(2, 5, "||", 20, 60), word(2, 100, "Datum"), word(3, 100, "~", 10), word(3, 120, "wx", 12)),
    );
    expect(r.lines).toEqual(["SUMME 8,40 €", "Datum"]);
  });

  it.each([
    ["Rueckgeld 10, 00", "Rueckgeld 10,00"],
    ["zu zahlen 1O,5O EUR", "zu zahlen 10,50 EUR"],
    ["Summe EUR l2,40", "Summe EUR 12,40"],
    ["Gesamt 68.43 €", "Gesamt 68,43 €"],
    ["Datum: O3.12.2O26", "Datum: 03.12.2026"],
    ["IBAN: DEO2 12O3 0000 0000 2020 51", "IBAN: DE02 1203 0000 0000 2020 51"],
    ["UID Nr. DE1234S6788", "UID Nr. DE1234S6788"],
  ])("korrigiert eindeutige Lesefehler: %s", (raw, fixed) => {
    expect(fixOcrLine(raw)).toBe(fixed);
  });

  it.each(["Uhrzeit 10.32 Uhr", "Datum 14.11.2026", "Artikel LOL OOO", "Oel 5W.40", "Tel. 0511 12.34"])("laesst alles andere stehen: %s", (raw) => {
    expect(fixOcrLine(raw)).toBe(raw);
  });

  it("uebernimmt USt-IdNr. und IBAN nur mit richtiger Pruefziffer", () => {
    expect(isValidGermanVatNumber("123456788")).toBe(true);
    expect(isValidGermanVatNumber("123456789")).toBe(false);
    expect(fixOcrLine("USt-IdNr. DE123456788")).toBe("USt-IdNr. DE123456788");
    expect(fixOcrLine("USt-IdNr. DE123456789")).toBe("USt-IdNr.");
    expect(fixOcrLine("IBAN DEO2 12O3 0000 0000 2020 52")).toBe("IBAN DEO2 12O3 0000 0000 2020 52");
  });
});
