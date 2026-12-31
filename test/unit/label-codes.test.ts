/** Strichcodes, Pruefziffern, Bogenmasse und Aufteilung eines Etiketts. */
import { describe, expect, it } from "vitest";
import { barModules } from "@/lib/label/bars";
import { canEncodeCode128, code128, code128Values } from "@/lib/label/code128";
import { ean } from "@/lib/label/ean";
import { gtinCheckDigit, gtinProblem } from "@/lib/gtin";
import { LABEL_TEMPLATES, slotPosition, templateProblem } from "@/lib/label/templates";
import { layoutLabel, type LabelContent, type TextMark } from "@/lib/label/label-layout";
import { locationSeries, suggestLocationCode } from "@/lib/label/location-code";
import { customTemplateSchema, labelRequestSchema } from "@/schemas/labels";

describe("Code 128", () => {
  it("Satz B: bekanntes Beispiel „Wikipedia“ mit Pruefzeichen 88", () => {
    expect(code128Values("Wikipedia")).toEqual([104, 55, 73, 75, 73, 80, 69, 68, 73, 65, 88]);
  });
  it("Satz C: reine Ziffern paarweise, Pruefsumme von Hand gerechnet", () => {
    // 105 + 12*1 + 34*2 + 56*3 = 353, Rest 353 mod 103 = 44
    expect(code128Values("123456")).toEqual([105, 12, 34, 56, 44]);
    expect(code128Values("00")).toEqual([105, 0, 105 % 103]);
  });
  it("wechselt zwischen B und C, wo es kuerzer ist", () => {
    // ART-000123: Start B, A R T -, Wechsel C, 00 01 23
    expect(code128Values("ART-000123").slice(0, -1)).toEqual([104, 33, 50, 52, 13, 99, 0, 1, 23]);
    expect(code128Values("12345").slice(0, -1)).toEqual([105, 12, 34, 100, 21]);
    expect(code128Values("A12B").slice(0, -1)).toEqual([104, 33, 17, 18, 34]);
    expect(code128Values("A12345").slice(0, -1)).toEqual([104, 33, 17, 99, 23, 45]);
  });
  it("jedes Zeichen 11 Module, Stopp 13; Striche und Luecken wechseln sich ab", () => {
    for (const text of ["A", "RAF-01", "1234567890", "~ !"]) {
      const bars = code128(text);
      expect(barModules(bars)).toBe(code128Values(text).length * 11 + 13);
      expect(bars.widths.length % 2).toBe(1);
      expect(bars.widths.every((w) => w >= 1 && w <= 4)).toBe(true);
    }
  });
  it("Umlaute, Steuerzeichen und Leeres gehen nicht", () => {
    for (const bad of ["Ä1", "a\tb", ""]) {
      expect(canEncodeCode128(bad)).toBe(false);
      expect(() => code128(bad)).toThrow();
    }
  });
});

describe("EAN und GTIN", () => {
  it("Pruefziffern bekannter Nummern", () => {
    expect(gtinCheckDigit("400638133393")).toBe(1);
    expect(gtinCheckDigit("9638507")).toBe(4);
    expect(gtinCheckDigit("03600029145")).toBe(2);
    expect(gtinProblem("4006381333931")).toBeNull();
    expect(gtinProblem("4006381333930")).toMatch(/Prüfziffer/);
    expect(gtinProblem("12345")).toMatch(/8, 12, 13 oder 14/);
  });
  it("EAN-13: 95 Module, Muster der ersten Ziffer 4 (LGLLGG)", () => {
    const code = ean("4006381333931");
    expect(code?.digits).toBe("4006381333931");
    expect(barModules(code!.bars)).toBe(95);
    const modules = code!.bars.widths.map((w, i) => (i % 2 === 0 ? "1" : "0").repeat(w)).join("");
    expect(modules).toBe("10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101");
  });
  it("EAN-8: 67 Module; UPC-A wird EAN-13 mit fuehrender Null; GTIN-14 und falsche Nummern haben keinen EAN-Code", () => {
    expect(barModules(ean("96385074")!.bars)).toBe(67);
    expect(ean("036000291452")?.digits).toBe("0036000291452");
    expect(ean("14006381333938")).toBeNull();
    expect(ean("4006381333930")).toBeNull();
  });
});

