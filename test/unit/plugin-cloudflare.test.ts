/** Belegquelle Cloudflare: Anfragen, Antwortformate und Fehlercodes nach der OpenAPI-Beschreibung. Nie ein echtes Netz. */
import { describe, expect, it } from "vitest";
import { cloudflarePlugin, parseBillingItem } from "@/lib/plugin/cloudflare";
import { createPluginTransport } from "@/lib/plugin/transport";
import { PluginError, type PluginErrorCode, type PluginRequest, type PluginSession } from "@/lib/plugin/types";

const NOW = new Date("2267-02-01T10:00:00.000Z");
const SINCE = new Date("2267-01-01T00:00:00.000Z");
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "test-token-0123456789abcdef";
const item = (over: Record<string, unknown> = {}) => ({
  id: "eintrag-1",
  receipt_id: "beleg-1",
  external_invoice_id: "CF-1",
  type: "charge",
  action: "subscription",
  description: "Beispieltarif",
  occurred_at: "2267-01-10T08:00:00Z",
  amount: 20.9,
  currency: "USD",
  ...over,
});
const list = (result: unknown, info: Record<string, unknown> | undefined = undefined) => ({ success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) });
const bytes = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

function ctx(status: number, body: unknown, seen: PluginRequest[] = [], accountId = ACCOUNT): PluginSession {
  return {
    config: { apiToken: TOKEN, accountId },
    now: NOW,
    accessToken: TOKEN,
    transport: async (req) => {
      seen.push(req);
      return { status, bytes: bytes(body) };
    },
  };
}
const code = async (p: Promise<unknown>): Promise<PluginErrorCode | string> => p.then(() => "kein Fehler", (e: unknown) => (e instanceof PluginError ? e.code : String(e)));

describe("Eintrag des Abrechnungsverlaufs", () => {
  it("liest Kennung, Rechnungsnummer, Datum, Betrag und Waehrung nur als Beschriftung", () => {
    expect(parseBillingItem(item())).toEqual({ externalId: "beleg-1", label: "CF-1 · Beispieltarif · 20,90 USD", documentDate: new Date("2267-01-10T08:00:00.000Z"), fileName: "cloudflare-beleg-1.pdf", kind: "INVOICE" });
    expect(parseBillingItem(item({ amount: -5, type: "refund", external_invoice_id: null, invoice_id: "r-2", currency: "eur" }))).toMatchObject({ label: "r-2 · Beispieltarif · -5,00 EUR", kind: "CREDIT_NOTE" });
    expect(parseBillingItem(item({ amount: 1.005, description: null }))).toMatchObject({ label: "CF-1" });
  });

  it("Eintrag ohne Beleg bekommt eine eigene Kennung statt zu fehlen", () => {
    for (const receipt_id of [null, "", undefined]) expect(parseBillingItem(item({ receipt_id })).externalId).toBe("eintrag:eintrag-1");
  });

  it.each([
    ["ohne Kennung", item({ id: null, receipt_id: null })],
    ["Kennung mit Pfadzeichen", item({ receipt_id: "../x" })],
    ["Kennung nur aus Punkten", item({ receipt_id: ".." })],
    ["ohne Datum", item({ occurred_at: undefined })],
    ["ungueltiges Datum", item({ occurred_at: "gestern" })],
    ["kein Objekt", "x"],
  ])("lehnt ab statt still auszulassen: %s", (_name, raw) => {
    expect(() => parseBillingItem(raw)).toThrowError(expect.objectContaining({ code: "UNEXPECTED_RESPONSE" }));
  });
});

