/** Anfrageprotokoll: Filter, kleine Auswertung und CSV, jeweils auf die eigene Organisation begrenzt. */
import { beforeAll, describe, expect, it } from "vitest";
import { apiCallerNames } from "@/domain/api-log/callers";
import { apiLogCsv } from "@/domain/api-log/csv";
import { listApiRequestLogs } from "@/domain/api-log/list";
import { apiLogStats } from "@/domain/api-log/stats";
import { dbInternal } from "@/lib/db";

const NOW = new Date("2027-03-10T12:00:00Z");
let orgId: string;
let keyId: string;

const row = (over: object) => ({ orgId, apiKeyId: keyId, requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/Invoice", status: 200, durationMs: 20, createdAt: NOW, ...over });

beforeAll(async () => {
  const data = { legalName: "Muster Protokoll GmbH", addressLine1: "Musterweg 1", postalCode: "10115", city: "Berlin", taxNumber: "11/111/11112" };
  orgId = (await dbInternal.organization.create({ data })).id;
  const other = (await dbInternal.organization.create({ data })).id;
  keyId = (await dbInternal.apiKey.create({ data: { orgId, name: "=Shop", keyHash: crypto.randomUUID(), prefix: "abcd1234", scopesJson: "read" } })).id;
  await dbInternal.apiRequestLog.createMany({
    data: [
      row({ requestId: "3f2a9c1e-0000-4000-8000-000000000001" }),
      row({ method: "POST", status: 201, durationMs: 1500, path: "/api/v1/Invoice/cm5x8k2p90001qwer12345/send" }),
      row({ method: "POST", status: 404, errorCode: "NOT_FOUND", path: "/api/v1/Invoice/cm5x8k2p90002qwer12345/send", durationMs: 2500 }),
      row({ status: 500, createdAt: new Date("2027-03-08T23:30:00Z") }),
      row({ method: "POST", path: "/api/mcp", source: "MCP", tool: "list_invoices", apiKeyId: null, connectionId: "verbindung-1", durationMs: 40 }),
      row({ orgId: other, apiKeyId: null }),
    ],
  });
});

const count = async (filter: object) => (await listApiRequestLogs(orgId, filter)).total;

describe("Filter", () => {
  it("Status genau, als Klasse und zusammen mit nur Fehler", async () => {
    expect(await count({ status: "404" })).toBe(1);
    expect(await count({ status: 404 })).toBe(1);
    expect(await count({ status: "2xx" })).toBe(3);
    expect(await count({ errorsOnly: true })).toBe(2);
    expect(await count({ status: "2xx", errorsOnly: true })).toBe(0);
    await expect(count({ status: "abc" })).rejects.toThrow();
  });
  it("Methode, Kennung, Dauer und Quelle", async () => {
    expect(await count({ method: "POST" })).toBe(3);
    expect(await count({ requestId: "3f2a9c1e" })).toBe(1);
    expect(await count({ minMs: 1000 })).toBe(2);
    expect(await count({ source: "MCP" })).toBe(1);
    expect(await count({ connectionId: "verbindung-1" })).toBe(1);
    expect(await count({})).toBe(5);
  });
});

it("Auswertung: Berliner Tage, Schluessel, langsamste Adressen zusammengefasst", async () => {
  const s = await apiLogStats(orgId, 7, NOW);
  expect(s).toMatchObject({ total: 5, errors: 2, medianMs: 40 });
  expect(s.days).toHaveLength(7);
  // 23:30 UTC am 8. ist in Berlin schon der 9.
  expect(s.days.find((d) => d.day === "2027-03-09")).toEqual({ day: "2027-03-09", ok: 0, errors: 1 });
  expect(s.days.at(-1)).toEqual({ day: "2027-03-10", ok: 3, errors: 1 });
  expect(s.keys[0]).toMatchObject({ apiKeyId: keyId, total: 4, errors: 2 });
  expect(s.slowest[0]).toEqual({ method: "POST", path: "/api/v1/Invoice/{id}/send", count: 2, medianMs: 2000 });
  expect(s.slowest.some((x) => x.path === "list_invoices")).toBe(true);
});

it("CSV: dieselben Filter, Formelschutz, keine Inhalte", async () => {
  const csv = await apiLogCsv(orgId, { method: "POST", path: "send" }, await apiCallerNames(orgId));
  const lines = csv.trim().split("\r\n");
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("Adresse");
  expect(csv).toContain("'=Shop");
  expect(lines[0]).not.toMatch(/Body|Antwort/);
});
