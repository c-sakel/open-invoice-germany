/** Belegquelle Cloudflare: Token testen, Abruf, Doppelabruf, fehlende PDF und Kontierungsvorschlag. Attrappe, nie Netz. Testjahr 2267. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import type { PluginRequest, PluginTransport } from "@/lib/plugin/types";
import { disconnectPlugin, getPlugin, listPluginDocuments, savePluginSettings, setPluginEnabled } from "@/domain/plugin/settings";
import { startPluginConnect, testPluginConnection } from "@/domain/plugin/connect";
import { fetchPluginForOrg } from "@/domain/plugin/run";
import { runPluginNow, runPluginsJob } from "@/domain/plugin/job";
import { savePluginCore, testPluginCore } from "@/components/plugins/plugin-actions-core";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { setupAccountingOrg } from "../helpers/accounting";
import { mkIncoming } from "../helpers/accounting-incoming";

const ID = "cloudflare";
const NOW = new Date("2267-03-10T10:00:00.000Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "test-token-2267-0123456789";
const INPUT = { values: { apiToken: TOKEN, accountId: "" }, fetchSince: "2267-03-01" };
const enc = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
const pdf = (n: string) => `%PDF-1.4\n% ${n}\n%%EOF\n`;

interface Entry { id: string; receipt?: string | null; at?: string; pdf?: string; status?: number }

class FakeCloudflare {
  seen: PluginRequest[] = [];
  entries: Entry[] = [];
  accounts = [{ id: ACCOUNT }];
  listStatus = 200;
  onList: (() => Promise<void>) | null = null;
  transport: PluginTransport = async (req) => {
    this.seen.push(req);
    const u = new URL(req.url);
    const ok = (result: unknown[], extra = {}) => ({ status: 200, bytes: enc({ success: true, errors: [], messages: [], result, ...extra }) });
    if (u.pathname === "/client/v4/accounts") return ok(this.accounts);
    if (u.pathname === `/client/v4/accounts/${ACCOUNT}/billing/history`) {
      await this.onList?.();
      if (this.listStatus !== 200) return { status: this.listStatus, bytes: enc({ success: false, errors: [{ code: 10000, message: "Text des Anbieters" }], result: null }) };
      const page = Number(u.searchParams.get("page"));
      const rows = this.entries.map((e) => ({ id: e.id, receipt_id: e.receipt === undefined ? `b-${e.id}` : e.receipt, type: "charge", description: "Beispieltarif", occurred_at: e.at ?? "2267-03-05T08:00:00Z", amount: 25, currency: "USD", hosted_invoice_url: "https://rechnung.example.org/x" }));
      return ok(rows.slice((page - 1) * 50, page * 50), { result_info: { page, per_page: 50, total_count: rows.length } });
    }
    const e = this.entries.find((x) => u.pathname === `/client/v4/accounts/${ACCOUNT}/receipts/${x.receipt ?? `b-${x.id}`}/pdf`);
    return e ? { status: e.status ?? 200, bytes: enc(e.pdf ?? pdf(e.id)) } : { status: 404, bytes: enc({ success: false }) };
  };
  count(part: string): number {
    return this.seen.filter((r) => new URL(r.url).pathname.includes(part)).length;
  }
}

let tmp = "";
const prev: Record<string, string | undefined> = {};
const mkOrg = async (name: string) => (await dbInternal.organization.create({ data: { legalName: `Cloud ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
const conn = (orgId: string) => dbInternal.pluginConnection.findUniqueOrThrow({ where: { orgId_pluginId: { orgId, pluginId: ID } } });

async function ready(name: string): Promise<{ orgId: string; cf: FakeCloudflare }> {
  const orgId = await mkOrg(name);
  const cf = new FakeCloudflare();
  await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
  await testPluginConnection(orgId, ID, "tester", NOW, cf.transport);
  await setPluginEnabled(orgId, ID, true, "tester", NOW);
  cf.seen = [];
  return { orgId, cf };
}

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "plugin-cf-"));
  for (const k of ["ATTACHMENTS_DIR", "ARCHIVE_DIR", "AUTH_SECRET", "APP_BASE_URL"]) prev[k] = process.env[k];
  process.env.ATTACHMENTS_DIR = path.join(tmp, "att");
  process.env.ARCHIVE_DIR = path.join(tmp, "arch");
  process.env.AUTH_SECRET = "plugin-secret-0123456789abcdef0123";
  // Ohne oeffentliche Adresse: das API-Token braucht keine Rueckkehr-Adresse.
  delete process.env.APP_BASE_URL;
});
afterAll(async () => {
  await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
  for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  resetRateLimits();
  await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
});

describe("Zugang", () => {
  it("speichert das Token verschluesselt und gibt es nie zurueck", async () => {
    const orgId = await mkOrg("Speichern");
    const r = await savePluginCore(orgId, "tester", ID, { ...INPUT, fetchSince: null });
    expect(r).toMatchObject({ ok: true, data: { configured: true, connected: false, usesApiToken: true, storedSecrets: ["apiToken"], values: { accountId: "" } } });
    const t = await testPluginCore(orgId, "tester", ID, new FakeCloudflare().transport);
    expect(t).toEqual({ ok: true, data: null });
    expect(await getPlugin(orgId, ID)).toMatchObject({ connected: true });
    expect(JSON.stringify([r, t, await getPlugin(orgId, ID), await conn(orgId), await dbInternal.activityLog.findMany({ where: { orgId } })])).not.toContain(TOKEN);
  });

  it("Einschalten erst nach erfolgreichem Test; eine Anmeldung mit Rueckkehr gibt es nicht", async () => {
    const orgId = await mkOrg("Test");
    const cf = new FakeCloudflare();
    await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
    await expect(startPluginConnect(orgId, ID, NOW)).rejects.toThrow("Plugin nicht gefunden.");
    await expect(setPluginEnabled(orgId, ID, true, "tester", NOW)).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    for (const status of [401, 403]) {
      cf.listStatus = status;
      const r = await testPluginCore(orgId, "tester", ID, cf.transport);
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining("API-Token abgelehnt") });
      expect(JSON.stringify(r)).not.toContain("Text des Anbieters");
    }
    cf.listStatus = 200;
    cf.accounts = [{ id: ACCOUNT }, { id: "f".repeat(32) }];
    await expect(testPluginConnection(orgId, ID, "tester", NOW, cf.transport)).rejects.toMatchObject({ code: "ACCOUNT_UNCLEAR" });
    expect((await conn(orgId)).connectedAt).toBeNull();
    await savePluginSettings(orgId, ID, { ...INPUT, values: { apiToken: "", accountId: ACCOUNT } }, "tester", NOW);
    await testPluginConnection(orgId, ID, "tester", NOW, cf.transport);
    expect(await setPluginEnabled(orgId, ID, true, "tester", NOW)).toMatchObject({ enabled: true, connected: true });
    // Der Test nimmt keinen Beleg an.
    expect(await dbInternal.pluginDocument.count({ where: { orgId } })).toBe(0);
  });

  it("neues Token verlangt einen neuen Test; waehrend des Tests geaendert gilt er nicht; Trennen loescht das Token", async () => {
    const { orgId, cf } = await ready("Wechsel");
    const next = { ...INPUT, values: { ...INPUT.values, apiToken: `${TOKEN}-neu` } };
    expect(await savePluginSettings(orgId, ID, next, "tester", NOW)).toMatchObject({ connected: false, enabled: false });
    cf.onList = async () => {
      cf.onList = null;
      await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
    };
    await expect(testPluginConnection(orgId, ID, "tester", NOW, cf.transport)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await getPlugin(orgId, ID)).toMatchObject({ connected: false });
    await testPluginConnection(orgId, ID, "tester", NOW, cf.transport);
    expect(await disconnectPlugin(orgId, ID, "tester", NOW)).toMatchObject({ enabled: false, connected: false, configured: false, storedSecrets: [] });
    expect((await conn(orgId)).secretsEnc).toBeNull();
  });
});

describe("Abruf", () => {
  it("uebernimmt jeden Beleg einmal ab dem Startdatum, ueber alle Seiten und ohne Kopfdaten zu setzen", async () => {
    const { orgId, cf } = await ready("Abruf");
    // Reihenfolge nicht zugesichert: der neue Eintrag steht hinter einer vollen Seite alter.
    cf.entries = [...Array.from({ length: 50 }, (_, i) => ({ id: `alt${i}`, at: "2267-02-01T00:00:00Z" })), { id: "n1" }, { id: "n2", receipt: "b-n1" }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toEqual({ received: 1, duplicates: 0, failed: 0, more: false, error: null });
    expect(cf.count("/billing/history")).toBe(2);
    const rows = await dbInternal.incomingInvoice.findMany({ where: { orgId } });
    expect(rows).toMatchObject([{ channel: "PLUGIN", docType: "INVOICE", status: "NEW", supplierName: null, number: null, currency: null, grossCents: null, taxCents: null }]);
    expect(await listPluginDocuments(orgId, ID)).toMatchObject([{ status: "RECEIVED", label: "Beispieltarif · 25,00 USD", documentDate: new Date("2267-03-05T08:00:00.000Z") }]);
    // Zweiter Abruf, auch von Hand: nichts wird neu geladen, selbst wenn die PDF neu erzeugt wuerde.
    cf.entries[50]!.pdf = pdf("neu erzeugt");
    expect(await fetchPluginForOrg(orgId, ID, later(60), cf.transport)).toMatchObject({ received: 0, error: null });
    expect(await runPluginNow(orgId, ID, later(61), { transport: cf.transport })).toMatchObject({ result: { received: 0, failed: 0 } });
    expect(cf.count("/receipts/")).toBe(1);
    // Nur die eigene API, nie die mitgelieferte Rechnungsadresse.
    expect(new Set(cf.seen.map((r) => new URL(r.url).hostname))).toEqual(new Set(["api.cloudflare.com"]));
  });

  it("leere Liste und schon hochgeladene Datei", async () => {
    const { orgId, cf } = await ready("Leer");
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toEqual({ received: 0, duplicates: 0, failed: 0, more: false, error: null });
    cf.entries = [{ id: "d1", pdf: pdf("gleich") }, { id: "d2", pdf: pdf("gleich") }];
    expect(await fetchPluginForOrg(orgId, ID, later(1), cf.transport)).toMatchObject({ received: 1, duplicates: 1 });
  });

  it("kaputte oder verweigerte PDF haelt andere nicht auf und bleibt mit Grund sichtbar", async () => {
    const { orgId, cf } = await ready("Kaputt");
    cf.entries = [{ id: "k1", pdf: "<html>" }, { id: "k2", status: 404 }, { id: "k3" }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toMatchObject({ received: 1, failed: 2, error: null });
    const reasons = Object.fromEntries((await dbInternal.pluginDocument.findMany({ where: { orgId } })).map((d) => [d.externalId, d.reason]));
    expect(reasons).toEqual({ "b-k1": "NOT_A_PDF", "b-k2": "DOCUMENT_UNAVAILABLE", "b-k3": null });
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_ERROR" } })).toBe(1);
    cf.entries[1]!.status = 200;
    expect(await fetchPluginForOrg(orgId, ID, later(1), cf.transport)).toMatchObject({ received: 1, failed: 1 });
  });

  it("Eintrag ohne Beleg wird einmal gemeldet; folgt der Beleg, kommt er als eigener Eintrag", async () => {
    const { orgId, cf } = await ready("Ohne");
    cf.entries = [{ id: "o1", receipt: null }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toMatchObject({ failed: 1 });
    expect(await runPluginNow(orgId, ID, later(1), { transport: cf.transport })).toMatchObject({ result: { received: 0, failed: 0 } });
    expect(await listPluginDocuments(orgId, ID)).toMatchObject([{ status: "FAILED", reason: "NO_DOCUMENT" }]);
    cf.entries[0]!.receipt = "b-o1";
    expect(await fetchPluginForOrg(orgId, ID, later(2), cf.transport)).toMatchObject({ received: 1, failed: 0 });
  });

  it.each([[401, "TOKEN_REJECTED"], [403, "TOKEN_REJECTED"], [429, "RATE_LIMITED"]])("Status %i beendet den Lauf sichtbar mit %s", async (status, expected) => {
    const { orgId, cf } = await ready(`Status ${status}`);
    cf.listStatus = status;
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toMatchObject({ error: expected });
    expect(await getPlugin(orgId, ID)).toMatchObject({ lastRunOk: false, lastRunError: expected });
    expect((await conn(orgId)).syncedUntil).toBeNull();
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_ERROR" } })).toBe(1);
  });

  it("Limit beim Laden der PDF: kein Fehlversuch des Belegs, der naechste Lauf macht weiter", async () => {
    const { orgId, cf } = await ready("Limit");
    cf.entries = [{ id: "l1", status: 429 }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, cf.transport)).toMatchObject({ error: "RATE_LIMITED", failed: 0 });
    expect(await dbInternal.pluginDocument.count({ where: { orgId } })).toBe(0);
    cf.entries[0]!.status = 200;
    expect(await fetchPluginForOrg(orgId, ID, later(60), cf.transport)).toMatchObject({ received: 1, error: null });
  });

  it("der Job ruft getestete Zugaenge taeglich ab", async () => {
    const { orgId, cf } = await ready("Job");
    cf.entries = [{ id: "j1" }];
    expect(await runPluginsJob(NOW, { transport: cf.transport })).toEqual({ plugins: 1, received: 1, forwarded: 0, failed: 0, errors: 0 });
    expect(await runPluginsJob(later(23 * 60), { transport: cf.transport })).toMatchObject({ plugins: 0 });
    expect(await runPluginsJob(later(24 * 60), { transport: cf.transport })).toMatchObject({ plugins: 1, received: 0 });
    await dbInternal.pluginConnection.update({ where: { orgId_pluginId: { orgId, pluginId: ID } }, data: { connectedAt: null } });
    expect(await runPluginsJob(later(72 * 60), { transport: cf.transport })).toMatchObject({ plugins: 0 });
  });
});

describe("Kontierungsvorschlag", () => {
  it("raet bei einem Beleg von Cloudflare keine Vorsteuer, bei anderen Belegen wie bisher", async () => {
    const { orgId } = await setupAccountingOrg({ year: 2267, enabled: true, name: "Cloud Vorschlag" });
    const opts = { issueDate: new Date("2267-03-05T10:00:00.000Z"), grossCents: 2500 };
    const [own, other] = [await mkIncoming(orgId, opts), await mkIncoming(orgId, opts)];
    await dbInternal.pluginDocument.create({ data: { orgId, pluginId: ID, externalId: "b-1", status: "RECEIVED", incomingInvoiceId: own } });
    expect((await getIncomingAccounting(orgId, own)).suggestion).toEqual([]);
    expect((await getIncomingAccounting(orgId, other)).suggestion).toMatchObject([{ taxCode: "VST19" }]);
  });
});
