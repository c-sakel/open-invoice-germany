/** Lernregeln der Buchungsvorschläge (rein): Mehrheit der letzten fünf, Text, Zahlweg, Stichwörter, Begründung. */
import { describe, expect, it } from "vitest";
import { keywordCategory, keywordsOf, learnPayment, learnPostings, mergedLines, mostFrequent, onlyAcquisitions, reasonText, type LearnBooking, type LearnBookingLine } from "@/domain/accounting/incoming/learn";

const usable = new Set(["SOFTWARE", "BUEROBEDARF", "FACHLITERATUR", "BEWIRTUNG_ABZ", "BEWIRTUNG_NICHT_ABZ", "FREMDLEISTUNG", "SONSTIGER_AUFWAND"]);
const line = (categoryKey: string, taxCode = "VST19", netCents = 1000, text: string | null = null): LearnBookingLine => ({ categoryKey, taxCode, netCents, text });
const booking = (...lines: LearnBookingLine[]): LearnBooking => ({ lines, payment: null });
/** Neueste zuerst. */
const learn = (bookings: LearnBooking[], small = false) => learnPostings(bookings, usable, small);

describe("Kontierung aus den letzten Buchungen", () => {
  it("eine Ausnahme prägt nicht: die Mehrheit gewinnt, auch wenn die Ausnahme die neueste ist", () => {
    const r = learn([booking(line("BUEROBEDARF")), booking(line("SOFTWARE")), booking(line("SOFTWARE"))]);
    expect(r.main).toMatchObject({ categoryKey: "SOFTWARE", taxCode: "VST19", count: 2, total: 3 });
    expect(r.lines).toEqual([r.main]);
  });

  it("Gleichstand: die neueste; ohne Buchung nichts", () => {
    expect(learn([booking(line("BUEROBEDARF")), booking(line("SOFTWARE"))]).main).toMatchObject({ categoryKey: "BUEROBEDARF", count: 1, total: 2 });
    expect(learn([])).toEqual({ lines: [], main: null });
  });

  it("nur die letzten fünf zählen", () => {
    const alt = Array.from({ length: 6 }, () => booking(line("SOFTWARE")));
    const neu = Array.from({ length: 3 }, () => booking(line("BUEROBEDARF")));
    expect(learn([...neu, ...alt]).main).toMatchObject({ categoryKey: "BUEROBEDARF", count: 3, total: 5 });
  });

  it("je Steuersatz getrennt, je Buchung zählt die größte Zeile eines Satzes", () => {
    const r = learn([
      booking(line("BUEROBEDARF", "VST19", 9000), line("SOFTWARE", "VST19", 100), line("FACHLITERATUR", "VST7", 500)),
      booking(line("BUEROBEDARF", "VST19", 5000)),
    ]);
    expect(r.lines.map((l) => [l.categoryKey, l.taxCode, l.count, l.total])).toEqual([
      ["BUEROBEDARF", "VST19", 2, 2],
      ["FACHLITERATUR", "VST7", 1, 1],
    ]);
    expect(r.main?.categoryKey).toBe("BUEROBEDARF");
  });

  it("Bewirtung 70/30 zählt als eine Zeile; Text der Bewirtung wird nie übernommen", () => {
    const meal = booking(line("BEWIRTUNG_ABZ", "VST19", 700, "Essen mit Muster"), line("BEWIRTUNG_NICHT_ABZ", "VST19", 300, "Essen mit Muster"));
    expect(mergedLines(meal.lines)).toEqual([line("BEWIRTUNG_ABZ", "VST19", 1000, "Essen mit Muster")]);
    const { main } = learn([meal, meal]);
    expect(main).toMatchObject({ categoryKey: "BEWIRTUNG_ABZ", netCents: 1000, count: 2 });
    expect(main).not.toHaveProperty("text");
    // Allein gebuchte nicht abziehbare Bewirtung bleibt, was sie ist.
    expect(mergedLines([line("BEWIRTUNG_NICHT_ABZ")])[0]!.categoryKey).toBe("BEWIRTUNG_NICHT_ABZ");
  });

  it("Aufteilung auf mehrere Zeilen derselben Kategorie wird summiert", () => {
    expect(mergedLines([line("SOFTWARE", "VST19", 100, null), line("SOFTWARE", "VST19", 200, "Lizenz"), line("SOFTWARE", "VST7", 5)])).toEqual([line("SOFTWARE", "VST19", 300, "Lizenz"), line("SOFTWARE", "VST7", 5)]);
  });

  it("Text erst ab zwei gleichen und nur, wenn eindeutig", () => {
    const t = (...texts: (string | null)[]) => learn(texts.map((x) => booking(line("SOFTWARE", "VST19", 100, x)))).main?.text;
    expect(t("Lizenz")).toBeUndefined();
    expect(t("Lizenz", "Lizenz ")).toBe("Lizenz");
    expect(t("Lizenz", "Hosting")).toBeUndefined();
    expect(t("A", "B", "A", "B")).toBeUndefined();
    expect(t("Sonderfall", "Lizenz", "Lizenz")).toBe("Lizenz");
  });

  it("archivierte Kategorien und Ausgangsschlüssel zählen nicht", () => {
    expect(learnPostings([booking(line("ALT")), booking(line("SOFTWARE", "UST19"))], usable, false)).toEqual({ lines: [], main: null });
    expect(learn([booking(line("ALT")), booking(line("ALT")), booking(line("SOFTWARE"))]).main).toMatchObject({ categoryKey: "SOFTWARE", count: 1, total: 1 });
  });

  it("nur ig. Erwerb: eine Zeile nach § 13b macht die Historie mehrdeutig", () => {
    const ware = booking(line("BUEROBEDARF", "IGE19"), line("BUEROBEDARF", "VST0"));
    expect(onlyAcquisitions([ware, booking(line("FACHLITERATUR", "IGE7"))])).toBe(true);
    expect(onlyAcquisitions([ware, booking(line("SOFTWARE", "IGE19", 900), line("SOFTWARE", "RC13B_EU", 1))])).toBe(false);
    expect(onlyAcquisitions([booking(line("SOFTWARE"))])).toBe(false);
  });

  it("Kleinunternehmer: nie Vorsteuer aus der Historie", () => {
    expect(learn([booking(line("SOFTWARE")), booking(line("SOFTWARE", "VST_NICHT_ABZ"))], true).main).toMatchObject({ taxCode: "VST_NICHT_ABZ", count: 2, total: 2 });
  });
});

