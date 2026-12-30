/** Belegquelle Tesla: Anfragen, Antwortformate und Fehlercodes. Nie ein echtes Netz. */
import { describe, expect, it } from "vitest";
import { parseChargingHistory, teslaPlugin } from "@/lib/plugin/tesla";
import { createPluginTransport } from "@/lib/plugin/transport";
import { PluginError, type PluginErrorCode, type PluginRequest, type PluginSession } from "@/lib/plugin/types";

const NOW = new Date("2248-02-01T10:00:00.000Z");
const CONFIG = { clientId: "client-1", clientSecret: "geheim-1", region: "EU" };
const session = (over: Partial<Record<string, unknown>> = {}) => ({
  chargeStartDateTime: "2248-01-10T08:00:00+01:00",
  siteLocationName: "Teststadt",
  invoices: [{ contentId: "beleg-1", fileName: "INV-1.pdf", invoiceType: "IMMEDIATE" }],
  ...over,
});
const bytes = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

function ctx(status: number, body: unknown, seen: PluginRequest[] = []): PluginSession {
  return {
    config: CONFIG,
    now: NOW,
    accessToken: "zugang",
    transport: async (req) => {
      seen.push(req);
      return { status, bytes: bytes(body) };
    },
  };
}
const code = async (p: Promise<unknown>): Promise<PluginErrorCode | string> => p.then(() => "kein Fehler", (e: unknown) => (e instanceof PluginError ? e.code : String(e)));

describe("Ladehistorie lesen", () => {
  it.each([
    ["bare Liste", [session()]],
    ["data", { data: [session()] }],
    ["response", { response: [session()] }],
    ["response.data mit Gesamtzahl", { response: { data: [session()], totalResults: 7 } }],
  ])("%s", (_name, body) => {
    const r = parseChargingHistory(body);
    expect(r.count).toBe(1);
    expect(r.documents).toEqual([{ externalId: "beleg-1", label: "Teststadt", documentDate: new Date("2248-01-10T07:00:00.000Z"), fileName: "INV-1.pdf", kind: "INVOICE" }]);
  });

  it("liest die Gesamtzahl, Gutschriften und Vorgaenge ohne Rechnung", () => {
    const r = parseChargingHistory({ data: [session({ invoices: null }), session({ invoices: [{ contentId: "g-1", invoiceType: "CREDIT_NOTE" }] })], totalResults: 2 });
    expect(r.total).toBe(2);
    expect(r.documents).toMatchObject([{ externalId: "g-1", kind: "CREDIT_NOTE", fileName: "tesla-g-1.pdf" }]);
  });

  it.each([
    ["unbekannte Huelle", { foo: 1 }],
    ["Text", "x"],
    ["Rechnung ohne Kennung", [session({ invoices: [{ fileName: "a.pdf" }] })]],
    ["Kennung mit Pfadzeichen", [session({ invoices: [{ contentId: "../x" }] })]],
    ["Kennung nur aus Punkten", [session({ invoices: [{ contentId: ".." }] })]],
  ])("lehnt ab statt still auszulassen: %s", (_name, body) => {
    expect(() => parseChargingHistory(body)).toThrowError(expect.objectContaining({ code: "UNEXPECTED_RESPONSE" }));
  });
});

