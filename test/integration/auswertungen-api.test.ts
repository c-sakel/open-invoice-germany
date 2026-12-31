import { beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: orgStore.id }) }));

import { GET as breakdownGet } from "@/app/api/v1/Report/breakdown/route";
import { GET as openItemsGet } from "@/app/api/v1/Report/openItems/route";
import { breakdownReportSchema, openItemsReportSchema } from "@/api/serializers/reporting";
import { createApiKey } from "@/domain/api-key/create";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";

const CUSTOMERS = 3000;
const INVOICES = 4000;
let token: string;
let otherToken: string;

const ctx = { params: Promise.resolve({}) };
const call = (get: typeof openItemsGet, query: string, key = token) => get(new Request(`http://x/api/v1/Report/x?${query}`, { headers: { authorization: `Bearer ${key}` } }) as never, ctx as never);

beforeAll(async () => {
  resetRateLimits();
  const org = async (legalName: string) => (await dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
  const [a, b] = [await org("Große Muster GmbH"), await org("Leere Muster GmbH")];
  orgStore.id = a;
  token = (await createApiKey(a, { name: "Lesen", scopes: ["read"] })).token;
  otherToken = (await createApiKey(b, { name: "Lesen", scopes: ["read"] })).token;
  await dbInternal.customer.createMany({ data: Array.from({ length: CUSTOMERS }, (_, i) => ({ id: `ausw-c${i}`, orgId: a, name: `Kunde ${i}`, addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" })) as never });
  await dbInternal.invoice.createMany({
    data: Array.from({ length: INVOICES }, (_, i) => ({
      id: `ausw-i${i}`, orgId: a, customerId: `ausw-c${i % CUSTOMERS}`, number: `AUSW-${i}`, status: "SENT", issueDate: new Date("2024-05-01T00:00:00Z"), dueDate: new Date("2024-05-15T00:00:00Z"),
      netTotalCents: 10000, taxTotalCents: 1900, grossTotalCents: 11900,
    })) as never,
  });
}, 60_000);

/** Zählt Datenbankabfragen während `run`. */
async function queries(run: () => Promise<unknown>): Promise<number> {
  const spies = [dbInternal.invoice, dbInternal.payment, dbInternal.customer, dbInternal.invoiceLine].map((m) => vi.spyOn(m, "findMany"));
  await run();
  const n = spies.reduce((s, x) => s + x.mock.calls.length, 0);
  spies.forEach((s) => s.mockRestore());
  return n;
}

describe("Auswertungen über die Schnittstelle", () => {
  it("liefert offene Posten seitenweise, schnell und passend zum Schema", async () => {
    const start = Date.now();
    const res = await call(openItemsGet, "asOf=2024-06-01&limit=50&offset=50");
    const took = Date.now() - start;
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: unknown };
    const r = openItemsReportSchema.parse(data);
    expect(r.groups).toHaveLength(50);
    expect(r).toMatchObject({ asOf: "2024-06-01", groupCount: CUSTOMERS, itemCount: INVOICES, totals: [{ openCents: INVOICES * 11900, buckets: { D1_30: INVOICES * 11900 } }] });
    expect(took).toBeLessThan(3000);
  });

  it("braucht für 3.000 Kontakte nur wenige Abfragen", async () => {
    expect(await queries(() => call(openItemsGet, "asOf=2024-06-01"))).toBeLessThan(12);
  });

  it("liefert Umsätze passend zum Schema und trennt Firmen", async () => {
    const res = await call(breakdownGet, "by=customers&period=year&from=2024-01-01");
    const r = breakdownReportSchema.parse(((await res.json()) as { data: unknown }).data);
    expect(r).toMatchObject({ rowCount: CUSTOMERS, totals: [{ currency: "EUR", cents: INVOICES * 10000 }] });
    const foreign = breakdownReportSchema.parse(((await (await call(breakdownGet, "from=2024-01-01", otherToken)).json()) as { data: unknown }).data);
    expect(foreign.rows).toEqual([]);
  });

  it("weist falsche Angaben und fehlende Schlüssel ab", async () => {
    expect((await call(openItemsGet, "asOf=2024-02-30")).status).toBe(400);
    expect((await call(breakdownGet, "by=egal")).status).toBe(400);
    expect((await call(openItemsGet, "", "falsch")).status).toBe(401);
  });
});
