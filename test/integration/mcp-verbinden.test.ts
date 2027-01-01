/** KI-Assistent verbinden: Zustimmung, Token, Erneuern, Trennen, und vor allem, was alles nicht gehen darf. */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: state.orgId }) }));

import { GET as protectedGet } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as serverGet } from "@/app/.well-known/oauth-authorization-server/route";
import { POST as mcpPost } from "@/app/api/mcp/route";
import { POST as revokePost } from "@/app/api/mcp/revoke/route";
import { POST as tokenPost } from "@/app/api/mcp/token/route";
import { createApiKey } from "@/domain/api-key/create";
import { NotFoundError } from "@/domain/errors";
import { checkAuthorizeRequest, decideAuthorizeRequest, readAuthorizeParams } from "@/domain/mcp/authorize";
import { clearClientCache, type ClientDeps } from "@/domain/mcp/client";
import { disconnect, listConnections, purgeMcp } from "@/domain/mcp/connections";
import { setMcpEnabled } from "@/domain/mcp/settings";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";

const BASE = "https://rechnungen.beispiel.example";
const RESOURCE = `${BASE}/api/mcp`;
const CLIENT = "https://assistent.example/oauth/client.json";
const REDIRECT = "https://assistent.example/callback";
const LOCAL = "http://localhost/callback";

let ownerId: string;
let calls = 0;
let metadata: Record<string, unknown>;
const deps: ClientDeps = {
  fetchImpl: (async () => {
    calls++;
    return new Response(JSON.stringify(metadata));
  }) as typeof fetch,
  lookupImpl: (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as ClientDeps["lookupImpl"],
};

beforeAll(async () => {
  vi.stubEnv("APP_BASE_URL", BASE);
  const data = { legalName: "Muster Assistent GmbH", addressLine1: "Musterweg 1", postalCode: "10115", city: "Berlin", taxNumber: "11/111/11111" };
  state.orgId = (await dbInternal.organization.create({ data })).id;
  ownerId = (await dbInternal.user.create({ data: { email: `inhaber-${state.orgId}@beispiel.example`, passwordHash: "x", role: "INHABER", orgId: state.orgId } })).id;
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(async () => {
  resetRateLimits();
  clearClientCache();
  metadata = { client_id: CLIENT, client_name: "Muster Assistent", redirect_uris: [REDIRECT, LOCAL], token_endpoint_auth_method: "none" };
  await dbInternal.user.update({ where: { id: ownerId }, data: { role: "INHABER", blockedAt: null } });
  await setMcpEnabled(state.orgId, true, ownerId);
});

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const params = (challenge: string, over: Record<string, string | undefined> = {}) => ({
  response_type: "code", client_id: CLIENT, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", resource: RESOURCE, ...over,
});
const allow = (access: "READ" | "WRITE" = "READ", irreversible = false) => ({ allow: true, access, irreversible });

async function authorize(decision: object = allow(), over: Record<string, string | undefined> = {}) {
  const { verifier, challenge } = pkce();
  const r = await decideAuthorizeRequest(state.orgId, ownerId, { request: params(challenge, over), decision }, deps);
  if ("error" in r) throw new Error(r.error);
  const url = new URL(r.location);
  return { verifier, url, code: url.searchParams.get("code")! };
}
const post = (handler: (r: Request) => Promise<Response>, path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  handler(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(form) }));
const token = (form: Record<string, string>, headers?: Record<string, string>) => post(tokenPost, "/api/mcp/token", form, headers);
const redeem = (code: string, verifier: string, over: Record<string, string> = {}) =>
  token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: CLIENT, redirect_uri: REDIRECT, resource: RESOURCE, ...over });
const refresh = (t: string, over: Record<string, string> = {}) => token({ grant_type: "refresh_token", refresh_token: t, client_id: CLIENT, ...over });

async function connect(decision?: object) {
  const { code, verifier } = await authorize(decision);
  const res = await redeem(code, verifier);
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string; scope: string; expires_in: number };
}

const rpc = (method: string, p: object = {}, auth?: string, headers: Record<string, string> = {}) =>
  mcpPost(new Request(RESOURCE, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: p }) }));
