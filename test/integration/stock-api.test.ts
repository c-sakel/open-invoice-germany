/** Lager an den Raendern: Server-Aktionen, Etiketten-Route, REST, MCP und Artikelliste. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
const session = vi.hoisted(() => ({ ok: true }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: orgStore.id }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => (session.ok ? "nutzer" : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { dbInternal } from "@/lib/db";
import { saveProduct } from "@/app/actions/masterdata";
import { archiveLocationAction, bookStockAction, createLocationSeriesAction, saveLocationAction, scanAction, startTrackingAction } from "@/app/actions/stock";
import { GET as ProductGet } from "@/app/api/v1/Product/[id]/route";
import { GET as ProductList } from "@/app/api/v1/Product/route";
import { POST as StockPost } from "@/app/api/v1/Product/[id]/stock/route";
import { POST as LabelsPost } from "@/app/api/lager/etiketten/route";
import { createApiKey } from "@/domain/api-key/create";
import { listProductsPage } from "@/domain/product/list";
import { loadEditorProducts, lookupProducts } from "@/domain/product/lookup";
import { createProduct } from "@/domain/product/save";
import { bookStock } from "@/domain/stock/book";
import { stockLevel } from "@/domain/stock/levels";
import { resetRateLimits } from "@/lib/rate-limit";
import { server } from "@/mcp/server";

const START = { ok: false };
let orgId: string;
let token: string;
let readToken: string;

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};
const total = async (id: string) => (await stockLevel(orgId, id)).totalMilli;

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Lager Rand GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } });
  orgId = orgStore.id = org.id;
  token = (await createApiKey(orgId, { name: "Lager", scopes: ["read", "write"] })).token;
  readToken = (await createApiKey(orgId, { name: "Lager lesen", scopes: ["read"] })).token;
});
beforeEach(() => {
  resetRateLimits();
  session.ok = true;
});

describe("Artikelformular", () => {
  const base = { netPrice: "10", taxRate: "19", priceMode: "net", stockFields: "1" };
  it("Einschalten fuehrt direkt zum Zaehlen; Ausschalten laesst Mindestbestand stehen und behaelt Bewegungen", async () => {
    await expect(saveProduct(START, form({ ...base, name: "Formularschraube", trackStock: "on", minStock: "2,5", gtin: "4006381 333931" }))).rejects.toThrow(/REDIRECT \/lager\/artikel\//);
    const p = await dbInternal.product.findFirstOrThrow({ where: { orgId, name: "Formularschraube" } });
    expect(p).toMatchObject({ trackStock: true, minStockMilli: 2500, gtin: "4006381333931" });
    await expect(saveProduct(START, form({ ...base, id: p.id, name: p.name, trackStock: "on", minStock: "2,5" }))).rejects.toThrow("REDIRECT /produkte");
    await expect(saveProduct(START, form({ ...base, id: p.id, name: p.name }))).rejects.toThrow("REDIRECT /produkte");
    expect(await dbInternal.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ trackStock: false, minStockMilli: 2500, gtin: null });
  });
  it("Unsinn im Mindestbestand und falsche EAN werden gemeldet, nicht verschluckt", async () => {
    expect(await saveProduct(START, form({ ...base, name: "X", trackStock: "on", minStock: "viele" }))).toMatchObject({ ok: false, error: expect.stringContaining("Mindestbestand") });
    expect(await saveProduct(START, form({ ...base, name: "X", gtin: "4006381333930" }))).toMatchObject({ ok: false, error: expect.stringContaining("Prüfziffer") });
  });
});

describe("Aktionen", () => {
  it("einschalten, buchen, zaehlen mit verstaendlichen Meldungen", async () => {
    const p = await createProduct(orgId, { name: "Kabel", netPriceCents: 100, unit: "MTR" });
    const book = (type: string, quantity: string, over = {}) => bookStockAction({ productId: p.id, type: type as "COUNT", quantity, requestKey: crypto.randomUUID(), ...over });
    expect((await book("RECEIPT", "1")).error).toMatch(/kein Lagerbestand/);
    expect(await startTrackingAction(p.id)).toEqual({ ok: true });
    expect(await book("COUNT", "2,5")).toEqual({ ok: true, message: "Gebucht. Bestand jetzt: 2,5 m." });
    expect(await book("COUNT", "2,5")).toEqual({ ok: true, message: "Der Bestand stimmt schon: 2,5 m." });
    expect((await book("RECEIPT", "")).error).toMatch(/Bitte eine Menge eingeben/);
    expect((await book("ISSUE", "-1")).error).toMatch(/größer als 0/);
    expect(await total(p.id)).toBe(2500);
  });
  it("Lagerorte anlegen, Reihe, doppelter Code, archivieren, scannen", async () => {
    expect(await saveLocationAction(START, form({ name: "Werkstatt", code: "werk", note: "" }))).toEqual({ ok: true, message: "Angelegt: Werkstatt (WERK)." });
    expect((await saveLocationAction(START, form({ name: "Nochmal", code: "WERK" }))).error).toMatch(/gibt es schon/);
    expect((await saveLocationAction(START, form({ name: "Büro", code: "BÜRO" }))).error).toMatch(/nur Buchstaben A bis Z/);
    expect(await createLocationSeriesAction(START, form({ name: "Regal B, Fach", codePrefix: "", from: "1", to: "3" }))).toEqual({ ok: true, message: "3 Lagerorte angelegt: RBF-01 bis RBF-03." });
    expect((await createLocationSeriesAction(START, form({ name: "X", codePrefix: "", from: "a", to: "3" }))).error).toMatch(/Start- und Endnummer/);
    const [hit] = (await scanAction("WERK")).hits;
    expect(hit).toMatchObject({ kind: "LOCATION", title: "Werkstatt", href: `/lager/orte/${hit.id}` });
    expect(await archiveLocationAction(START, form({ id: hit.id, archived: "1" }))).toMatchObject({ ok: true });
  });
  it("ohne Sitzung bucht keine Aktion", async () => {
    const p = await createProduct(orgId, { name: "Geschuetzt", netPriceCents: 1, trackStock: true });
    session.ok = false;
    expect((await bookStockAction({ productId: p.id, type: "RECEIPT", quantity: "1", requestKey: "12345678" })).ok).toBe(false);
    expect((await scanAction("WERK")).hits).toEqual([]);
    expect((await saveLocationAction(START, form({ name: "X", code: "X" }))).ok).toBe(false);
    expect((await LabelsPost(new Request("http://test/api/lager/etiketten", { method: "POST", body: form({ auftrag: "{}" }) }))).status).toBe(401);
    expect(await total(p.id)).toBe(0);
  });
});

describe("Etiketten-Route", () => {
  const show = { name: true, number: true, price: false, qr: false, barcode: false, place: false };
  const json = (body: unknown, query = "") => LabelsPost(new Request(`http://test/api/lager/etiketten${query}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  it("Vorschau je Seite und PDF aus demselben Auftrag; Fehler mit Grund", async () => {
    const p = await createProduct(orgId, { name: "Etikettartikel", netPriceCents: 1 });
    const order = { items: [{ kind: "PRODUCT", id: p.id, count: 25 }], show, template: "L7160" };
    const second = await (await json(order, "?seite=2")).json();
    expect(second.pages).toBe(2);
    expect(second.page.marks.filter((m: { text?: string }) => m.text === "Etikettartikel")).toHaveLength(4);
    const pdf = await LabelsPost(new Request("http://test/api/lager/etiketten", { method: "POST", body: form({ auftrag: JSON.stringify(order) }) }));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    expect(await (await json({ ...order, items: [] })).json()).toMatchObject({ error: "Bitte mindestens ein Etikett auswählen." });
    expect((await json({ ...order, items: [{ kind: "PRODUCT", id: "fremd", count: 1 }] })).status).toBe(404);
    expect((await LabelsPost(new Request("http://test/api/lager/etiketten", { method: "POST", body: form({ auftrag: "kein json" }) }))).status).toBe(400);
  });
});

describe("Liste und Auswahl", () => {
  it("Filter „bald leer“ und Bestand in der Auswahl, ohne Schalter null", async () => {
    const [low, full, off] = await Promise.all([
      createProduct(orgId, { name: "Zange knapp", netPriceCents: 1, trackStock: true, minStockMilli: 5000 }),
      createProduct(orgId, { name: "Zange voll", netPriceCents: 1, trackStock: true }),
      createProduct(orgId, { name: "Zange ohne", netPriceCents: 1 }),
    ]);
    await bookStock(orgId, low.id, { type: "COUNT", quantityMilli: 4000 }, { actor: "test" });
    await bookStock(orgId, full.id, { type: "COUNT", quantityMilli: 12_000 }, { actor: "test" });
    const names = async (bestand?: string) => (await listProductsPage(orgId, { q: "Zange", bestand })).rows.map((r) => r.name);
    expect(await names("niedrig")).toEqual(["Zange knapp"]);
    expect(await names("gefuehrt")).toEqual(["Zange knapp", "Zange voll"]);
    expect(await names()).toHaveLength(3);
    const byId = new Map((await loadEditorProducts(orgId)).map((p) => [p.id, p.stockMilli]));
    expect([low, full, off].map((p) => byId.get(p.id))).toEqual([4000, 12_000, null]);
    expect((await lookupProducts(orgId, { q: "Zange", bestand: "1" })).map((p) => p.name)).toEqual(["Zange knapp", "Zange voll"]);
  });
});

describe("REST und MCP", () => {
  const call = (handler: unknown, id: string | null, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}) =>
    (handler as (r: Request, c: unknown) => Promise<Response>)(
      new Request("http://test/api/v1/Product", { method: init.method ?? "GET", headers: { authorization: `Bearer ${init.token ?? token}`, "content-type": "application/json", ...init.headers }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) }),
      { params: Promise.resolve(id ? { id } : {}) },
    );
  const tool = async (name: string, args: Record<string, unknown>) => {
    const t = (server as unknown as { _registeredTools: Record<string, { handler: (a: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools[name];
    const res = await t.handler(args);
    return { text: res.content[0].text, isError: Boolean(res.isError) };
  };

  it("Artikel nennt den Bestand; Buchen mit Schreibrecht, einmal je Schluessel", async () => {
    const p = await createProduct(orgId, { name: "API-Artikel", netPriceCents: 1, trackStock: true });
    const off = await createProduct(orgId, { name: "API ohne", netPriceCents: 1 });
    const body = { type: "RECEIPT", quantityMilli: 5000, requestKey: "lieferung-0001" };
    expect((await call(StockPost, p.id, { method: "POST", body, token: readToken })).status).toBe(403);
    const first = await call(StockPost, p.id, { method: "POST", body });
    expect(first.status).toBe(201);
    expect((await first.json()).data).toEqual({ objectName: "StockBooking", productId: p.id, totalMilli: 5000, locationMilli: 5000, booked: true });
    expect((await (await call(StockPost, p.id, { method: "POST", body })).json()).data).toMatchObject({ totalMilli: 5000, booked: false });
    expect((await (await call(ProductGet, p.id)).json()).data).toMatchObject({ trackStock: true, stockMilli: 5000, minStockMilli: null, defaultLocationId: null, gtin: null });
    expect((await (await call(ProductGet, off.id)).json()).data).toMatchObject({ trackStock: false, stockMilli: null });
    const list = (await (await call(ProductList, null)).json()).data as { id: string; stockMilli: number | null }[];
    expect(list.find((r) => r.id === p.id)?.stockMilli).toBe(5000);
    expect((await call(StockPost, off.id, { method: "POST", body: { type: "RECEIPT", quantityMilli: 1 } })).status).toBe(400);
    expect((await call(StockPost, "unbekannt", { method: "POST", body: { type: "RECEIPT", quantityMilli: 1 } })).status).toBe(404);
    expect((await call(StockPost, p.id, { method: "POST", body: { type: "SALE", quantityMilli: 1 } })).status).toBe(400);
  });

  it("MCP: book_stock bucht, list_products nennt den Bestand nur bei gefuehrten Artikeln", async () => {
    await createProduct(orgId, { name: "MCP-Artikel", netPriceCents: 1, trackStock: true });
    expect((await tool("book_stock", { product: "MCP-Artikel", type: "COUNT", quantity: 7.5 })).text).toBe("Gebucht: MCP-Artikel, Bestand 7,5 Stk.");
    expect(await tool("book_stock", { product: "MCP-Artikel", type: "ISSUE", quantity: 0.0001 })).toMatchObject({ isError: true });
    expect((await tool("book_stock", { product: "API ohne", type: "RECEIPT", quantity: 1 })).text).toMatch(/kein Lagerbestand/);
    const rows = JSON.parse((await tool("list_products", { query: "mcp-artikel" })).text);
    expect(rows).toMatchObject([{ name: "MCP-Artikel", stock: "7,5" }]);
    expect(JSON.parse((await tool("list_products", { query: "API ohne" })).text)[0]).not.toHaveProperty("stock");
  });
});
