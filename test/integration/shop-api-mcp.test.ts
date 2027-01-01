/** REST und MCP der Onlineshops: nur lesend, ohne Zugangsdaten, je Firma getrennt. Nur gegen eine Attrappe. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
  findActiveOrg: async () => (orgStore.id ? { id: orgStore.id } : null),
}));

import { server } from "@/mcp/server";
import { GET as shops } from "@/app/api/v1/Shop/route";
import { GET as shop } from "@/app/api/v1/Shop/[id]/route";
import { GET as orders } from "@/app/api/v1/ShopOrder/route";
import { GET as order } from "@/app/api/v1/ShopOrder/[id]/route";
import { shopDetailSchema, shopOrderSchema, shopSchema } from "@/api/serializers/shop";
import { createApiKey } from "@/domain/api-key/create";
import { runShopNow } from "@/domain/shop/run";
import { connectShop, saveShopSettings } from "@/domain/shop/store";
import { resetRateLimits } from "@/lib/rate-limit";
import { mkPostingOrg } from "../helpers/posting-fixtures";
import { FakeWoo } from "../helpers/shop-fixtures";

const at = (day: string) => new Date(`2031-${day}T10:00:00.000Z`);
let id = "";
let token = "";
let strange = "";

beforeAll(async () => {
  process.env.AUTH_SECRET = "shop-test-geheimnis-0123456789abcdef";
  const [a, b] = [await mkPostingOrg({ year: 2031, enabled: true }), await mkPostingOrg({ year: 2031, enabled: false })];
  orgStore.id = a.orgId;
  const woo = new FakeWoo();
  const deps = { http: woo.http, wait: async () => {} };
  ({ id } = await connectShop(a.orgId, { provider: "WOOCOMMERCE", name: "Tassenladen", address: "api-shop.example.com", key: "ck_test", secret: "cs_test" }, "tester", { now: at("02-01"), deps }));
  await saveShopSettings(a.orgId, id, { mode: "INVOICE", importFrom: "2031-01-01" }, { activate: true, now: at("02-01") });
  const base = { day: at("02-03").toISOString(), total: "23.80", tax: "3.80", items: [{ id: 1, sku: "T1", quantity: 1, net: "20.00", tax: "3.80" }] };
  woo.orders = [{ ...base, id: 1 }, { ...base, id: 2, total: "99.00" }];
  await runShopNow(a.orgId, id, "tester", at("02-04"), deps);
  token = (await createApiKey(a.orgId, { name: "Lesen", scopes: ["read"], expiresAt: null })).token;
  strange = (await createApiKey(b.orgId, { name: "Fremd", scopes: ["read"], expiresAt: null })).token;
});
beforeEach(() => resetRateLimits());

const req = (url: string, t = token) => new Request(`http://x/api/v1/${url}`, { headers: { authorization: `Bearer ${t}` } });
const at2 = (value: string) => ({ params: Promise.resolve({ id: value }) });
const none = { params: Promise.resolve({}) };
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const t = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools[name]!;
  const r = await t.handler(args);
  return { error: r.isError === true, text: r.content[0]!.text };
};

describe("REST", () => {
  it("zeigt Shops und Protokoll ohne Zugangsdaten", async () => {
    const list = await (await shops(req("Shop"), none)).json();
    expect(list.total).toBe(1);
    expect(shopSchema.strict().parse(list.data[0])).toMatchObject({ id, provider: "WOOCOMMERCE", status: "ACTIVE", mode: "INVOICE", importFrom: "2031-01-01", lastRunOk: true });
    const one = await (await shop(req(`Shop/${id}`), at2(id))).json();
    expect(shopDetailSchema.strict().parse(one.data).runs).toMatchObject([{ error: null, ordersNew: 2 }]);
    for (const secret of ["ck_test", "cs_test", "secrets", "token"]) expect(JSON.stringify([list, one])).not.toContain(secret);
  });

  it("listet Bestellungen mit Stand, Grund und Beleg und filtert", async () => {
    const all = await (await orders(req("ShopOrder"), none)).json();
    expect(all).toMatchObject({ total: 2, offset: 0 });
    for (const o of all.data) shopOrderSchema.strict().parse(o);
    const done = await (await orders(req(`ShopOrder?status=done&shopId=${id}`), none)).json();
    expect(done.data).toMatchObject([{ number: "1", state: "DONE", needsUser: false, problem: null, grossCents: 2_380, invoice: { status: "DRAFT" } }]);
    const review = await (await orders(req("ShopOrder?status=review"), none)).json();
    expect(review.data).toMatchObject([{ number: "2", state: "REVIEW", needsUser: true, invoice: null, problem: { code: "SUM_MISMATCH" } }]);
    expect((await (await order(req("ShopOrder/x"), at2(review.data[0].id))).json()).data).toEqual(review.data[0]);
    expect((await orders(req("ShopOrder?status=quatsch"), none)).status).toBe(400);
  });

  it("gibt einer fremden Firma nichts heraus", async () => {
    const mine = (await (await orders(req("ShopOrder"), none)).json()).data[0].id as string;
    expect((await (await shops(req("Shop", strange), none)).json()).total).toBe(0);
    expect((await (await orders(req(`ShopOrder?shopId=${id}`, strange), none)).json()).total).toBe(0);
    expect((await shop(req("Shop/x", strange), at2(id))).status).toBe(404);
    expect((await order(req("ShopOrder/x", strange), at2(mine))).status).toBe(404);
  });
});

describe("MCP", () => {
  it("liefert dieselben Objekte wie REST", async () => {
    expect(JSON.parse((await tool("list_shops")).text)).toEqual((await (await shops(req("Shop"), none)).json()).data);
    expect(JSON.parse((await tool("get_shop", { id })).text)).toEqual((await (await shop(req("Shop/x"), at2(id))).json()).data);
    const rest = await (await orders(req("ShopOrder"), none)).json();
    expect(JSON.parse((await tool("list_shop_orders")).text)).toEqual(rest);
    expect(JSON.parse((await tool("get_shop_order", { id: rest.data[0].id })).text)).toEqual(rest.data[0]);
    expect(await tool("get_shop", { id: "fremd" })).toMatchObject({ error: true, text: expect.stringContaining("nicht gefunden") });
  });
});
