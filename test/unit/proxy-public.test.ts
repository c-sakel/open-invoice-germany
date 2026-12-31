import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { PUBLIC_PREFIXES, proxy } from "@/proxy";

describe("PUBLIC_PREFIXES", () => {
  it("enthaelt genau die oeffentlichen Praefixe fuer die Angebotsannahme", () => {
    expect(PUBLIC_PREFIXES).toContain("/angebot/");
    expect(PUBLIC_PREFIXES).toContain("/api/public/");
  });

  it("enthaelt keine weiteren, ueberraschenden Praefixe (Sicherheitsregel — nur die dokumentierten)", () => {
    expect(PUBLIC_PREFIXES).toEqual([
      "/login",
      "/setup",
      "/api/auth",
      "/api/cron",
      "/angebot/",
      "/portal/",
      "/zahlen/",
      "/api/public/",
      "/api/v1/",
      "/api/docs",
      "/api/branding",
    ]);
  });

  it("enthaelt /api/v1/ (Phase 10: Bearer-Auth im Wrapper, kein Cookie-Fallback)", () => {
    expect(PUBLIC_PREFIXES).toContain("/api/v1/");
  });

  it("enthaelt /api/docs (Phase 10, Task 4: Session-ODER-Bearer-Pruefung in der Route selbst)", () => {
    expect(PUBLIC_PREFIXES).toContain("/api/docs");
  });

  it("enthaelt /api/branding (Phase 12c, Task 2: Favicon/App-Logo vor der Session)", () => {
    expect(PUBLIC_PREFIXES).toContain("/api/branding");
  });
});

describe("Schluessel zur Registrierung der Belegquelle Tesla", () => {
  it("genau dieser Pfad ist ohne Anmeldung erreichbar, Nachbarn und der Rueckweg der Anmeldung nicht", async () => {
    const key = "/.well-known/appspecific/com.tesla.3p.public-key.pem";
    const status = async (p: string) => (await proxy(new NextRequest(`https://rechnung.example.org${p}`))).status;
    expect(await status(key)).toBe(200);
    expect(await status(`${key}/x`)).toBe(307);
    expect(await status("/.well-known/appspecific/x")).toBe(307);
    expect(await status("/api/plugins/oauth/callback?state=x&code=y")).toBe(401);
  });
});

describe("/api/health (Phase 16a, Task 8)", () => {
  async function pass(pathname: string): Promise<boolean> {
    const res = await proxy(new NextRequest(`http://localhost${pathname}`));
    // Oeffentlich = durchgereicht (kein 401/Redirect).
    return res.status === 200 && res.headers.get("x-middleware-next") === "1";
  }

  it("ist exakt oeffentlich, nicht als Praefix", async () => {
    expect(PUBLIC_PREFIXES).not.toContain("/api/health");
    expect(await pass("/api/health")).toBe(true);
  });

  it("/api/health/x und /api/healthz bleiben geschuetzt (ohne Sitzung 401)", async () => {
    for (const p of ["/api/health/x", "/api/healthz"]) {
      const res = await proxy(new NextRequest(`http://localhost${p}`));
      expect(res.status, p).toBe(401);
    }
  });
});

describe("/api/reports (Phase 17c, Task 3)", () => {
  it("CSV-Export ist nicht oeffentlich (ohne Sitzung 401)", async () => {
    const res = await proxy(new NextRequest("http://localhost/api/reports/revenue.csv"));
    expect(res.status).toBe(401);
  });
});

describe("/api/lookup (Phase 22a, Task 4)", () => {
  it("ist nicht oeffentlich (ohne Sitzung 401)", async () => {
    expect(PUBLIC_PREFIXES.some((p) => "/api/lookup/customers".startsWith(p))).toBe(false);
    for (const p of ["/api/lookup/customers", "/api/lookup/customers/abc", "/api/lookup/products"]) {
      const res = await proxy(new NextRequest(`http://localhost${p}`));
      expect(res.status, p).toBe(401);
    }
  });
});

describe("/api/live (Liveness ohne Datenbank)", () => {
  it("ist exakt oeffentlich und no-store, /api/live/x bleibt geschuetzt", async () => {
    expect(PUBLIC_PREFIXES).not.toContain("/api/live");
    const ok = await proxy(new NextRequest("http://localhost/api/live"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-middleware-next")).toBe("1");
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    for (const p of ["/api/live/x", "/api/liveness"]) {
      const res = await proxy(new NextRequest(`http://localhost${p}`));
      expect(res.status, p).toBe(401);
    }
  });
});

describe("Web-App-Manifest und Direkteinstieg zum Scanner", () => {
  it("nur das Manifest selbst ist ohne Anmeldung erreichbar", async () => {
    const status = async (p: string) => (await proxy(new NextRequest(`https://rechnung.example.org${p}`))).status;
    expect(await status("/manifest.webmanifest")).toBe(200);
    expect(await status("/manifest.webmanifest/x")).toBe(307);
    expect(await status("/eingang?scan=1")).toBe(307);
  });

  it("nach der Anmeldung geht der Scanner auf; andere Parameter gelangen nicht in den Rueckweg", async () => {
    const from = async (p: string) => new URL((await proxy(new NextRequest(`https://rechnung.example.org${p}`))).headers.get("location")!).searchParams.get("from");
    expect(await from("/eingang?scan=1")).toBe("/eingang?scan=1");
    expect(await from("/eingang?scan=2&tab=NEW")).toBe("/eingang");
    expect(await from("/kunden?scan=1")).toBe("/kunden");
  });
});
