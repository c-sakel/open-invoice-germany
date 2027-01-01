/** Arbeitsbereich je API-Adresse: jede Adresse hat einen, und ein eingeschraenkter Schluessel kommt nur an seine. */
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AREAS, rightsOf } from "@/lib/auth/areas";
import { apiScopeOf, mayUseApiPath, scopeLabel } from "@/lib/auth/api-areas";

const ROOT = path.resolve(process.cwd(), "src/app/api/v1");
const routes = (readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => `/api/v1/${f.split(path.sep).slice(0, -1).join("/")}`);

describe("api-areas", () => {
  it("jede Adresse unter /api/v1 gehoert zu einem Bereich", () => {
    expect(routes.length).toBeGreaterThan(100);
    const missing = routes.filter((r) => r !== "/api/v1/openapi.json" && apiScopeOf(r) === null);
    expect(missing, "Bitte in src/lib/auth/api-areas.ts eintragen. Ohne Eintrag kommt kein eingeschraenkter Schluessel daran.").toEqual([]);
  });

  it("ohne Auswahl ist alles wie bisher, Unbekanntes bleibt fuer eingeschraenkte Schluessel zu", () => {
    expect(mayUseApiPath(null, "/api/v1/GibtEsNicht", "WRITE")).toBe(true);
    expect(mayUseApiPath(rightsOf("WRITE"), "/api/v1/GibtEsNicht", "READ")).toBe(false);
  });

  it("der laengste passende Anfang zaehlt", () => {
    const customers = rightsOf("NONE", { KUNDEN: "WRITE" });
    expect(mayUseApiPath(customers, "/api/v1/Contact/abc", "WRITE")).toBe(true);
    expect(mayUseApiPath(customers, "/api/v1/Contact/abc/portal-link", "READ")).toBe(false);
    expect(mayUseApiPath(customers, "/api/v1/Contact/abc/portal-link/send", "WRITE")).toBe(false);
    expect(mayUseApiPath(rightsOf("NONE", { STEUERN: "READ" }), "/api/v1/Accounting/CashBook", "READ")).toBe(false);
    expect(mayUseApiPath(rightsOf("NONE", { BANK: "READ" }), "/api/v1/Accounting/CashBook/x/entries", "READ")).toBe(true);
  });

  it("ansehen reicht nicht zum Aendern", () => {
    const view = rightsOf("READ");
    expect(mayUseApiPath(view, "/api/v1/Invoice", "READ")).toBe(true);
    expect(mayUseApiPath(view, "/api/v1/Invoice", "WRITE")).toBe(false);
  });

  it("bereichsuebergreifende Listen brauchen alle Bereiche", () => {
    for (const r of ["ApiRequestLog", "AuditChain", "AuditExport", "Task", "Tag"]) {
      for (const a of AREAS) expect(mayUseApiPath(rightsOf("WRITE", { [a]: "NONE" }), `/api/v1/${r}`, "READ"), `${r} ohne ${a}`).toBe(false);
    }
  });

  it("nennt den fehlenden Bereich in Worten", () => {
    expect(scopeLabel(["KUNDEN", "RECHNUNGEN"])).toBe("Kunden & Produkte und Rechnungen & Angebote");
    expect(scopeLabel([["BELEGE", "BANK"]])).toBe("Belege oder Bank & Zahlungen");
  });
});