describe("Anfragen an die Fleet API", () => {
  it("Liste: Region, Zeitraum, Seite und Folgeseite nach Gesamtzahl", async () => {
    const seen: PluginRequest[] = [];
    const r = await teslaPlugin.list(ctx(200, { data: [session()], totalResults: 51 }, seen), new Date("2248-01-01T00:00:00.000Z"), 1);
    const u = new URL(seen[0]!.url);
    expect(u.origin + u.pathname).toBe("https://fleet-api.prd.eu.vn.cloud.tesla.com/api/1/dx/charging/history");
    expect(Object.fromEntries(u.searchParams)).toEqual({ pageNo: "1", pageSize: "50", startTime: "2248-01-01T00:00:00.000Z" });
    expect(seen[0]!.headers).toMatchObject({ authorization: "Bearer zugang" });
    expect(r.hasMore).toBe(true);
    expect((await teslaPlugin.list(ctx(200, { data: [session()], totalResults: 51 }), NOW, 2)).hasMore).toBe(false);
    expect((await teslaPlugin.list(ctx(200, []), NOW, 1)).hasMore).toBe(false);
  });

  it.each([
    [401, "AUTH_EXPIRED"],
    [403, "SCOPE_MISSING"],
    [412, "NOT_REGISTERED"],
    [421, "WRONG_REGION"],
    [429, "RATE_LIMITED"],
    [500, "PROVIDER_ERROR"],
  ])("Status %i wird zu %s", async (status, expected) => {
    expect(await code(teslaPlugin.list(ctx(status, "Text des Anbieters"), NOW, 1))).toBe(expected);
  });

  it("Rechnung: nur echte PDF-Dateien", async () => {
    expect(Buffer.from(await teslaPlugin.download(ctx(200, "%PDF-1.7 x"), { externalId: "beleg-1" })).toString()).toBe("%PDF-1.7 x");
    expect(await code(teslaPlugin.download(ctx(200, "<html>"), { externalId: "beleg-1" }))).toBe("NOT_A_PDF");
  });

  it("Anmeldung: Adresse, Tausch und Erneuerung", async () => {
    const u = new URL(teslaPlugin.oauth.authorizeUrl(CONFIG, "https://rechnung.example.org/cb", "zustand"));
    expect(u.origin).toBe("https://auth.tesla.com");
    expect(u.searchParams.get("state")).toBe("zustand");
    expect(u.searchParams.get("scope")).toBe("openid offline_access vehicle_charging_cmds");
    expect(u.toString()).not.toContain("geheim-1");
    const seen: PluginRequest[] = [];
    const ok = { access_token: "a", refresh_token: "r", expires_in: 28_800 };
    expect(await teslaPlugin.oauth.exchangeCode(ctx(200, ok, seen), "code-1", "https://rechnung.example.org/cb")).toEqual({ accessToken: "a", refreshToken: "r", expiresAt: new Date("2248-02-01T18:00:00.000Z") });
    expect(Object.fromEntries(new URLSearchParams(seen[0]!.body))).toMatchObject({ grant_type: "authorization_code", code: "code-1", audience: "https://fleet-api.prd.eu.vn.cloud.tesla.com" });
    expect(await code(teslaPlugin.oauth.exchangeCode(ctx(400, {}), "code-1", "x"))).toBe("AUTH_REJECTED");
    expect(await code(teslaPlugin.oauth.refresh(ctx(401, {}), "r"))).toBe("AUTH_EXPIRED");
    expect(await code(teslaPlugin.oauth.refresh(ctx(503, {}), "r"))).toBe("PROVIDER_ERROR");
    expect(await code(teslaPlugin.oauth.refresh(ctx(200, { access_token: "a" }), "r"))).toBe("UNEXPECTED_RESPONSE");
  });
});

describe("Transport", () => {
  const ok = (async () => new Response("ok")) as unknown as typeof fetch;
  it("sperrt unter Vitest ohne Attrappe", async () => {
    expect(await code(createPluginTransport(teslaPlugin.allowedHosts)({ method: "GET", url: "https://fleet-api.prd.eu.vn.cloud.tesla.com/x" }))).toBe("NETWORK_BLOCKED");
  });
  it.each(["http://fleet-api.prd.eu.vn.cloud.tesla.com/x", "https://fleet-api.prd.eu.vn.cloud.tesla.com:8443/x", "https://u:p@fleet-api.prd.eu.vn.cloud.tesla.com/x", "https://fleet-api.prd.eu.vn.cloud.tesla.com.example.org/x", "https://127.0.0.1/x", "kein-url"])("lehnt %s ab", async (url) => {
    expect(await code(createPluginTransport(teslaPlugin.allowedHosts, ok)({ method: "GET", url }))).toBe("NETWORK_BLOCKED");
  });
  it("liefert Bytes und begrenzt die Groesse", async () => {
    const t = createPluginTransport(teslaPlugin.allowedHosts, ok);
    const url = "https://fleet-api.prd.eu.vn.cloud.tesla.com/x";
    expect(Buffer.from((await t({ method: "GET", url })).bytes).toString()).toBe("ok");
    expect(await code(t({ method: "GET", url, maxBytes: 1 }))).toBe("TOO_LARGE");
  });
});