const V = "2026-07-28";
const modern = (method: string, p: Record<string, unknown>, auth: string, headers: Record<string, string> = {}) =>
  rpc(method, { ...p, _meta: { "io.modelcontextprotocol/protocolVersion": V, "io.modelcontextprotocol/clientCapabilities": {} } }, auth, { "mcp-protocol-version": V, "mcp-method": method, ...(typeof p.name === "string" ? { "mcp-name": p.name } : {}), ...headers });
const call = (name: string, auth: string, args: object = {}) => rpc("tools/call", { name, arguments: args }, auth);

describe("Ohne Anmeldung", () => {
  it("ist ab Werk aus: weder Werkzeuge noch Angaben noch Token", async () => {
    await setMcpEnabled(state.orgId, false, ownerId);
    for (const res of [await rpc("initialize"), await protectedGet(), await serverGet(), await refresh("egal")]) expect(res.status).toBe(404);
  });

  it("zeigt den Weg zur Anmeldung und nennt die noetigen Angaben", async () => {
    const res = await rpc("tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp", scope="read"`);
    expect(await (await protectedGet()).json()).toMatchObject({ resource: RESOURCE, authorization_servers: [BASE] });
    expect(await (await serverGet()).json()).toMatchObject({
      issuer: BASE, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
    });
  });

  it("lehnt falsche Token, fremde Herkunft und Token in der Adresse ab", async () => {
    expect((await rpc("tools/list", {}, "oigm_falsch")).status).toBe(401);
    expect((await rpc("tools/list", {}, "irgendwas")).status).toBe(401);
    const { access_token } = await connect();
    expect((await rpc("tools/list", {}, access_token, { origin: "https://boese.example" })).status).toBe(403);
    expect((await rpc("tools/list", {}, access_token, { origin: BASE })).status).toBe(200);
    const inUrl = await mcpPost(new Request(`${RESOURCE}?access_token=${access_token}`, { method: "POST", body: "{}" }));
    expect(inUrl.status).toBe(401);
  });

  it("bremst viele Versuche", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 130; i++) codes.push((await rpc("tools/list", {}, "oigm_falsch", { "cf-connecting-ip": "203.0.113.9" })).status);
    expect(codes.at(-1)).toBe(429);
    const t: number[] = [];
    for (let i = 0; i < 35; i++) t.push((await refresh("oigr_falsch")).status);
    expect(t.at(-1)).toBe(429);
  });
});

describe("Zustimmung", () => {
  const check = async (over: Record<string, string | undefined>) => checkAuthorizeRequest(readAuthorizeParams(params(pkce().challenge, over)), deps);

  it("zeigt Name, Rechner und Rueckweg", async () => {
    expect(await check({})).toMatchObject({ kind: "ok", client: { name: "Muster Assistent", host: "assistent.example" }, redirectHost: "assistent.example", loopback: false });
    expect(await check({ redirect_uri: "http://localhost:53682/callback" })).toMatchObject({ kind: "ok", loopback: true });
  });

  it("geht nie zu einer Adresse, die nicht zum Programm gehoert", async () => {
    for (const redirect_uri of [
      "https://boese.example/callback", `${REDIRECT}/`, `${REDIRECT}?x=1`, `${REDIRECT}#x`, "https://assistent.example.boese.example/callback", "https://assistent.example@boese.example/callback",
      "http://assistent.example/callback", "http://localhost/anders", "http://localhost.boese.example/callback", "http://127.0.0.1/callback", "javascript:alert(1)", "//boese.example", undefined,
    ]) expect(await check({ redirect_uri }), String(redirect_uri)).toMatchObject({ kind: "error" });
  });

  it("nimmt auch aus den Angaben des Programms nur https oder den eigenen Rechner", async () => {
    metadata.redirect_uris = ["javascript:alert(1)", "http://fremd.example/callback", "programm://callback"];
    for (const redirect_uri of metadata.redirect_uris as string[]) expect(await check({ redirect_uri })).toMatchObject({ kind: "error" });
  });

  it("verlangt PKCE, die richtige Adresse und den Code-Weg, leitet aber nicht von selbst weiter", async () => {
    for (const [over, error] of [
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: undefined }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://anders.example/api/mcp" }, "invalid_target"],
      [{ resource: undefined }, "invalid_target"],
    ] as const) {
      const r = await check(over);
      expect(r.kind).toBe("return");
      const back = new URL(r.kind === "return" ? r.backUrl : "");
      expect([back.origin + back.pathname, back.searchParams.get("error"), back.searchParams.get("iss"), back.searchParams.get("state")]).toEqual([REDIRECT, error, BASE, "st-1"]);
    }
    expect(readAuthorizeParams({ client_id: [CLIENT, "https://boese.example/x"] })).toBeNull();
  });

  it("prueft beim Zustimmen noch einmal und haelt Ablehnen fest", async () => {
    const before = await dbInternal.mcpConnection.count();
    const r = await decideAuthorizeRequest(state.orgId, ownerId, { request: params(pkce().challenge, { redirect_uri: "https://boese.example/cb" }), decision: allow() }, deps);
    expect(r).toHaveProperty("error");
    const { url } = await authorize({ allow: false });
    expect([url.searchParams.get("error"), url.searchParams.get("code"), url.searchParams.get("iss")]).toEqual(["access_denied", null, BASE]);
    expect(await dbInternal.mcpConnection.count()).toBe(before);
  });

  it("ohne oeffentliche Adresse geht nichts", async () => {
    vi.stubEnv("APP_BASE_URL", "");
    expect(await check({})).toMatchObject({ kind: "error" });
    vi.stubEnv("APP_BASE_URL", "http://rechnungen.beispiel.example");
    expect(await check({})).toMatchObject({ kind: "error" });
    vi.stubEnv("APP_BASE_URL", BASE);
  });
});

