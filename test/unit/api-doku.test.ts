/** Dokumentation im Programm: curl-Befehl, Sicht auf die OpenAPI-Datei, Filter der Protokollseite. */
import { describe, expect, it } from "vitest";
import { docDetail, docGroups } from "@/api/doc-view";
import { pathPattern } from "@/domain/api-log/stats";
import { curlCommand, fillPath } from "@/lib/api-curl";
import { logQueryString, parseLogQuery, toLogFilter } from "@/lib/api-log-query";

describe("curl", () => {
  it("einfache Anfuehrungszeichen in den Daten koennen den Befehl nicht verlassen", () => {
    const cmd = curlCommand({ method: "POST", url: "https://rechnung.example/api/v1/Contact", body: `{"name":"O'Neil; rm -rf /"}` });
    expect(cmd).toContain(`-d '{"name":"O'\\''Neil; rm -rf /"}'`);
    expect(cmd).toContain('"Authorization: Bearer $OIG_KEY"');
  });
  it("fillPath kodiert Werte und laesst leere Platzhalter stehen", () => {
    expect(fillPath("/api/v1/Contact/{id}/contacts/{contactId}", { id: "../../x?y", contactId: " " })).toBe("/api/v1/Contact/..%2F..%2Fx%3Fy/contacts/{contactId}");
  });
});

describe("doc-view", () => {
  const ops = docGroups().flatMap((g) => g.ops);
  it("jede Adresse der OpenAPI-Datei kommt genau einmal vor und laesst sich oeffnen", () => {
    expect(ops.length).toBeGreaterThan(300);
    expect(new Set(ops.map((o) => o.id)).size).toBe(ops.length);
    for (const op of ops) expect(docDetail(op.id), op.id).not.toBeNull();
  });
  it("Beispiel enthaelt nur Pflichtfelder, Pflichtfelder stehen vorn", () => {
    const op = docDetail("POST /api/v1/Product")!;
    expect(Object.keys(JSON.parse(op.bodyExample!)).sort()).toEqual(["name", "netPriceCents"]);
    expect(op.body.slice(0, 2).every((f) => f.required)).toBe(true);
    expect(op.scope).toBe("write");
    expect(op.areas).toBe("Kunden & Produkte");
  });
  it.each(["", "GET", "GET /gibt/es/nicht", "constructor /api/v1/Product", "GET __proto__", "GET constructor"])("unbekannt: %j", (id) => expect(docDetail(id)).toBeNull());
});

describe("Filter der Protokollseite", () => {
  it("Kennung und Adresse teilen sich ein Suchfeld", () => {
    expect(toLogFilter(parseLogQuery({ q: "3F2A9C1E" }))).toMatchObject({ requestId: "3f2a9c1e" });
    expect(toLogFilter(parseLogQuery({ q: "Invoice" }))).toMatchObject({ path: "Invoice" });
  });
  it("Tage gelten nach Berliner Zeit, der letzte Tag ganz", () => {
    expect(toLogFilter(parseLogQuery({ from: "2027-07-01", to: "2027-07-01" }))).toMatchObject({ from: new Date("2027-06-30T22:00:00Z"), to: new Date("2027-07-01T21:59:59.999Z") });
  });
  it("Unsinn faellt weg statt zu stoeren", () => {
    expect(parseLogQuery({ method: "DROP", status: "9xx", from: "2027-02-30", page: "-4", key: ["a", "b"] })).toMatchObject({ method: "", status: "", from: "", page: 1, key: "a" });
  });
  it("ein neuer Filter beginnt auf Seite 1", () => {
    expect(logQueryString(parseLogQuery({ page: "3", errors: "1" }), { slow: true })).toBe("?errors=1&slow=1");
  });
});

it("pathPattern fasst Kennungen zusammen, nicht die Namen der Adressen", () => {
  expect(pathPattern("/api/v1/Invoice/cm5x8k2p90001qwer12345/pdf")).toBe("/api/v1/Invoice/{id}/pdf");
  expect(pathPattern("/api/v1/IncomingInvoice/export")).toBe("/api/v1/IncomingInvoice/export");
  expect(pathPattern("/api/v1/Accounting/SpecialPrepayment/42")).toBe("/api/v1/Accounting/SpecialPrepayment/{id}");
});
