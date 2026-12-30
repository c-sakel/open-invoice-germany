// @vitest-environment jsdom
/** Browser-Erweiterung: Lesen der Bestellseite und der Rechnungsliste an nachgebauten Seiten, Rechte im Manifest. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { amazonBrowserPlugin } from "@/lib/plugin/amazon-browser";
import { readInvoices, readOrders, readPdf, slug } from "../../public/erweiterung/amazon/page.js";

const DIR = path.resolve(__dirname, "../../public/erweiterung/amazon");
const response = (over: { url?: string; ok?: boolean; html?: string; bytes?: Uint8Array }) => ({
  url: over.url ?? `${location.origin}/x`,
  ok: over.ok ?? true,
  text: async () => over.html ?? "",
  arrayBuffer: async () => (over.bytes ?? new Uint8Array()).slice().buffer,
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("Bestellseite", () => {
  it("liest Nummer, Datum, Summe und Artikel, jede Bestellung einmal", () => {
    document.body.innerHTML = `
      <div class="order-card js-order-card"><div>Bestellung aufgegeben 3. März 2026 Summe 1.234,56 € Bestellnr. <bdi>302-1234567-7654321</bdi></div>
        <a href="/dp/B01"><img></a><a href="/dp/B01">USB-C  Kabel</a><a href="/gp/product/B02">Netzteil</a></div>
      <div class="order-card"><div class="js-order-card">Bestellung 12. Dezember 2026</div><a href="/your-orders/order-details?orderID=D01-1234567-1234567">Details</a></div>
      <div class="order-card">Order placed 1 November 2026 Total €1,299.00 Order # 304-1234567-1234567</div>
      <div class="order-card">Ohne Nummer</div>`;
    expect(readOrders().orders).toEqual([
      { id: "302-1234567-7654321", date: "2026-03-03", total: "1.234,56 €", title: "USB-C Kabel, Netzteil" },
      { id: "D01-1234567-1234567", date: "2026-12-12", total: null, title: null },
      { id: "304-1234567-1234567", date: "2026-11-01", total: "1,299.00 €", title: null },
    ]);
  });
});

describe("Rechnungsliste", () => {
  it("nimmt nur Rechnungen und Gutschriften derselben Herkunft", async () => {
    const html = `<ul><li><a href="/documents/download/a/invoice.pdf">Rechnung</a></li><li><a href="/documents/download/b/invoice.pdf">Rechnung</a></li>
      <li><a href="/documents/download/c/invoice.pdf">Gutschrift</a></li><li><a href="/gp/css/summary/print.html?orderID=1">Druckbare Bestellübersicht</a></li>
      <li><a href="https://boese.example/documents/download/d.pdf">Rechnung</a></li></ul>`;
    const fetch = vi.fn(async () => response({ html }));
    vi.stubGlobal("fetch", fetch);
    const r = await readInvoices("302-1234567-7654321");
    expect(fetch).toHaveBeenCalledWith("/your-orders/invoice/popover?orderId=302-1234567-7654321", { credentials: "same-origin" });
    expect(r.invoices?.map((i: { label: string; credit: boolean }) => [i.label, i.credit])).toEqual([["Rechnung", false], ["Rechnung (2)", false], ["Gutschrift", true]]);
  });
  it("erkennt Anmeldung, Sperre und Captcha statt „keine Rechnung“", async () => {
    vi.stubGlobal("fetch", async () => response({ url: `${location.origin}/-/en/ap/signin` }));
    expect(await readInvoices("1")).toEqual({ error: "SIGN_IN" });
    vi.stubGlobal("fetch", async () => response({ ok: false }));
    expect(await readInvoices("1")).toEqual({ error: "BLOCKED" });
    vi.stubGlobal("fetch", async () => response({ html: `<form action="/errors/validateCaptcha"></form>` }));
    expect(await readInvoices("1")).toEqual({ error: "BLOCKED" });
  });
});

describe("PDF", () => {
  it("überträgt die Bytes unverändert und weist alles andere ab", async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 256);
    bytes.set(new TextEncoder().encode("%PDF-"));
    vi.stubGlobal("fetch", async () => response({ bytes }));
    expect(Buffer.from((await readPdf("/x")).base64 ?? "", "base64").equals(Buffer.from(bytes))).toBe(true);
    vi.stubGlobal("fetch", async () => response({ bytes: new TextEncoder().encode("<html>") }));
    expect(await readPdf("/x")).toEqual({ error: "NOT_A_PDF" });
  });
});

describe("Erweiterung", () => {
  it("Kennungen passen zur Annahme", () => {
    for (const label of ["Rechnung", "Rechnung (2)", "Gutschrift über 5,00 €", "…", "x".repeat(200)]) expect(`302-1234567-7654321:${slug(label)}`).toMatch(amazonBrowserPlugin.externalId);
  });
  it("verlangt nur nötige Rechte und schreibt kein HTML aus fremden Texten", () => {
    const m = JSON.parse(readFileSync(path.join(DIR, "manifest.json"), "utf8")) as Record<string, unknown>;
    expect(m).toMatchObject({ manifest_version: 3, permissions: ["storage", "scripting"], host_permissions: ["https://www.amazon.de/*"], optional_host_permissions: ["https://*/*"] });
    expect(m.content_scripts).toBeUndefined();
    for (const f of ["panel.js", "page.js", "background.js"]) expect(readFileSync(path.join(DIR, f), "utf8"), f).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(|setInterval|chrome\.alarms|chrome\.cookies/);
  });
});
