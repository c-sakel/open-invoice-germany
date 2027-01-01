import { describe, expect, it } from "vitest";
import { bankByCode, searchBanks } from "@/domain/bank-directory/search";
import { BANK_GROUPS, bankGroupOf, fileGuideFor } from "@/domain/bank-directory/groups";
import directory from "@/domain/bank-directory/banks.json";
import { parseFintsUrl } from "@/lib/fints/url-guard";

describe("Bank suchen", () => {
  it("findet über IBAN, Anfang der IBAN, Bankleitzahl und BIC dieselbe Bank", () => {
    const expected = bankByCode("12030000")!;
    expect(expected.name).toMatch(/Kreditbank/);
    expect(searchBanks("DE02 1203 0000 0000 2020 51")).toEqual([expected]);
    expect(searchBanks("DE02 1203 0000")).toEqual([expected]);
    expect(searchBanks("12030000")).toEqual([expected]);
    expect(searchBanks("BYLADEM1001").map((b) => b.bankCode)).toContain("12030000");
  });

  it("eine falsche IBAN findet nichts, zu kurze Eingaben auch nicht", () => {
    expect(searchBanks("DE03 1203 0000 0000 2020 51")).toEqual([]);
    expect(searchBanks(" a ")).toEqual([]);
    expect(searchBanks("---")).toEqual([]);
  });

  it("findet nach Name und Ort, ohne Rücksicht auf Umlaute und Reihenfolge, höchstens zwölf ohne Dopplung", () => {
    expect(searchBanks("köln sparkasse")[0]!.name.toLowerCase()).toContain("sparkasse");
    expect(searchBanks("koeln sparkasse")).toEqual(searchBanks("köln sparkasse"));
    const many = searchBanks("volksbank");
    expect(many).toHaveLength(12);
    expect(new Set(many.map((b) => `${b.name}|${b.city}`)).size).toBe(12);
  });

  it("kennt Anbieter ohne FinTS und PayPal", () => {
    expect(searchBanks("qonto")[0]).toMatchObject({ name: "Qonto", bankCode: null, fintsUrl: null, group: "NEO" });
    expect(searchBanks("paypal")[0]).toMatchObject({ name: "PayPal", group: "PAYPAL" });
  });

  it("jede Adresse im Verzeichnis besteht die Prüfung des Abrufs", () => {
    for (const url of directory.urls) expect(() => parseFintsUrl(url), url).not.toThrow();
  });

  it("ordnet die Gruppe nach Name, sonst nach der Bankleitzahl zu; jede Gruppe hat eine Anleitung", () => {
    expect(bankGroupOf("Sparkasse Musterstadt", null)).toBe("SPARKASSE");
    expect(bankGroupOf("Volksbank Muster", null)).toBe("VR");
    expect(bankGroupOf("Muster Bank", "10090000")).toBe("VR");
    expect(bankGroupOf("Muster Bank", "10050000")).toBe("SPARKASSE");
    expect(bankGroupOf("Muster Bank", "10020000")).toBe("OTHER");
    for (const g of BANK_GROUPS) expect(fileGuideFor(g).steps).toHaveLength(3);
  });
});
