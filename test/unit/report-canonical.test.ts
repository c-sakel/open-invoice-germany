/**
 * Kanonische Werte der Meldungen (rein): sortierte Schlüssel (Code-Einheiten, unabhängig von der Einfügereihenfolge und
 * vom Gebietsschema), nur ganze Cent bzw. Texte, SHA-256 reproduzierbar; Quell-Hash über sortierte (Journal-Id,
 * contentSha256) und Entscheidungs-Ids; Differenz je Schlüssel (fehlend = 0); Schlüsselbeschreibung je Meldungsart.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, diffValues, parseCanonicalValues, sha256Hex, sourceHash, valuesSha256 } from "@/domain/accounting/report/canonical";
import { describeValueKey, formDeviation, formUnitOf } from "@/domain/accounting/report/snapshot";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe("canonicalJson / valuesSha256", () => {
  it("sortiert Schlüssel unabhängig von der Einfügereihenfolge", () => {
    const a = canonicalJson({ "Z13.Kz81": 100_000, "Z13.Steuer": 19_000, Z37: 19_000 });
    const b = canonicalJson({ Z37: 19_000, "Z13.Steuer": 19_000, "Z13.Kz81": 100_000 });
    expect(a).toBe(b);
    expect(a).toBe('{"Z13.Kz81":100000,"Z13.Steuer":19000,"Z37":19000}');
    expect(valuesSha256({ Z37: 19_000, "Z13.Kz81": 100_000, "Z13.Steuer": 19_000 })).toBe(sha(a));
  });

  it("ordnet ganzzahlige Schlüssel als Text (nicht wie JSON.stringify numerisch vorn)", () => {
    expect(canonicalJson({ "9": 1, "10": 2, a: 3 })).toBe('{"10":2,"9":1,"a":3}');
  });

  it("ordnet nach Code-Einheiten, nicht nach Gebietsschema", () => {
    expect(canonicalJson({ b: 1, B: 2, a: 3, Ä: 4 })).toBe('{"B":2,"a":3,"b":1,"Ä":4}');
  });

  it("lässt nur ganze Cent (sicherer Bereich) und Texte zu", () => {
    expect(canonicalJson({ "FR12345678901.L": -500, note: "x" })).toBe('{"FR12345678901.L":-500,"note":"x"}');
    expect(() => canonicalJson({ a: 1.5 })).toThrow();
    expect(() => canonicalJson({ a: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson({ "": 1 })).toThrow();
  });

  it("leere Werte haben einen festen Hash", () => {
    expect(canonicalJson({})).toBe("{}");
    expect(valuesSha256({})).toBe(sha("{}"));
    expect(sha256Hex("{}")).toBe(sha("{}"));
  });

  it("parseCanonicalValues liest kanonische Werte zurück und lehnt Verschachtelung oder Kommazahlen ab", () => {
    const json = canonicalJson({ "Z10.Kz10": 1, "Z13.Kz81": 100_000 });
    expect(parseCanonicalValues(json)).toEqual({ "Z10.Kz10": 1, "Z13.Kz81": 100_000 });
    expect(canonicalJson(parseCanonicalValues(json))).toBe(json);
    expect(() => parseCanonicalValues('{"a":{"b":1}}')).toThrow();
    expect(() => parseCanonicalValues('{"a":1.25}')).toThrow();
    expect(() => parseCanonicalValues("[1]")).toThrow();
    expect(() => parseCanonicalValues("kein json")).toThrow();
  });
});

describe("sourceHash", () => {
  const e1 = { id: "a1", contentSha256: "1".repeat(64) };
  const e2 = { id: "b2", contentSha256: "2".repeat(64) };

  it("unabhängig von der Reihenfolge, Dubletten zählen einmal", () => {
    expect(sourceHash([e2, e1], ["d2", "d1"])).toBe(sourceHash([e1, e2, e1], ["d1", "d2", "d2"]));
  });

  it("ändert sich mit Inhalts-Hash, Buchungsmenge und Entscheidungen", () => {
    const base = sourceHash([e1, e2], []);
    expect(sourceHash([e1, { ...e2, contentSha256: "3".repeat(64) }], [])).not.toBe(base);
    expect(sourceHash([e1], [])).not.toBe(base);
    expect(sourceHash([e1, e2], ["d1"])).not.toBe(base);
    expect(sourceHash([], [])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gleiche Buchung mit zwei Inhalts-Hashes ist ein Programmierfehler", () => {
    expect(() => sourceHash([e1, { ...e1, contentSha256: "9".repeat(64) }], [])).toThrow();
  });
});

describe("diffValues", () => {
  it("liefert Differenzen je Schlüssel (fehlend = 0), sortiert, ohne gleiche Werte und ohne ignorierte Schlüssel", () => {
    const snap = { "Z13.Kz81": 100_000, "Z13.Steuer": 19_000, "Z10.Kz10": 1, Z45: 0 };
    const cur = { "Z13.Kz81": 110_000, "Z13.Steuer": 20_900, "Z38.Kz66": 500 };
    expect(diffValues(snap, cur, new Set(["Z10.Kz10"]))).toEqual([
      { key: "Z13.Kz81", snapshotCents: 100_000, currentCents: 110_000, diffCents: 10_000 },
      { key: "Z13.Steuer", snapshotCents: 19_000, currentCents: 20_900, diffCents: 1_900 },
      { key: "Z38.Kz66", snapshotCents: null, currentCents: 500, diffCents: 500 },
    ]);
    expect(diffValues(snap, { ...snap })).toEqual([]);
    expect(diffValues({ a: 0 }, {})).toEqual([]);
    expect(diffValues({ a: 5 }, {})).toEqual([{ key: "a", snapshotCents: 5, currentCents: null, diffCents: -5 }]);
  });
});

describe("describeValueKey", () => {
  it("USt-VA: Zeile + Kennzahl, Steuerspalte, Rechenzeile, Kennzahl ohne Formular", () => {
    expect(describeValueKey("USTVA", "Z13.Kz81", 2026)).toMatchObject({ line: 13, kz: 81, column: null });
    expect(describeValueKey("USTVA", "Z13.Steuer", 2026)).toMatchObject({ line: 13, kz: null, column: "Steuer" });
    expect(describeValueKey("USTVA", "Z50.Kz83", 2026)).toMatchObject({ line: 50, kz: 83 });
    expect(describeValueKey("USTVA", "Z37", 2026)).toMatchObject({ line: 37, kz: null });
    expect(describeValueKey("USTVA", "Kz81.Bemessung", null)).toMatchObject({ line: null, kz: 81, column: "Bemessung" });
    expect(describeValueKey("SVZ", "Kz38", null)).toMatchObject({ line: null, kz: 38 });
  });

  it("EÜR: Zeile + Spalte mit Kennzahl aus der Formulartabelle (Kennzahl allein nicht eindeutig)", () => {
    const abz = describeValueKey("EUER", "Z15:ABZ", 2026);
    expect(abz).toMatchObject({ line: 15, column: "ABZ" });
    expect(abz.kz).not.toBeNull();
    expect(describeValueKey("EUER", "Z68:NICHT_ABZ", 2026)).toMatchObject({ line: 68, column: "NICHT_ABZ", kz: 168 });
    expect(describeValueKey("EUER", "S:BE_UMSATZ", null)).toMatchObject({ line: null, euerKey: "BE_UMSATZ" });
    expect(describeValueKey("EUER", "K:OVERPAID", 2026)).toMatchObject({ clarification: "OVERPAID" });
    expect(describeValueKey("EUER", "P:WITHDRAWAL", 2026)).toMatchObject({ line: 107 });
  });

  it("ZM: USt-IdNr. und Art", () => {
    expect(describeValueKey("ZM", "FR12345678901.L", null)).toMatchObject({ vatId: "FR12345678901", zmKind: "L" });
    expect(describeValueKey("ZM", "EL123456789.S", null)).toMatchObject({ vatId: "EL123456789", zmKind: "S" });
    expect(describeValueKey("ZM", "K:ZM_VAT_ID_MISSING.MISSING.L.RE-1", null)).toMatchObject({ clarification: "ZM_VAT_ID_MISSING" });
  });
});

describe("formUnitOf / formDeviation", () => {
  it("Bemessungsgrundlagen der USt-VA, Sondervorauszahlung (Kz 38) und ZM-Beträge in vollen Euro, Steuer, Rechenzeilen und EÜR in Cent", () => {
    expect(formUnitOf("USTVA", "Z13.Kz81", 2026)).toBe("EURO");
    expect(formUnitOf("USTVA", "Z19.Kz41", 2026)).toBe("EURO");
    expect(formUnitOf("USTVA", "Z30.Kz46", 2026)).toBe("EURO");
    expect(formUnitOf("USTVA", "Z30.Kz47", 2026)).toBe("CENT");
    expect(formUnitOf("USTVA", "Z13.Steuer", 2026)).toBe("CENT");
    expect(formUnitOf("USTVA", "Z38.Kz66", 2026)).toBe("CENT");
    expect(formUnitOf("USTVA", "Z50.Kz83", 2026)).toBe("CENT");
    expect(formUnitOf("USTVA", "Z37", 2026)).toBe("CENT");
    expect(formUnitOf("USTVA", "Kz81.Bemessung", null)).toBe("EURO");
    expect(formUnitOf("USTVA", "Kz81.Steuer", null)).toBe("CENT");
    expect(formUnitOf("ZM", "FR12345678901.L", null)).toBe("EURO");
    expect(formUnitOf("ZM", "K:ZM_VAT_ID_MISSING.MISSING.L.RE-1", null)).toBe("CENT");
    expect(formUnitOf("EUER", "Z15:ABZ", 2026)).toBe("CENT");
    expect(formUnitOf("SVZ", "Kz38", null)).toBe("EURO");
    expect(formUnitOf("SVZ", "Z9.Kz38", 2027)).toBe("EURO");
  });

  it("Euro-Differenz nach Abschneiden der Cent wie in der Anzeige (Kz 81: 1.000,40 -> 1.000,90 ohne Wirkung)", () => {
    expect(formDeviation("USTVA", { key: "Z13.Kz81", snapshotCents: 100_040, currentCents: 100_090, diffCents: 50 }, 2026)).toEqual({ unit: "EURO", formDiff: 0, affectsForm: false });
    expect(formDeviation("USTVA", { key: "Z13.Kz81", snapshotCents: 100_090, currentCents: 100_100, diffCents: 10 }, 2026)).toEqual({ unit: "EURO", formDiff: 1, affectsForm: true });
    expect(formDeviation("USTVA", { key: "Z13.Kz81", snapshotCents: null, currentCents: -99, diffCents: -99 }, 2026)).toEqual({ unit: "EURO", formDiff: 0, affectsForm: false });
    expect(formDeviation("USTVA", { key: "Z13.Steuer", snapshotCents: 19_000, currentCents: 19_001, diffCents: 1 }, 2026)).toEqual({ unit: "CENT", formDiff: 1, affectsForm: true });
    expect(formDeviation("ZM", { key: "AT123456789.S", snapshotCents: 5_000, currentCents: 5_099, diffCents: 99 }, null)).toEqual({ unit: "EURO", formDiff: 0, affectsForm: false });
  });
});
