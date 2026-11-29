/** Erfassungsmaske Belege: Vorbelegung nur leerer Felder, Herkunftsmarken, IBAN-Bestätigung, Umwandlung in Kopfdaten. */
import { describe, expect, it } from "vitest";
import { mergeSuggestions, type MergeRow } from "@/domain/incoming/extract/merge";
import { activeMarks, ibanConfirmedAfterEdit, initialMask, maskToManual } from "@/components/incoming/manual-mask";

const IBAN = "DE89370400440532013000";
const sug = (over: Record<string, unknown>) => ({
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
  ...over,
});
const row = (id: string, source: string, suggestion: Record<string, unknown>): MergeRow => ({
  id,
  source,
  status: "OK",
  suggestion: sug(suggestion) as MergeRow["suggestion"],
  hints: [],
  createdAt: new Date("2418-01-01T00:00:00Z"),
});

describe("Vorbelegung", () => {
  const merged = mergeSuggestions([
    row("t", "PDF_TEXT", { supplierName: "Text GmbH", number: "T-1", issueDate: "2418-02-01", grossCents: 11900, taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }] }),
    row("a", "AI", { supplierName: "KI GmbH", iban: IBAN }),
  ]);

  it("füllt nur leere Felder, jedes mit Herkunft; gespeicherte Werte gewinnen ohne Marke", () => {
    const i = initialMask({ supplierName: "Hand GmbH", issueDate: "2418-03-03", grossCents: 5000, currency: "EUR" }, merged, true);
    expect(i.state.supplierName).toBe("Hand GmbH");
    expect(i.origins.supplierName).toBeUndefined();
    expect(i.state.gross).toBe("50,00");
    expect(i.origins.gross).toBeUndefined();
    expect(i.state.number).toBe("T-1");
    expect(i.origins.number).toBe("PDF_TEXT");
    expect(i.origins.iban).toBe("AI");
    expect(i.state.taxes).toEqual([{ rate: "19,00", net: "100,00", tax: "19,00" }]);
  });

  it("ohne Vorbelegung (E-Rechnung) bleibt alles leer; nur ein Ausleseergebnis wird gemeldet, wenn Felder daraus stammen", () => {
    const off = initialMask(null, merged, false);
    expect(off.state.supplierName).toBe("");
    expect(off.origins).toEqual({});
    expect(off.extractionId).toBeNull();
    const on = initialMask(null, merged, true);
    expect(on.state.supplierName).toBe("KI GmbH"); // KI vor PDF-Text
    expect(on.extractionId).toBe("t"); // meiste Felder stammen aus dem PDF-Text
  });

  it("Vorschlags-IBAN ist nie bestätigt; eine gespeicherte bestätigte IBAN bleibt bestätigt", () => {
    expect(initialMask(null, merged, true).state.ibanConfirmed).toBe(false);
    const saved = initialMask({ supplierName: "x", issueDate: "2418-01-01", grossCents: 1, currency: "EUR", iban: IBAN, ibanConfirmed: true }, merged, true);
    expect(saved.state.ibanConfirmed).toBe(true);
    expect(saved.origins.iban).toBeUndefined();
  });

  it("Marke verschwindet bei Änderung des Feldes", () => {
    const i = initialMask(null, merged, true);
    expect(activeMarks(i.state, i).supplierName).toBe("AI");
    expect(activeMarks({ ...i.state, supplierName: "Anders" }, i).supplierName).toBeUndefined();
    expect(activeMarks({ ...i.state, taxes: [] }, i).taxes).toBeUndefined();
    expect(activeMarks({ ...i.state, iban: "DE89 3704 0044 0532 0130 00" }, i).iban).toBe("AI");
  });

  it("eigene IBAN-Eingabe setzt die Bestätigung automatisch, die Vorschlags-IBAN nicht", () => {
    const i = initialMask(null, merged, true);
    expect(ibanConfirmedAfterEdit(IBAN, i)).toBe(false);
    expect(ibanConfirmedAfterEdit("DE02120300000000202051", i)).toBe(true);
    expect(ibanConfirmedAfterEdit("", i)).toBe(false);
    const none = initialMask(null, null, false);
    expect(ibanConfirmedAfterEdit(IBAN, none)).toBe(true);
  });
});

describe("maskToManual", () => {
  const base = { ...initialMask(null, null, false).state, supplierName: " Lieferant ", issueDate: "2418-03-01", gross: "119,00" };

  it("wandelt Beträge, Sätze und IBAN um und lässt Leeres weg", () => {
    const r = maskToManual({ ...base, net: "100,00", tax: "19,00", taxes: [{ rate: "19", net: "100,00", tax: "19,00" }, { rate: "", net: "", tax: "" }], supplierVatId: "de 123 456 789", iban: "de89 3704 0044 0532 0130 00", ibanConfirmed: true });
    expect(r).toEqual({
      ok: true,
      manual: {
        supplierName: "Lieferant",
        issueDate: "2418-03-01",
        grossCents: 11900,
        currency: "EUR",
        supplierVatId: "DE123456789",
        netCents: 10000,
        taxCents: 1900,
        taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }],
        iban: IBAN,
        ibanConfirmed: true,
      },
    });
  });

  it("meldet ungültige Eingaben mit festem Text", () => {
    expect(maskToManual({ ...base, gross: "abc" })).toMatchObject({ ok: false });
    expect(maskToManual({ ...base, taxes: [{ rate: "x", net: "1", tax: "1" }] })).toMatchObject({ ok: false });
    expect(maskToManual({ ...base, iban: "DE00 1234" })).toEqual({ ok: false, error: "Die IBAN ist ungültig (Prüfziffer)." });
  });
});