describe("Ausweis des Programms", () => {
  const check = (client_id: string, d: ClientDeps = deps) => checkAuthorizeRequest(params(pkce().challenge, { client_id }), d);

  it("ruft nur richtige https-Adressen ab", async () => {
    calls = 0;
    for (const id of ["http://assistent.example/c.json", "https://assistent.example", "https://assistent.example/", "https://a:b@assistent.example/c", "https://assistent.example:8443/c", "https://assistent.example/a/../c", `${CLIENT}#x`, "muster", `https://assistent.example/${"x".repeat(600)}`]) {
      expect(await check(id), id).toMatchObject({ kind: "error" });
    }
    expect(calls).toBe(0);
  });

  it("fragt keine internen Rechner ab", async () => {
    calls = 0;
    for (const address of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1"]) {
      const lookupImpl = (async () => [{ address, family: 4 }]) as unknown as ClientDeps["lookupImpl"];
      expect(await check(CLIENT, { ...deps, lookupImpl })).toMatchObject({ kind: "error" });
    }
    expect(calls).toBe(0);
  });

  it("glaubt nur einem Dokument, das seine eigene Adresse nennt", async () => {
    metadata.client_id = "https://anders.example/client.json";
    expect(await check(CLIENT)).toMatchObject({ kind: "error" });
    metadata = { client_id: CLIENT, client_name: "X", redirect_uris: [] };
    expect(await check(CLIENT)).toMatchObject({ kind: "error" });
    metadata = { client_id: CLIENT, client_name: "X", redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_post" };
    expect(await check(CLIENT)).toMatchObject({ kind: "error" });
    const redirecting = { ...deps, fetchImpl: (async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })) as unknown as typeof fetch };
    expect(await check(CLIENT, redirecting)).toMatchObject({ kind: "error" });
    const huge = { ...deps, fetchImpl: (async () => new Response("x".repeat(40_000))) as unknown as typeof fetch };
    expect(await check(CLIENT, huge)).toMatchObject({ kind: "error" });
  });
});