describe("Zahlweg", () => {
  const paid = (method: "OPEN" | "BANK" | "CASH" | "PRIVATE", accountNumber: number | null): LearnBooking => ({ lines: [], payment: { method, accountNumber } });
  it("der häufigste, bei Gleichstand der neueste, unbekannte zählen nicht", () => {
    expect(learnPayment([paid("CASH", 1000), paid("BANK", 1200), paid("BANK", 1200)])).toEqual({ method: "BANK", accountNumber: 1200 });
    expect(learnPayment([paid("PRIVATE", 1890), paid("OPEN", null)])).toEqual({ method: "PRIVATE", accountNumber: 1890 });
    expect(learnPayment([booking(line("SOFTWARE")), paid("OPEN", null)])).toEqual({ method: "OPEN", accountNumber: null });
    expect(learnPayment([booking(line("SOFTWARE"))])).toBeNull();
  });
});

describe("Stichwörter", () => {
  const b = (categoryKey: string, ...texts: string[]) => ({ categoryKey, words: keywordsOf(texts) });
  const earlier = [b("BUEROBEDARF", "Kopierpapier weiß"), b("BUEROBEDARF", "Kopierpapier A4, Ordner"), b("SOFTWARE", "Wartung Ordner"), b("SOFTWARE", "Wartung")];

  it("nur Wörter ab vier Buchstaben, ohne Füllwörter und Zahlen", () => {
    expect([...keywordsOf(["Rechnung Nr. 4711: 500 Blatt Kopierpapier, A4", null, "KOPIERPAPIER"])]).toEqual(["blatt", "kopierpapier"]);
  });

  it("eindeutig: gleiche Kategorie in mindestens zwei Buchungen", () => {
    expect(keywordCategory(keywordsOf(["Kopierpapier"]), earlier, usable)).toEqual({ categoryKey: "BUEROBEDARF", words: ["kopierpapier"] });
  });

  it("mehrdeutig, einmalig, unbekannt, archiviert oder Auffangkategorie: kein Vorschlag", () => {
    expect(keywordCategory(keywordsOf(["Ordner"]), earlier, usable)).toBeNull(); // zwei Kategorien
    expect(keywordCategory(keywordsOf(["weiß"]), earlier, usable)).toBeNull(); // nur einmal
    expect(keywordCategory(keywordsOf(["Kopierpapier und Wartung"]), earlier, usable)).toBeNull(); // Wörter zeigen auseinander
    expect(keywordCategory(keywordsOf(["Blumen"]), earlier, usable)).toBeNull();
    expect(keywordCategory(keywordsOf(["Kopierpapier"]), earlier, new Set(["SOFTWARE"]))).toBeNull();
    const fallback = [b("SONSTIGER_AUFWAND", "Blumen"), b("SONSTIGER_AUFWAND", "Blumen")];
    expect(keywordCategory(keywordsOf(["Blumen"]), fallback, usable)).toBeNull();
  });
});

describe("Begründung", () => {
  it("nennt Merkmal und Anzahl; Name und Stichwörter mit Prüfhinweis", () => {
    expect(reasonText({ type: "HISTORY", kind: "CONTACT", count: 3, total: 3 })).toBe("wie bei den letzten 3 Belegen dieses Lieferanten");
    expect(reasonText({ type: "HISTORY", kind: "VAT", count: 4, total: 5 })).toBe("wie bei 4 der letzten 5 Belege dieses Lieferanten");
    expect(reasonText({ type: "HISTORY", kind: "VAT", count: 1, total: 1 })).toBe("wie beim letzten Beleg dieses Lieferanten");
    expect(reasonText({ type: "HISTORY", kind: "IBAN", count: 2, total: 2 })).toBe("gleiche IBAN, wie bei den letzten 2 Belegen");
    expect(reasonText({ type: "HISTORY", kind: "NAME", count: 2, total: 2 })).toBe("gleicher Name, bitte prüfen");
    expect(reasonText({ type: "PINNED", kind: "CONTACT" })).toBe("feste Vorgabe für diesen Lieferanten");
    expect(reasonText({ type: "KEYWORDS", words: ["kopierpapier"] })).toBe("gleiche Wörter wie in früheren Buchungen (kopierpapier), bitte prüfen");
  });
  it("mostFrequent meldet Gleichstand", () => {
    expect(mostFrequent(["a", "b", "b"], String)).toEqual({ item: "b", count: 2, tied: false });
    expect(mostFrequent(["a", "b"], String)).toEqual({ item: "a", count: 1, tied: true });
    expect(mostFrequent([], String)).toBeNull();
  });
});
