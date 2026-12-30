/** Kleinunternehmer (§ 19 UStG): Steuerschema aus den Stammdaten und Endpreise ohne Aufschlag und ohne Steuer. */
import { describe, it, expect } from "vitest";
import { deliveryNoteScheme, effectiveTaxScheme, productPriceForScheme, syncSmallBusiness } from "@/lib/small-business";
import { draftFromDocument, draftReducer, emptyDraft, toDeliveryNotePayload, toDocumentPayload, toInvoicePayload, type DraftState } from "@/lib/editor/draft";
import { computeDraftTotals } from "@/lib/editor/totals";
import { createDocumentSchema, createInvoiceSchema } from "@/schemas";

const product = { id: "p1", name: "Regal", unit: "C62", netPriceCents: 14280, priceIncludesTax: true, taxRate: 19, articleNumber: "A-1" };
const netProduct = { ...product, netPriceCents: 12000, priceIncludesTax: false };
const withProduct = (d: DraftState, p = product) => draftReducer(d, { type: "applyProduct", key: d.lines[0]!.key, product: p });
const setScheme = (d: DraftState, value: DraftState["taxScheme"]) => draftReducer(d, { type: "set", field: "taxScheme", value });

describe("Stammdaten", () => {
  it("das Haekchen Kleinunternehmer gilt auch bei Standardschema Regelbesteuerung", () => {
    expect(effectiveTaxScheme({ smallBusiness: true, defaultTaxScheme: "REGULAR" })).toBe("KLEINUNTERNEHMER");
    expect(effectiveTaxScheme({ smallBusiness: false, defaultTaxScheme: "KLEINUNTERNEHMER" })).toBe("KLEINUNTERNEHMER");
    expect(effectiveTaxScheme({ smallBusiness: false, defaultTaxScheme: "DIFFERENZ" })).toBe("DIFFERENZ");
    expect(effectiveTaxScheme({})).toBe("REGULAR");
    expect(deliveryNoteScheme({ defaultTaxScheme: "DIFFERENZ" })).toBe("REGULAR");
  });
  it("Speichern gleicht beide Felder ab", () => {
    expect(syncSmallBusiness({ smallBusiness: true, defaultTaxScheme: "REGULAR" })).toEqual({ smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER" });
    expect(syncSmallBusiness({ smallBusiness: false, defaultTaxScheme: "KLEINUNTERNEHMER" })).toEqual({ smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER" });
    expect(syncSmallBusiness({ smallBusiness: false, defaultTaxScheme: "REGULAR" })).toEqual({ smallBusiness: false, defaultTaxScheme: "REGULAR" });
  });
});

describe("Preisuebernahme", () => {
  const cents = (netPriceCents: number, taxRate: number, priceIncludesTax: boolean, scheme: string) => productPriceForScheme({ netPriceCents, taxRate, priceIncludesTax }, scheme);
  it("Kleinunternehmer: der gepflegte Endpreis wird nie veraendert", () => {
    for (const p of [1, 999, 14280, 100000]) for (const r of [0, 7, 19]) expect(cents(p, r, true, "KLEINUNTERNEHMER")).toEqual({ unitNetPriceCents: p, unitNetPriceMilliCents: null });
  });
  it("Regelbesteuerung: die Steuer wird aus dem Endpreis herausgerechnet", () => {
    expect(cents(14280, 19, true, "REGULAR")).toEqual({ unitNetPriceCents: 12000, unitNetPriceMilliCents: null });
    expect(cents(999, 19, true, "REGULAR")).toEqual({ unitNetPriceCents: 839, unitNetPriceMilliCents: 839496 });
    expect(cents(1000, 0, true, "REGULAR")).toEqual({ unitNetPriceCents: 1000, unitNetPriceMilliCents: null });
    expect(cents(12000, 19, false, "REGULAR").unitNetPriceCents).toBe(12000);
  });
  it("netto gepflegte Produkte behalten beim Kleinunternehmer ihren Endpreis; § 25a nimmt den vollen Preis", () => {
    expect(cents(12000, 19, false, "KLEINUNTERNEHMER").unitNetPriceCents).toBe(14280);
    expect(cents(14280, 19, true, "DIFFERENZ").unitNetPriceCents).toBe(14280);
  });
  it("sehr grosse Endpreise fallen auf ganze Cent zurueck", () => {
    expect(cents(1_000_000_00, 19, true, "REGULAR")).toEqual({ unitNetPriceCents: 84033613, unitNetPriceMilliCents: null });
  });
});

describe("Editor", () => {
  it("Rechnung: Endpreis des Produkts, ohne USt, mit Pflichthinweis", () => {
    const d = withProduct(emptyDraft("INVOICE", { taxScheme: "KLEINUNTERNEHMER", customerId: "c1" }));
    expect(d.lines[0]!.price).toBe("142,80");
    expect(computeDraftTotals(d)).toMatchObject({ netCents: 14280, taxCents: 0, grossCents: 14280 });
    const p = createInvoiceSchema.parse(toInvoicePayload(d, false));
    expect(p.lines[0]).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0, taxCategory: "E" });
    expect(p.notes).toContain("§ 19");
  });
  it("Endpreis mit Menge 100 weicht hoechstens 1 Cent ab nach dem Wechsel zur Regelbesteuerung", () => {
    let d = withProduct(emptyDraft("INVOICE"), { ...product, netPriceCents: 999 });
    d = draftReducer(d, { type: "setLine", key: d.lines[0]!.key, patch: { quantity: "100" } });
    expect(Math.abs(computeDraftTotals(d).grossCents - 99900)).toBeLessThanOrEqual(1);
  });
  it("Regelbesteuerung: gleicher Endpreis, egal ob netto oder als Endpreis gepflegt", () => {
    expect(computeDraftTotals(withProduct(emptyDraft("INVOICE"))).grossCents).toBe(14280);
    const d = withProduct(emptyDraft("INVOICE"), netProduct);
    expect(d.lines[0]!.price).toBe("120,00");
    expect(computeDraftTotals(d).grossCents).toBe(14280);
  });
  it("Schemawechsel rechnet unveraenderte Produktpreise um, eigene Preise bleiben", () => {
    let d = withProduct(emptyDraft("INVOICE"));
    d = setScheme(d, "KLEINUNTERNEHMER");
    expect(d.lines[0]!.price).toBe("142,80");
    d = setScheme(d, "REVERSE_CHARGE");
    expect(d.lines[0]!.price).toBe("120,00");
    d = draftReducer(d, { type: "setLine", key: d.lines[0]!.key, patch: { price: "99,00" } });
    expect(setScheme(d, "KLEINUNTERNEHMER").lines[0]!.price).toBe("99,00");
  });
  it("ein nicht mehr freigegebener Satz aendert den Endpreis nicht", () => {
    const d = withProduct(emptyDraft("INVOICE", { taxScheme: "KLEINUNTERNEHMER", allowedTaxRates: [0] }), { ...product, taxRate: 7 });
    expect(d.lines[0]!.price).toBe("142,80");
  });
  it("Angebot: Schema, Satz 0 und Hinweis; gespeichertes Schema bleibt beim Bearbeiten", () => {
    const d = withProduct(emptyDraft("DOCUMENT", { taxScheme: "KLEINUNTERNEHMER", customerId: "c1" }));
    const p = createDocumentSchema.parse(toDocumentPayload(d, false));
    expect(p.taxScheme).toBe("KLEINUNTERNEHMER");
    expect(p.lines[0]).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0, taxCategory: "E" });
    expect(p.notes).toContain("§ 19");
    const initial = { id: "q1", kind: "ANGEBOT", customerId: "c1", taxScheme: "KLEINUNTERNEHMER", lines: [] } as unknown as Parameters<typeof draftFromDocument>[0];
    expect(draftFromDocument(initial).taxScheme).toBe("KLEINUNTERNEHMER");
    expect(draftFromDocument({ ...initial, taxScheme: undefined }).taxScheme).toBe("REGULAR");
  });
  it("Lieferschein: Endpreis ohne Steuersatz", () => {
    const d = withProduct(emptyDraft("DELIVERY_NOTE", { taxScheme: "KLEINUNTERNEHMER", customerId: "c1" }));
    expect((toDeliveryNotePayload(d) as { lines: unknown[] }).lines[0]).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0 });
  });
});