describe("Anfragen an die Client-API", () => {
  it("Liste: dokumentierter Pfad, Token nur im Header, Startdatum", async () => {
    const seen: PluginRequest[] = [];
    const r = await cloudflarePlugin.list(ctx(200, list([item(), item({ receipt_id: "alt", occurred_at: "2266-12-31T23:59:59Z" })]), seen), SINCE, 2);
    expect(seen).toEqual([{ method: "GET", url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/billing/history?page=2&per_page=50`, headers: { authorization: `Bearer ${TOKEN}` } }]);
    expect(r.documents.map((d) => d.externalId)).toEqual(["beleg-1"]);
  });

  it("Folgeseiten: volle Seite, Gesamtzahl, kleinere Seitengroesse des Anbieters", async () => {
    const more = async (n: number, page: number, info?: Record<string, unknown>) => (await cloudflarePlugin.list(ctx(200, list(Array.from({ length: n }, () => item()), info)), SINCE, page)).hasMore;
    expect(await more(50, 1)).toBe(true);
    expect(await more(49, 1)).toBe(false);
    expect(await more(20, 1, { per_page: 20 })).toBe(true);
    expect(await more(50, 1, { per_page: 50, total_count: 51 })).toBe(true);
    expect(await more(1, 2, { per_page: 50, total_count: 51 })).toBe(false);
    expect(await more(0, 3, { total_count: 500 })).toBe(false);
  });

  it("leere Liste und null", async () => {
    for (const result of [[], null]) expect(await cloudflarePlugin.list(ctx(200, list(result)), SINCE, 1)).toEqual({ documents: [], hasMore: false });
  });

  it.each([
    [401, "TOKEN_REJECTED"],
    [403, "TOKEN_REJECTED"],
    [404, "ACCOUNT_UNCLEAR"],
    [429, "RATE_LIMITED"],
    [500, "PROVIDER_ERROR"],
  ])("Liste: Status %i wird zu %s", async (status, expected) => {
    expect(await code(cloudflarePlugin.list(ctx(status, "Text des Anbieters"), SINCE, 1))).toBe(expected);
  });

  it.each([["kein JSON", "<html>"], ["success false", { ...list([]), success: false }], ["ohne result", { success: true }], ["result kein Feld", list({ a: 1 })]])("Liste: %s ist ein Fehler", async (_name, body) => {
    expect(await code(cloudflarePlugin.list(ctx(200, body), SINCE, 1))).toBe("UNEXPECTED_RESPONSE");
  });

  it("PDF: dokumentierter Pfad und nur echte PDF-Dateien", async () => {
    const seen: PluginRequest[] = [];
    expect(Buffer.from(await cloudflarePlugin.download(ctx(200, "%PDF-1.7 x", seen), { externalId: "beleg-1" })).toString()).toBe("%PDF-1.7 x");
    expect(seen).toMatchObject([{ method: "GET", url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/receipts/beleg-1/pdf`, maxBytes: 15 * 1024 * 1024 }]);
    expect(await code(cloudflarePlugin.download(ctx(200, "<html>"), { externalId: "beleg-1" }))).toBe("NOT_A_PDF");
    expect(await code(cloudflarePlugin.download(ctx(200, ""), { externalId: "beleg-1" }))).toBe("NOT_A_PDF");
  });

  it.each([
    [400, "DOCUMENT_UNAVAILABLE"],
    [403, "DOCUMENT_UNAVAILABLE"],
    [404, "DOCUMENT_UNAVAILABLE"],
    [401, "TOKEN_REJECTED"],
    [429, "RATE_LIMITED"],
    [502, "PROVIDER_ERROR"],
  ])("PDF: Status %i wird zu %s", async (status, expected) => {
    expect(await code(cloudflarePlugin.download(ctx(status, { success: false }), { externalId: "beleg-1" }))).toBe(expected);
  });

  it("Eintrag ohne Beleg: keine Anfrage", async () => {
    const seen: PluginRequest[] = [];
    expect(await code(cloudflarePlugin.download(ctx(200, "%PDF-", seen), { externalId: "eintrag:eintrag-1" }))).toBe("NO_DOCUMENT");
    expect(await code(cloudflarePlugin.download(ctx(200, "%PDF-", seen), { externalId: "../x" }))).toBe("UNEXPECTED_RESPONSE");
    expect(seen).toEqual([]);
  });

  it("Konto-ID: eingetragen ohne Anfrage, sonst nur bei genau einem Konto", async () => {
    const seen: PluginRequest[] = [];
    expect(await cloudflarePlugin.apiToken.prepare(ctx(200, "", seen))).toMatchObject({ accountId: ACCOUNT });
    expect(seen).toEqual([]);
    expect(await cloudflarePlugin.apiToken.prepare(ctx(200, list([{ id: ACCOUNT, name: "Beispiel" }]), seen, ""))).toMatchObject({ accountId: ACCOUNT, apiToken: TOKEN });
    expect(new URL(seen[0]!.url).pathname).toBe("/client/v4/accounts");
    for (const accounts of [[], null, [{ id: ACCOUNT }, { id: "b" }], [{ name: "ohne Kennung" }]]) expect(await code(cloudflarePlugin.apiToken.prepare(ctx(200, list(accounts), [], "")))).toBe("ACCOUNT_UNCLEAR");
    expect(await code(cloudflarePlugin.apiToken.prepare(ctx(403, list(null), [], "")))).toBe("TOKEN_REJECTED");
  });
});

describe("Transport", () => {
  const url = "https://api.cloudflare.com/client/v4/x";
  it("erlaubt nur api.cloudflare.com", async () => {
    const ok = (async () => new Response("ok")) as unknown as typeof fetch;
    const t = createPluginTransport(cloudflarePlugin.allowedHosts, ok);
    expect(Buffer.from((await t({ method: "GET", url })).bytes).toString()).toBe("ok");
    for (const other of ["https://dash.cloudflare.com/x", "https://api.cloudflare.com.example.org/x", "http://api.cloudflare.com/x", "https://rechnung.example.org/x"]) expect(await code(t({ method: "GET", url: other }))).toBe("NETWORK_BLOCKED");
  });
  it("folgt keiner Weiterleitung auf einen fremden Host", async () => {
    const called: string[] = [];
    const redirect = (async (u: string) => {
      called.push(u);
      return new Response(null, { status: 302, headers: { location: "https://datei.example.org/beleg.pdf" } });
    }) as unknown as typeof fetch;
    expect(await code(createPluginTransport(cloudflarePlugin.allowedHosts, redirect)({ method: "GET", url }))).toBe("NETWORK_FAILED");
    expect(called).toEqual([url]);
  });
});