describe("Etikettenvorlagen", () => {
  it.each(LABEL_TEMPLATES.map((t) => [t.key, t] as const))("%s: alle Etiketten liegen auf dem Blatt und ueberlappen nicht", (_key, t) => {
    expect(templateProblem(t)).toBeNull();
    const last = slotPosition(t, t.cols * t.rows - 1);
    expect(last.x + t.w).toBeLessThanOrEqual(t.pageW + 0.01);
    expect(last.y + t.h).toBeLessThanOrEqual(t.pageH + 0.01);
    if (!t.roll) {
      // Rand links gleich rechts, oben gleich unten (hoechstens 2 mm Unterschied): so sind die Bogen gestanzt.
      expect(Math.abs(t.pageW - (last.x + t.w) - t.left)).toBeLessThanOrEqual(2);
      expect(Math.abs(t.pageH - (last.y + t.h) - t.top)).toBeLessThanOrEqual(2);
      expect(t.name).toMatch(/^passend für Avery Zweckform /);
    }
  });
  it("Schluessel sind eindeutig", () => {
    expect(new Set(LABEL_TEMPLATES.map((t) => t.key)).size).toBe(LABEL_TEMPLATES.length);
  });
  it("eigene Masse: passt nicht aufs Blatt wird mit Grund abgelehnt", () => {
    const base = { pageW: 210, pageH: 297, w: 70, h: 37, cols: 3, rows: 8, left: 0, top: 0, gapX: 0, gapY: 0 };
    expect(customTemplateSchema.safeParse(base).success).toBe(true);
    expect(customTemplateSchema.safeParse({ ...base, gapX: 5 }).error?.issues[0].message).toBe("Die Etiketten sind zusammen 220 mm breit, das Blatt nur 210 mm.");
    expect(customTemplateSchema.safeParse({ ...base, rows: 9 }).error?.issues[0].message).toMatch(/333 mm hoch/);
  });
  it("Auftrag: leer, zu viel und nichts angehakt wird abgelehnt, das Testblatt braucht keine Auswahl", () => {
    const show = { name: true, number: false, price: false, qr: false, barcode: false, place: false };
    const none = { name: false, number: false, price: false, qr: false, barcode: false, place: false };
    const item = { kind: "PRODUCT", id: "p1", count: 500 };
    expect(labelRequestSchema.safeParse({ items: [], show, template: "L7160" }).success).toBe(false);
    expect(labelRequestSchema.safeParse({ items: [item, item, item], show, template: "L7160" }).success).toBe(false);
    expect(labelRequestSchema.safeParse({ items: [item], show: none, template: "L7160" }).success).toBe(false);
    expect(labelRequestSchema.safeParse({ items: [item], show, template: "eigene" }).success).toBe(false);
    expect(labelRequestSchema.safeParse({ items: [item], show, template: "L9999" }).success).toBe(false);
    expect(labelRequestSchema.safeParse({ items: [], show: none, template: "L7160", test: true }).success).toBe(true);
  });
});

describe("Aufteilung", () => {
  const measure = (text: string, size: number) => text.length * size * 0.5;
  const qr = { size: 33, isDark: (r: number, c: number) => (r + c) % 2 === 0 };
  const content: LabelContent = { title: "Sechskantschraube M8 x 40 verzinkt", number: "ART-00012", price: "12,34 €", place: "Regal A", qr, barcode: { bars: code128("ART-00012"), text: "ART-00012", minModuleMm: 0.19 } };

  it.each(LABEL_TEMPLATES.map((t) => [t.key, t] as const))("%s: nichts ragt ueber das Etikett", (_key, t) => {
    const { marks } = layoutLabel(content, t.w, t.h, measure);
    for (const m of marks) {
      if (m.kind === "area") for (let i = 0; i < m.rects.length; i += 4) {
        expect(m.rects[i]).toBeGreaterThanOrEqual(0.9);
        expect(m.rects[i + 1]).toBeGreaterThanOrEqual(0.9);
        expect(m.rects[i] + m.rects[i + 2]).toBeLessThanOrEqual(t.w - 0.9);
        expect(m.rects[i + 1] + m.rects[i + 3]).toBeLessThanOrEqual(t.h - 0.9);
      }
      if (m.kind === "text") {
        expect(m.x).toBeGreaterThanOrEqual(0.9);
        expect(m.x + m.width).toBeLessThanOrEqual(t.w - 0.9);
        expect(m.y).toBeLessThanOrEqual(t.h - 0.9);
      }
    }
  });

  it("auf dem kleinsten Bogen fallen Codes weg und werden gemeldet", () => {
    const { dropped } = layoutLabel(content, 25.4, 10, measure);
    expect(dropped).toEqual(expect.arrayContaining(["qr", "barcode"]));
  });
  it("die Nummer steht nicht doppelt: unter dem Strichcode reicht sie, beim Lagerort bleibt sie gross", () => {
    const texts = (c: LabelContent) => layoutLabel(c, 99.1, 38.1, measure).marks.filter((m): m is TextMark => m.kind === "text").map((m) => m.text);
    expect(texts(content).filter((t) => t === "ART-00012")).toHaveLength(1);
    expect(texts({ ...content, numberFirst: true }).filter((t) => t === "ART-00012")).toHaveLength(2);
  });
  it("eine kurze Nummer am Ende steht nie allein in der Zeile", () => {
    const lines = layoutLabel({ title: "Regal A, Fach 12", number: "RAF-12", numberFirst: true, qr }, 63.5, 38.1, measure).marks.flatMap((m) => (m.kind === "text" ? [m.text] : []));
    expect(lines).toEqual(["RAF-12", "Regal A,", "Fach 12"]);
  });
  it("ein sehr langer Name wird sichtbar gekuerzt und gemeldet", () => {
    const { marks, dropped } = layoutLabel({ title: "Sehr langer Artikelname ".repeat(20) }, 45.7, 21.2, measure);
    expect(dropped).toEqual(["text"]);
    expect(marks.some((m) => m.kind === "text" && m.text.endsWith("…"))).toBe(true);
  });
});

describe("Codes fuer Lagerorte", () => {
  it("Vorschlag aus dem Namen, Reihe mit gleich langen Nummern", () => {
    expect(suggestLocationCode("Regal A, Fach 3")).toBe("RAF-3");
    expect(suggestLocationCode("Außenlager")).toBe("AUSSENLAGE");
    expect(suggestLocationCode(" ")).toBe("");
    expect(locationSeries({ name: "Regal A, Fach", codePrefix: "a", from: 9, to: 10 })).toEqual([{ name: "Regal A, Fach 9", code: "A-09" }, { name: "Regal A, Fach 10", code: "A-10" }]);
  });
});
