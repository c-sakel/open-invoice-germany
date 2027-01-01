/** API-Schluessel: Bereiche, Absenderadressen, aendern und erneuern, geprueft ueber echte /api/v1-Routen. Jahr ohne Rechnungsbezug. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as healthGet } from "@/app/api/v1/System/health/route";
import { GET as bankGet } from "@/app/api/v1/BankTransaction/route";
import { GET as contactGet, POST as contactPost } from "@/app/api/v1/Contact/route";
import { PATCH as keyPatch } from "@/app/api/v1/ApiKey/[id]/route";
import { POST as keyRotate } from "@/app/api/v1/ApiKey/[id]/rotate/route";
import { POST as keyPost } from "@/app/api/v1/ApiKey/route";
import { GET as pingGet } from "@/app/api/v1/ping/route";
import { createApiKey } from "@/domain/api-key/create";
import { listApiKeys } from "@/domain/api-key/list";
import { revokeApiKey } from "@/domain/api-key/revoke";
import { rotateApiKey, updateApiKey } from "@/domain/api-key/update";
import { saveApiSettings } from "@/domain/api-log/settings";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";

let orgId: string;
let otherOrgId: string;

beforeAll(async () => {
  const data = { legalName: "Muster Schlüssel GmbH", addressLine1: "Musterweg 1", postalCode: "10115", city: "Berlin", taxNumber: "11/111/11111" };
  orgId = (await dbInternal.organization.create({ data })).id;
  otherOrgId = (await dbInternal.organization.create({ data })).id;
});
beforeEach(() => resetRateLimits());

const req = (path: string, token: string, { method = "GET", body, ip }: { method?: string; body?: unknown; ip?: string } = {}) =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const contact = { name: "Muster Kunde", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" };

describe("Bereiche", () => {
  it("nur der freigegebene Bereich, und nur in der freigegebenen Stufe", async () => {
    const { token } = await createApiKey(orgId, { name: "Kunden lesen", scopes: ["read", "write"], rights: { KUNDEN: "READ" } });
    expect((await contactGet(req("/api/v1/Contact", token))).status).toBe(200);
    const write = await contactPost(req("/api/v1/Contact", token, { method: "POST", body: contact }));
    expect(write.status).toBe(403);
    expect((await write.json()).error.message).toContain("Kunden & Produkte");
    expect((await bankGet(req("/api/v1/BankTransaction", token))).status).toBe(403);
    expect((await pingGet(req("/api/v1/ping", token))).status).toBe(200);
  });

  it("ein Schluessel ohne Auswahl darf wie bisher alle Bereiche", async () => {
    const { token } = await createApiKey(orgId, { name: "Alt", scopes: ["read"] });
    expect((await contactGet(req("/api/v1/Contact", token))).status).toBe(200);
    expect((await bankGet(req("/api/v1/BankTransaction", token))).status).toBe(200);
  });

  it("Verwalten und Bereichsauswahl schliessen sich aus, beim Anlegen, beim Aendern und in der Datenbank", async () => {
    await expect(createApiKey(orgId, { name: "x", scopes: ["admin"], rights: { KUNDEN: "READ" } })).rejects.toThrow();
    const key = await createApiKey(orgId, { name: "y", scopes: ["read"], rights: { KUNDEN: "READ" } });
    await expect(updateApiKey(orgId, key.id, { scopes: ["read", "admin"] }, "test")).rejects.toThrow("alle Bereiche");
    await dbInternal.apiKey.update({ where: { id: key.id }, data: { scopesJson: "admin" } });
    expect((await healthGet(req("/api/v1/System/health", key.token))).status).toBe(403);
  });

  it("unlesbare Rechte heissen kein Zugriff", async () => {
    const key = await createApiKey(orgId, { name: "kaputt", scopes: ["read"], rights: { KUNDEN: "READ" } });
    await dbInternal.apiKey.update({ where: { id: key.id }, data: { rightsJson: "{" } });
    expect((await contactGet(req("/api/v1/Contact", key.token))).status).toBe(403);
  });

  it("eine Auswahl ohne Bereich wird abgelehnt", async () => {
    await expect(createApiKey(orgId, { name: "leer", scopes: ["read"], rights: {} })).rejects.toThrow();
    await expect(createApiKey(orgId, { name: "leer", scopes: ["read"], rights: { KUNDEN: "NONE" } })).rejects.toThrow();
  });
});

describe("Absenderadressen", () => {
  it("nur freigegebene Adressen; unbekannte Adresse zaehlt als fremd", async () => {
    const { token, id } = await createApiKey(orgId, { name: "Fest", scopes: ["read"], allowedIps: ["203.0.113.0/24"] });
    expect((await pingGet(req("/api/v1/ping", token, { ip: "203.0.113.9" }))).status).toBe(200);
    expect((await dbInternal.apiKey.findUniqueOrThrow({ where: { id } })).lastUsedIp).toBe("203.0.113.9");
    const denied = await pingGet(req("/api/v1/ping", token, { ip: "198.51.100.1" }));
    expect(denied.status).toBe(403);
    expect((await pingGet(req("/api/v1/ping", token))).status).toBe(403);
  });

  it("der abgewiesene Versuch steht im Protokoll", async () => {
    await saveApiSettings(orgId, { logRequests: true, logBodies: false, retentionDays: 7, maxRows: 100 });
    const { token, id } = await createApiKey(orgId, { name: "Fest 2", scopes: ["read"], allowedIps: ["203.0.113.1"] });
    await contactGet(req("/api/v1/Contact", token, { ip: "198.51.100.1" }));
    let row = null;
    for (let i = 0; i < 50 && !row; i++) {
      await new Promise((r) => setTimeout(r, 20));
      row = await dbInternal.apiRequestLog.findFirst({ where: { orgId, apiKeyId: id } });
    }
    expect(row).toMatchObject({ status: 403, ip: "198.51.100.1", source: "REST" });
  });

  it("ein begrenzter Schluessel kann keinen freieren anlegen und sich selbst nicht befreien", async () => {
    const { token, id } = await createApiKey(orgId, { name: "Verwalter", scopes: ["admin"], allowedIps: ["203.0.113.0/24"] });
    const ip = "203.0.113.5";
    const post = (body: unknown) => keyPost(req("/api/v1/ApiKey", token, { method: "POST", body, ip }));
    const inherited = await post({ name: "Kind", scopes: ["read"] });
    expect((await inherited.json()).data.allowedIps).toEqual(["203.0.113.0/24"]);
    expect((await post({ name: "Kind", scopes: ["read"], allowedIps: ["198.51.100.1"] })).status).toBe(400);
    const free = await keyPatch(req(`/api/v1/ApiKey/${id}`, token, { method: "PATCH", body: { allowedIps: null }, ip }), ctx(id));
    expect((await free.json()).data.allowedIps).toEqual(["203.0.113.0/24"]);
  });
});

describe("Aendern", () => {
  it("aendert nur genannte Felder", async () => {
    const key = await createApiKey(orgId, { name: "Shop", scopes: ["read"], rights: { KUNDEN: "READ" }, allowedIps: ["203.0.113.1"] });
    const after = await updateApiKey(orgId, key.id, { name: "Shop neu" }, "test");
    expect(after).toMatchObject({ name: "Shop neu", scopes: ["read"], allowedIps: ["203.0.113.1"] });
    expect(after.rights?.KUNDEN).toBe("READ");
    expect((await updateApiKey(orgId, key.id, { rights: null, allowedIps: null }, "test"))).toMatchObject({ rights: null, allowedIps: null });
  });

  it("fremde Organisation und widerrufene Schluessel bleiben unberuehrt", async () => {
    const key = await createApiKey(orgId, { name: "Fremd", scopes: ["read"] });
    await expect(updateApiKey(otherOrgId, key.id, { name: "x" }, "test")).rejects.toThrow("nicht gefunden");
    await expect(rotateApiKey(otherOrgId, key.id, {}, "test")).rejects.toThrow("nicht gefunden");
    await revokeApiKey(orgId, key.id);
    await expect(updateApiKey(orgId, key.id, { name: "x" }, "test")).rejects.toThrow("widerrufen");
    await expect(rotateApiKey(orgId, key.id, {}, "test")).rejects.toThrow("widerrufen");
  });
});

describe("Erneuern", () => {
  it("neuer Schluessel mit denselben Rechten, der alte gilt in der Uebergangszeit weiter", async () => {
    const old = await createApiKey(orgId, { name: "Dreh", scopes: ["read"], rights: { KUNDEN: "READ" }, allowedIps: ["203.0.113.1"] });
    const now = new Date();
    const { key, oldValidUntil } = await rotateApiKey(orgId, old.id, { graceHours: 24 }, "test", now);
    expect(key).toMatchObject({ name: "Dreh", scopes: ["read"], allowedIps: ["203.0.113.1"], replacesId: old.id, expiresAt: null });
    expect(key.rights).toMatchObject({ KUNDEN: "READ", BANK: "NONE" });
    expect(oldValidUntil).toEqual(new Date(now.getTime() + 86_400_000));
    for (const t of [old.token, key.token]) expect((await contactGet(req("/api/v1/Contact", t, { ip: "203.0.113.1" }))).status).toBe(200);
    await dbInternal.apiKey.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await contactGet(req("/api/v1/Contact", old.token, { ip: "203.0.113.1" }))).status).toBe(401);
  });

  it("0 Stunden widerruft sofort, ein zweites Mal geht nicht", async () => {
    const old = await createApiKey(orgId, { name: "Sofort", scopes: ["read"] });
    expect((await rotateApiKey(orgId, old.id, { graceHours: 0 }, "test")).oldValidUntil).toBeNull();
    expect((await pingGet(req("/api/v1/ping", old.token))).status).toBe(401);
    const two = await createApiKey(orgId, { name: "Zweimal", scopes: ["read"] });
    const results = await Promise.allSettled([rotateApiKey(orgId, two.id, {}, "a"), rotateApiKey(orgId, two.id, {}, "b")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(rotateApiKey(orgId, two.id, {}, "c")).rejects.toThrow("schon erneuert");
  });

  it("verlaengert nie einen Schluessel, der vorher ablaeuft; die Laufzeit beginnt neu", async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const old = await createApiKey(orgId, { name: "Kurz", scopes: ["read"], expiresAt: soon });
    const { key, oldValidUntil } = await rotateApiKey(orgId, old.id, { graceHours: 720 }, "test");
    expect(oldValidUntil?.toISOString()).toBe(soon);
    expect(key.expiresAt!.getTime()).toBeGreaterThan(Date.parse(soon));
  });

  it("ueber die API nur mit admin; weder Protokoll noch Wiederholung speichern das Token", async () => {
    const target = await createApiKey(orgId, { name: "Ziel", scopes: ["read"] });
    const reader = await createApiKey(orgId, { name: "Leser", scopes: ["read", "write", "send"] });
    const admin = await createApiKey(orgId, { name: "Chef", scopes: ["admin"] });
    const call = (token: string) => keyRotate(new Request("http://localhost/api/v1/ApiKey/x/rotate", { method: "POST", headers: { authorization: `Bearer ${token}`, "idempotency-key": "dreh-1" }, body: "{}" }), ctx(target.id));
    expect((await call(reader.token)).status).toBe(403);
    const res = await call(admin.token);
    expect(res.status).toBe(201);
    const { token } = (await res.json()).data as { token: string };
    expect(JSON.stringify(await dbInternal.activityLog.findMany({ where: { orgId, entityType: "API_KEY" } }))).not.toContain(token);
    expect(JSON.stringify(await dbInternal.apiIdempotency.findMany({ where: { orgId } }))).not.toContain(token);
    expect(JSON.stringify(await listApiKeys(orgId, { limit: 100, offset: 0 }))).not.toMatch(/keyHash|"token"/);
  });

  it("auch das Anlegen ueber die API speichert das Token nicht fuer eine Wiederholung", async () => {
    const admin = await createApiKey(orgId, { name: "Chef 2", scopes: ["admin"] });
    const res = await keyPost(new Request("http://localhost/api/v1/ApiKey", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "idempotency-key": "neu-1" }, body: JSON.stringify({ name: "Kind", scopes: ["read"] }) }));
    const { token } = (await res.json()).data as { token: string };
    expect(JSON.stringify(await dbInternal.apiIdempotency.findMany({ where: { orgId } }))).not.toContain(token);
  });
});
