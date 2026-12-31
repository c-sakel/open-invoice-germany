/** Etiketten: Inhalte je Artikel und Ort, Preis fuer den Kunden, Verteilung auf Blaetter, PDF in Originalgroesse. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { createProduct } from "@/domain/product/save";
import { saveLocation } from "@/domain/stock/locations";
import { labelPriceCents, planLabels } from "@/domain/stock/labels";
import { renderLabelPdf } from "@/lib/label/label-pdf";
import { MM_TO_PT } from "@/lib/pdf/marks";

let orgId: string;
let foreignOrgId: string;
let screw: string;
let shelf: string;

const org = (legalName: string, over = {}) => dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "20095", city: "Hamburg", ...over } });
const show = { name: true, number: true, price: true, qr: true, barcode: true, place: true };
const texts = (plan: Awaited<ReturnType<typeof planLabels>>) => plan.pages.flatMap((p) => p.marks.flatMap((m) => (m.kind === "text" ? [m.text] : [])));
const product = (id: string, count = 1) => ({ kind: "PRODUCT", id, count });

beforeAll(async () => {
  orgId = (await org("Etiketten GmbH")).id;
  foreignOrgId = (await org("Fremde Etiketten GmbH")).id;
  shelf = (await saveLocation(orgId, null, { name: "Regal A, Fach 1", code: "RAF-01" })).id;
  screw = (await createProduct(orgId, { name: "Schraube M8", netPriceCents: 1000, taxRate: 19, articleNumber: "ART-00012", defaultLocationId: shelf })).id;
});
beforeEach(() => vi.stubEnv("APP_BASE_URL", "https://rechnung.example"));
afterEach(() => vi.unstubAllEnvs());

describe("Inhalt", () => {
  it("Artikel mit Bruttopreis und Lagerort, Lagerort mit grossem Code", async () => {
    const plan = await planLabels(orgId, { items: [product(screw), { kind: "LOCATION", id: shelf, count: 1 }], show, template: "L7163" });
    expect(plan.notices).toEqual([]);
    const t = texts(plan);
    expect(t).toEqual(expect.arrayContaining(["Schraube M8", "ART-00012", "Regal A, Fach 1", "RAF-01"]));
    expect(t.map((x) => x.replace(/\s/g, " "))).toContain("11,90 €");
  });

  it("Preis ist immer der Betrag, den der Kunde zahlt", () => {
    const p = { netPriceCents: 1000, priceIncludesTax: false, taxRate: 19, differential: false };
    expect(labelPriceCents(p, false)).toBe(1190);
    expect(labelPriceCents({ ...p, priceIncludesTax: true }, false)).toBe(1000);
    expect(labelPriceCents({ ...p, priceIncludesTax: true }, true)).toBe(1000);
    expect(labelPriceCents({ ...p, differential: true }, false)).toBe(1000);
  });

  it("EAN geht vor Artikelnummer; ohne Adresse traegt der QR-Code nur die Nummer und der Hinweis sagt es", async () => {
    vi.stubEnv("APP_BASE_URL", "");
    const id = (await createProduct(orgId, { name: "Mit EAN", netPriceCents: 1, articleNumber: "X-1", gtin: "4006381333931" })).id;
    const plan = await planLabels(orgId, { items: [product(id)], show, template: "L7163" });
    expect(texts(plan)).toContain("4006381333931");
    expect(plan.notices.join(" ")).toMatch(/enthält nur die Nummer/);
  });

  it("Artikelnummer mit Umlaut: kein Strichcode, aber ein Hinweis mit Namen", async () => {
    const id = (await createProduct(orgId, { name: "Öl", netPriceCents: 1, articleNumber: "ÖL-1" })).id;
    const plan = await planLabels(orgId, { items: [product(id)], show, template: "L7163" });
    expect(plan.notices).toEqual(["Ohne Strichcode, weil die Artikelnummer fehlt oder Umlaute enthält: Öl."]);
  });

  it("passt ein Code nicht aufs Etikett, steht das im Hinweis", async () => {
    const plan = await planLabels(orgId, { items: [product(screw)], show, template: "L4731" });
    expect(plan.notices.join(" ")).toMatch(/QR-Code passt nicht.*Schraube M8/);
  });

  it("Artikel und Orte einer anderen Firma gibt es nicht", async () => {
    await expect(planLabels(foreignOrgId, { items: [product(screw)], show, template: "L7163" })).rejects.toThrow(/gibt es nicht mehr/);
    await expect(planLabels(foreignOrgId, { items: [{ kind: "LOCATION", id: shelf, count: 1 }], show, template: "L7163" })).rejects.toThrow(/gibt es nicht mehr/);
  });
});

describe("Blaetter", () => {
  const onlyName = { name: true, number: false, price: false, qr: false, barcode: false, place: false };
  it("angefangener Bogen: ab Feld 20 passen noch zwei, der Rest kommt auf ein neues Blatt; Verschieben wirkt", async () => {
    const base = { items: [product(screw, 4)], show: onlyName, template: "L7160", start: 19 };
    const plan = await planLabels(orgId, base);
    expect(plan.pages.map((p) => p.marks.filter((m) => m.kind === "text").length)).toEqual([2, 2]);
    const moved = await planLabels(orgId, { ...base, offsetX: 1.5, offsetY: -0.5 });
    const first = (p: typeof plan) => p.pages[0].marks.find((m) => m.kind === "text") as { x: number; y: number };
    expect(first(moved).x - first(plan).x).toBeCloseTo(1.5, 3);
    expect(first(moved).y - first(plan).y).toBeCloseTo(-0.5, 3);
  });

  it("Rolle: eine Seite je Etikett in Etikettengroesse; Testblatt nur Rahmen", async () => {
    const roll = await planLabels(orgId, { items: [product(screw, 3)], show, template: "62x29", start: 5 });
    expect(roll.pages.map((p) => [p.w, p.h])).toEqual([[62, 29], [62, 29], [62, 29]]);
    const test = await planLabels(orgId, { items: [], show: onlyName, template: "L7160", test: true });
    expect(test.pages).toHaveLength(1);
    expect(test.pages[0].marks.filter((m) => m.kind === "frame")).toHaveLength(21);
  });

  it("PDF hat genau so viele Seiten und die echte Groesse", async () => {
    const plan = await planLabels(orgId, { items: [product(screw, 25)], show, template: "L7160", frames: true });
    const pdf = await renderLabelPdf(plan.pages);
    const text = pdf.toString("latin1");
    expect(text.slice(0, 5)).toBe("%PDF-");
    expect(text.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(2);
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text)!;
    expect(Number(box[1]) / MM_TO_PT).toBeCloseTo(210, 1);
    expect(Number(box[2]) / MM_TO_PT).toBeCloseTo(297, 1);
  });
});