describe("Token", () => {
  it("speichert nur Pruefsummen und liefert kurzlebige Token", async () => {
    const { code, verifier } = await authorize(allow("WRITE"));
    const res = await redeem(code, verifier);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const t = await res.json();
    expect(t).toMatchObject({ token_type: "Bearer", expires_in: 1800, scope: "read write" });
    const stored = JSON.stringify([await dbInternal.mcpToken.findMany(), await dbInternal.mcpAuthCode.findMany(), await dbInternal.activityLog.findMany({ where: { entityType: "MCP_CONNECTION" } })]);
    for (const secret of [code, t.access_token, t.refresh_token]) expect(stored).not.toContain(secret);
  });

  it("loest einen Code nur mit allen passenden Angaben ein", async () => {
    for (const over of [{ code_verifier: pkce().verifier }, { client_id: "https://boese.example/c.json" }, { redirect_uri: LOCAL }, { code: "falsch" }]) {
      const { code, verifier } = await authorize();
      const res = await redeem(code, verifier, over as unknown as Record<string, string>);
      expect([res.status, (await res.json()).error]).toEqual([400, "invalid_grant"]);
    }
    const { code, verifier } = await authorize();
    expect((await (await redeem(code, verifier, { resource: "https://anders.example/api/mcp" })).json()).error).toBe("invalid_target");
    await dbInternal.mcpAuthCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await (await redeem(code, verifier)).json()).error).toBe("invalid_grant");
  });

  it("beendet die Verbindung, wenn ein Code zweimal kommt", async () => {
    const { code, verifier } = await authorize();
    const t = await (await redeem(code, verifier)).json();
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(200);
    expect((await redeem(code, verifier)).status).toBe(400);
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(401);
    expect((await refresh(t.refresh_token)).status).toBe(400);
  });

  it("von zwei gleichzeitigen Versuchen mit einem Code bleibt keiner verbunden", async () => {
    const { code, verifier } = await authorize();
    const res = await Promise.all([redeem(code, verifier), redeem(code, verifier)]);
    expect(res.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    for (const r of res) if (r.status === 200) expect((await rpc("tools/list", {}, (await r.json()).access_token)).status).toBe(401);
  });

  it("erneuert genau einmal; ein altes Erneuerungstoken beendet die Verbindung", async () => {
    const first = await connect();
    const second = await (await refresh(first.refresh_token)).json();
    expect(second.access_token).not.toBe(first.access_token);
    expect((await rpc("tools/list", {}, second.access_token)).status).toBe(200);
    expect((await refresh(first.refresh_token)).status).toBe(400);
    expect((await rpc("tools/list", {}, second.access_token)).status).toBe(401);
    expect((await refresh(second.refresh_token)).status).toBe(400);
  });

  it("erneuert nicht fuer ein anderes Programm, und ein Zugriffstoken erneuert nichts", async () => {
    const t = await connect();
    expect((await refresh(t.refresh_token, { client_id: "https://boese.example/c.json" })).status).toBe(400);
    expect((await refresh(t.access_token)).status).toBe(400);
    expect((await rpc("tools/list", {}, t.refresh_token)).status).toBe(401);
    expect((await refresh(t.refresh_token)).status).toBe(200);
  });

  it("nimmt nur Formulare, ohne doppelte Angaben und fremde Herkunft", async () => {
    const json = await tokenPost(new Request(`${BASE}/api/mcp/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(json.status).toBe(400);
    const twice = await tokenPost(new Request(`${BASE}/api/mcp/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=refresh_token&client_id=a&client_id=b&refresh_token=x" }));
    expect((await twice.json()).error).toBe("invalid_request");
    expect((await token({ grant_type: "password" })).status).toBe(400);
    expect((await token({ grant_type: "refresh_token" }, { origin: "https://boese.example" })).status).toBe(403);
  });

  it("gilt nur fuer diese Adresse und nur bis zum Ablauf", async () => {
    const t = await connect();
    vi.stubEnv("APP_BASE_URL", "https://umgezogen.example");
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(401);
    vi.stubEnv("APP_BASE_URL", BASE);
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(200);
    await dbInternal.mcpToken.updateMany({ where: { kind: "ACCESS" }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(401);
  });
});

describe("Ende einer Verbindung", () => {
  it("Trennen, Abmelden, Sperren und Ausschalten wirken sofort", async () => {
    const works = async (t: { access_token: string }) => (await rpc("tools/list", {}, t.access_token)).status;
    const a = await connect();
    const [row] = await listConnections(state.orgId);
    expect(row).toMatchObject({ name: "Muster Assistent", host: "assistent.example", access: "READ" });
    await expect(disconnect("anderes-unternehmen", row!.id, ownerId)).rejects.toBeInstanceOf(NotFoundError);
    await disconnect(state.orgId, row!.id, ownerId);
    expect([await works(a), (await refresh(a.refresh_token)).status]).toEqual([401, 400]);

    const b = await connect();
    expect((await post(revokePost, "/api/mcp/revoke", { token: b.refresh_token, client_id: "https://boese.example/c" })).status).toBe(200);
    expect(await works(b)).toBe(200);
    expect((await post(revokePost, "/api/mcp/revoke", { token: b.refresh_token, client_id: CLIENT })).status).toBe(200);
    expect(await works(b)).toBe(401);

    const c = await connect();
    await dbInternal.user.update({ where: { id: ownerId }, data: { blockedAt: new Date() } });
    expect([await works(c), (await refresh(c.refresh_token)).status]).toEqual([401, 400]);
    await dbInternal.user.update({ where: { id: ownerId }, data: { blockedAt: null, role: "MITARBEIT" } });
    expect(await works(c)).toBe(401);
    await dbInternal.user.update({ where: { id: ownerId }, data: { role: "INHABER" } });
    expect(await works(c)).toBe(200);
    await setMcpEnabled(state.orgId, false, ownerId);
    expect(await works(c)).toBe(404);
  });

  it("raeumt Abgelaufenes auf und laesst Lebendes stehen", async () => {
    const t = await connect();
    await purgeMcp(new Date());
    expect((await rpc("tools/list", {}, t.access_token)).status).toBe(200);
    await purgeMcp(new Date(Date.now() + 200 * 86_400_000));
    expect([await dbInternal.mcpToken.count(), await dbInternal.mcpAuthCode.count(), await dbInternal.mcpConnection.count({ where: { orgId: state.orgId } })]).toEqual([0, 0, 0]);
  });
});

describe("Was ein Assistent darf", () => {
  it("nur lesen: Aenderndes steht nicht in der Liste und wird abgelehnt", async () => {
    const { access_token: t } = await connect();
    const names = (await (await rpc("tools/list", {}, t)).json()).result.tools.map((x: { name: string }) => x.name);
    expect(names).toContain("list_customers");
    expect(names).not.toContain("upsert_customer");
    const r = (await (await call("upsert_customer", t, { name: "Neu" })).json()).result;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("nur lesen");
    expect(await dbInternal.customer.count({ where: { orgId: state.orgId } })).toBe(0);
  });

  it("schreiben ohne den eigenen Haken: kein Festschreiben, auch nicht ueber eine Angabe beim Anlegen", async () => {
    const { access_token: t, scope } = await connect(allow("WRITE"));
    expect(scope).toBe("read write");
    for (const [name, args] of [["finalize_invoice", { invoice: "x" }], ["send_email", {}], ["create_invoice", { customer: "x", lines: [], finalize: true, idempotencyKey: "k" }]] as const) {
      const r = (await (await call(name, t, args)).json()).result;
      expect([name, r.isError, /nicht erlaubt/.test(r.content[0].text)]).toEqual([name, true, true]);
    }
    for (const name of ["create_api_key", "setup_company", "upsert_webhook", "export_invoice"]) expect((await (await call(name, t)).json()).result.isError, name).toBe(true);
    const made = (await (await call("upsert_customer", t, { type: "BUSINESS", name: "Kunde vom Assistenten", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" })).json()).result;
    expect(made.isError, made.content[0].text).toBe(false);
  });

  it("der Haken ohne Schreiben zaehlt nicht", async () => {
    expect((await connect({ allow: true, access: "READ", irreversible: true })).scope).toBe("read");
    expect((await connect(allow("WRITE", true))).scope).toBe("read write send");
  });

  it("jeder Aufruf steht im Protokoll, auch wenn es sonst aus ist", async () => {
    const { access_token: t } = await connect();
    const [row] = await listConnections(state.orgId);
    await call("list_customers", t);
    await call("finalize_invoice", t, { invoice: "x" });
    await call("gibt_es_nicht", t);
    await vi.waitFor(async () => {
      const logged = await dbInternal.apiRequestLog.findMany({ where: { orgId: state.orgId, connectionId: row!.id }, orderBy: { createdAt: "asc" } });
      expect(logged.map((l) => [l.source, l.tool, l.status, l.requestBody])).toEqual([["MCP", "list_customers", 200, null], ["MCP", "finalize_invoice", 403, null], ["MCP", "gibt_es_nicht", 404, null]]);
    });
  });
});

describe("API-Schluessel statt Anmeldung", () => {
  const key = async (scopes: string[], over: object = {}) => (await createApiKey(state.orgId, { name: "KI", scopes, ...over } as never)).token;
  const list = async (t: string): Promise<string[]> => (await (await rpc("tools/list", {}, t)).json()).result.tools.map((x: { name: string }) => x.name);

  it("richtet sich nach Berechtigungen und Bereichen des Schluessels", async () => {
    expect(await list(await key(["read"]))).not.toContain("upsert_customer");
    expect(await list(await key(["read", "write"]))).not.toContain("finalize_invoice");
    expect(await list(await key(["send"]))).toEqual([]);
    const all = await list(await key(["read", "write", "send", "admin"]));
    expect(all).toEqual(expect.arrayContaining(["finalize_invoice", "create_api_key"]));
    const customers = await list(await key(["read"], { rights: { KUNDEN: "READ" } }));
    expect(customers).toContain("list_customers");
    expect(customers).not.toContain("list_invoices");
  });

  it("haelt die erlaubten Adressen ein", async () => {
    const t = await key(["read"], { allowedIps: ["203.0.113.7"] });
    expect((await rpc("tools/list", {}, t, { "cf-connecting-ip": "203.0.113.7" })).status).toBe(200);
    expect((await rpc("tools/list", {}, t, { "cf-connecting-ip": "198.51.100.1" })).status).toBe(403);
  });
});

describe("Protokoll der beiden Generationen", () => {
  let t: string;
  beforeEach(async () => void (t = (await connect()).access_token));
  const body = async (r: Response) => ({ status: r.status, json: await r.json() });

  it("aeltere Programme: initialize, Mitteilung, ping", async () => {
    expect((await body(await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } }, t))).json.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect((await body(await rpc("initialize", { protocolVersion: "2024-01-01" }, t))).json.result.protocolVersion).toBe("2025-11-25");
    const note = await mcpPost(new Request(RESOURCE, { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }));
    expect([note.status, await note.text()]).toEqual([202, ""]);
    expect((await body(await rpc("ping", {}, t, { "mcp-protocol-version": "2025-11-25" }))).json.result).toEqual({});
    expect((await body(await rpc("resources/list", {}, t))).json.error.code).toBe(-32601);
  });

  it("neue Programme: server/discover, Liste, Aufruf", async () => {
    const d = (await body(await modern("server/discover", {}, t))).json.result;
    expect(d).toMatchObject({ resultType: "complete", capabilities: { tools: {} }, cacheScope: "private" });
    expect(d.supportedVersions).toContain(V);
    expect((await body(await modern("tools/list", {}, t))).json.result).toMatchObject({ resultType: "complete", cacheScope: "private", ttlMs: expect.any(Number) });
    const r = (await body(await modern("tools/call", { name: "list_customers", arguments: {} }, t))).json.result;
    expect([r.resultType, r.isError]).toEqual(["complete", false]);
    const encoded = `=?base64?${Buffer.from("list_customers").toString("base64")}?=`;
    expect((await modern("tools/call", { name: "list_customers", arguments: {} }, t, { "mcp-name": encoded })).status).toBe(200);
  });

  it("weist Widersprueche zwischen Kopfzeile und Inhalt ab", async () => {
    const wrong = [
      await modern("tools/call", { name: "list_customers" }, t, { "mcp-name": "list_invoices" }),
      await modern("tools/list", {}, t, { "mcp-method": "tools/call" }),
      await modern("tools/list", {}, t, { "mcp-protocol-version": "2025-11-25" }),
      await rpc("tools/list", {}, t, { "mcp-protocol-version": V, "mcp-method": "tools/list" }),
    ];
    for (const r of wrong) expect(await body(r)).toMatchObject({ status: 400, json: { error: { code: -32020 } } });
    expect(await body(await rpc("tools/list", {}, t, { "mcp-protocol-version": "1999-01-01" }))).toMatchObject({ status: 400, json: { error: { code: -32022, data: { supported: expect.arrayContaining([V]) } } } });
    expect(await body(await modern("initialize", {}, t))).toMatchObject({ status: 404, json: { error: { code: -32601 } } });
  });

  it("uebersteht Unsinn", async () => {
    const raw = (b: string) => mcpPost(new Request(RESOURCE, { method: "POST", headers: { authorization: `Bearer ${t}` }, body: b }));
    for (const b of ["", "{", "[]", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', "null", '{"id":1}', '{"jsonrpc":"1.0","id":1,"method":"ping"}']) expect((await raw(b)).status, b).toBe(400);
    expect((await body(await rpc("tools/call", { name: 5 }, t))).json.error.code).toBe(-32602);
    expect((await body(await rpc("tools/call", { name: "__proto__" }, t))).json.error.code).toBe(-32602);
    expect((await body(await call("get_invoice", t, { invoice: { böse: 1 } }))).json.result.isError).toBe(true);
  });
});
