/** Plugins: Einstellungen, Anmeldung, Abruf und Job mit einer Attrappe des Anbieters. Nie ein echtes Netz. Testjahr 2248. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import type { PluginRequest, PluginTransport } from "@/lib/plugin/types";
import { disconnectPlugin, getPlugin, listPluginDocuments, savePluginSettings, setPluginEnabled } from "@/domain/plugin/settings";
import { finishPluginConnect, getPluginPublicKey, registerPlugin, startPluginConnect } from "@/domain/plugin/connect";
import { fetchPluginForOrg } from "@/domain/plugin/run";
import { isPluginDue, runPluginNow, runPluginsJob } from "@/domain/plugin/job";
import { fetchPluginNowCore, savePluginCore } from "@/components/plugins/plugin-actions-core";
import { GET as publicKeyRoute } from "@/app/.well-known/appspecific/com.tesla.3p.public-key.pem/route";

const ID = "tesla-supercharger";
const NOW = new Date("2248-03-10T10:00:00.000Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const SECRET = "Client-Geheimnis-2248";
const INPUT = { values: { clientId: "client-1", clientSecret: SECRET, region: "EU", vin: "" }, fetchSince: "2248-03-01" };
const enc = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

/** Attrappe: dreht das Erneuerungstoken wie der Anbieter weiter; ein altes Token wird abgelehnt. */
class FakeTesla {
  seen: PluginRequest[] = [];
  refreshToken = "r0";
  counter = 0;
  invoices: { id: string; pdf: string; status?: number }[] = [];
  listStatus = 200;
  expiresIn = 28_800;
  onList: (() => Promise<void>) | null = null;
  transport: PluginTransport = async (req) => {
    this.seen.push(req);
    const u = new URL(req.url);
    if (u.pathname.endsWith("/token")) {
      const f = new URLSearchParams(req.body);
      if (f.get("grant_type") === "client_credentials") return { status: 200, bytes: enc({ access_token: "partner" }) };
      if (f.get("grant_type") === "refresh_token" && f.get("refresh_token") !== this.refreshToken) return { status: 401, bytes: enc({ error: "login_required" }) };
      this.counter += 1;
      this.refreshToken = `r${this.counter}`;
      return { status: 200, bytes: enc({ access_token: `a${this.counter}`, refresh_token: this.refreshToken, expires_in: this.expiresIn }) };
    }
    if (u.pathname.endsWith("/partner_accounts")) return { status: 200, bytes: enc({}) };
    if (u.pathname.endsWith("/history")) {
      await this.onList?.();
      const page = Number(u.searchParams.get("pageNo"));
      const data = this.invoices.slice((page - 1) * 50, page * 50).map((i) => ({ siteLocationName: "Teststadt", chargeStartDateTime: "2248-03-05T08:00:00Z", invoices: [{ contentId: i.id, fileName: `${i.id}.pdf`, invoiceType: "IMMEDIATE" }] }));
      return { status: this.listStatus, bytes: enc({ data, totalResults: this.invoices.length }) };
    }
    const inv = this.invoices.find((i) => u.pathname.endsWith(`/invoice/${i.id}`));
    return inv ? { status: inv.status ?? 200, bytes: enc(inv.pdf) } : { status: 404, bytes: enc({}) };
  };
  count(part: string): number {
    return this.seen.filter((r) => new URL(r.url).pathname.includes(part)).length;
  }
}
const pdf = (n: string) => `%PDF-1.4\n% ${n}\n%%EOF\n`;

let tmp = "";
const prev: Record<string, string | undefined> = {};
const mkOrg = async (name: string) => (await dbInternal.organization.create({ data: { legalName: `Plugin ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
const conn = (orgId: string) => dbInternal.pluginConnection.findUniqueOrThrow({ where: { orgId_pluginId: { orgId, pluginId: ID } } });

async function connect(orgId: string, tesla: FakeTesla, at = NOW): Promise<void> {
  const { url } = await startPluginConnect(orgId, ID, at);
  const r = await finishPluginConnect(orgId, { state: new URL(url).searchParams.get("state"), code: "code-1" }, "tester", at, tesla.transport);
  expect(r).toEqual({ pluginId: ID, error: null });
}
async function ready(name: string): Promise<{ orgId: string; tesla: FakeTesla }> {
  const orgId = await mkOrg(name);
  const tesla = new FakeTesla();
  await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
  await connect(orgId, tesla);
  await setPluginEnabled(orgId, ID, true, "tester", NOW);
  return { orgId, tesla };
}

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "plugin-"));
  for (const k of ["ATTACHMENTS_DIR", "ARCHIVE_DIR", "AUTH_SECRET", "APP_BASE_URL"]) prev[k] = process.env[k];
  process.env.ATTACHMENTS_DIR = path.join(tmp, "att");
  process.env.ARCHIVE_DIR = path.join(tmp, "arch");
  process.env.AUTH_SECRET = "plugin-secret-0123456789abcdef0123";
  process.env.APP_BASE_URL = "https://rechnung.example.org";
});
afterAll(async () => {
  // Der Job laeuft ueber alle Firmen: eigene Quellen fuer spaetere Testdateien abschalten.
  await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
  for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  resetRateLimits();
  await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
});

describe("Einstellungen", () => {
  it("speichert Geheimnisse verschluesselt und gibt sie nie zurueck", async () => {
    const orgId = await mkOrg("Speichern");
    const r = await savePluginCore(orgId, "tester", ID, { ...INPUT, fetchSince: null });
    expect(r).toMatchObject({ ok: true, data: { configured: true, connected: false, enabled: false, storedSecrets: ["clientSecret"], values: { clientId: "client-1", region: "EU", vin: "" } } });
    expect(JSON.stringify([r, await getPlugin(orgId, ID), await conn(orgId), await dbInternal.activityLog.findMany({ where: { orgId } })])).not.toContain(SECRET);
  });

  it("leeres Geheimnis behaelt den Wert; geaenderte Zugangsdaten trennen die Anmeldung", async () => {
    const { orgId } = await ready("Aendern");
    const keep = { ...INPUT, values: { ...INPUT.values, clientSecret: "", vin: "5YJ3E1EA7KF000001" } };
    expect(await savePluginSettings(orgId, ID, keep, "tester", NOW)).toMatchObject({ connected: true, enabled: true, storedSecrets: ["clientSecret"] });
    expect(await savePluginSettings(orgId, ID, { ...keep, values: { ...keep.values, region: "NA" } }, "tester", NOW)).toMatchObject({ connected: false, enabled: false, registered: false });
  });

  it("prueft Pflichtfelder, Formate und Datum mit festen Texten", async () => {
    const orgId = await mkOrg("Pruefen");
    const save = (values: Record<string, string>, fetchSince: string | null = null) => savePluginCore(orgId, "tester", ID, { values: { ...INPUT.values, ...values }, fetchSince });
    expect(await save({ clientId: "" })).toEqual({ ok: false, error: "„Client-ID“ fehlt." });
    expect(await save({ region: "XX" })).toEqual({ ok: false, error: "„Region“ hat kein gültiges Format." });
    expect(await save({ vin: "zu kurz" })).toMatchObject({ ok: false });
    expect(await save({}, "2999-01-01")).toMatchObject({ ok: false, error: expect.stringContaining("Abrufbeginn") });
    expect(await savePluginCore(orgId, "tester", "gibt-es-nicht", INPUT)).toEqual({ ok: false, error: "Plugin nicht gefunden." });
    expect(await dbInternal.pluginConnection.count({ where: { orgId } })).toBe(0);
  });

  it("Einschalten verlangt eine Anmeldung und setzt den Abrufbeginn auf heute", async () => {
    const orgId = await mkOrg("Einschalten");
    await savePluginSettings(orgId, ID, { ...INPUT, fetchSince: null }, "tester", NOW);
    await expect(setPluginEnabled(orgId, ID, true, "tester", NOW)).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    await connect(orgId, new FakeTesla());
    expect(await setPluginEnabled(orgId, ID, true, "tester", NOW)).toMatchObject({ enabled: true, fetchSince: "2248-03-10" });
    expect(await disconnectPlugin(orgId, ID, "tester", NOW)).toMatchObject({ enabled: false, connected: false });
  });
});

describe("Anmeldung und Registrierung", () => {
  it("state ist einmalig, befristet und an die Firma gebunden", async () => {
    const orgId = await mkOrg("State");
    const other = await mkOrg("Fremd");
    const tesla = new FakeTesla();
    await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
    const state = async () => new URL((await startPluginConnect(orgId, ID, NOW)).url).searchParams.get("state");
    const finish = (s: string | null, org = orgId, at = NOW, code: string | null = "c") => finishPluginConnect(org, { state: s, code }, "tester", at, tesla.transport);
    const s1 = await state();
    expect((await conn(orgId)).oauthStateHash).not.toBe(s1);
    await expect(finish("falsch")).rejects.toMatchObject({ code: "STATE_INVALID" });
    await expect(finish(null)).rejects.toMatchObject({ code: "STATE_INVALID" });
    await expect(finish(s1, other)).rejects.toMatchObject({ code: "STATE_INVALID" });
    expect((await finish(s1, orgId, later(11))).error).toMatchObject({ code: "STATE_INVALID" });
    await expect(finish(s1)).rejects.toMatchObject({ code: "STATE_INVALID" });
    // Abbruch beim Anbieter: kein Code.
    expect((await finish(await state(), orgId, NOW, null)).error).toMatchObject({ code: "AUTH_REJECTED" });
    expect(tesla.seen).toHaveLength(0);
    const s2 = await state();
    expect((await finish(s2)).error).toBeNull();
    await expect(finish(s2)).rejects.toMatchObject({ code: "STATE_INVALID" });
    expect(JSON.stringify(await conn(orgId))).not.toMatch(/"r1"|"a1"/);
  });

  it("verlangt eine https-Adresse in APP_BASE_URL", async () => {
    const orgId = await mkOrg("Adresse");
    await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
    process.env.APP_BASE_URL = "http://localhost:3000";
    try {
      await expect(startPluginConnect(orgId, ID, NOW)).rejects.toMatchObject({ code: "BASE_URL_MISSING" });
    } finally {
      process.env.APP_BASE_URL = "https://rechnung.example.org";
    }
  });

  it("Registrierung meldet nur die Domain und speichert nur den oeffentlichen Schluessel", async () => {
    const orgId = await mkOrg("Registrierung");
    const tesla = new FakeTesla();
    await savePluginSettings(orgId, ID, INPUT, "tester", NOW);
    await registerPlugin(orgId, ID, "tester", NOW, tesla.transport);
    const key = await getPluginPublicKey(orgId, ID);
    expect(key).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(tesla.seen.at(-1)!.body).toBe('{"domain":"rechnung.example.org"}');
    expect(JSON.stringify(await conn(orgId))).not.toContain("PRIVATE KEY");
    await registerPlugin(orgId, ID, "tester", NOW, tesla.transport);
    expect(await getPluginPublicKey(orgId, ID)).toBe(key);
    expect(await getPlugin(orgId, ID)).toMatchObject({ registered: true });
  });

  it("die oeffentliche Adresse des Schluessels gibt nie einen privaten Schluessel aus", async () => {
    const res = await publicKeyRoute();
    expect([200, 404]).toContain(res.status);
    expect(await res.text()).not.toContain("PRIVATE");
  });
});

describe("Abruf", () => {
  it("uebernimmt neue Belege einmal, mit Kanal PLUGIN und ohne Buchung", async () => {
    const { orgId, tesla } = await ready("Abruf");
    tesla.invoices = [{ id: "b1", pdf: pdf("b1") }, { id: "b2", pdf: pdf("b2") }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, tesla.transport)).toEqual({ received: 2, duplicates: 0, failed: 0, more: false, error: null });
    const rows = await dbInternal.incomingInvoice.findMany({ where: { orgId } });
    expect(rows.map((r) => [r.channel, r.docType, r.status])).toEqual([["PLUGIN", "INVOICE", "NEW"], ["PLUGIN", "INVOICE", "NEW"]]);
    expect(await dbInternal.incomingAllocation.count({ where: { orgId } })).toBe(0);
    expect(await fetchPluginForOrg(orgId, ID, later(400), tesla.transport)).toMatchObject({ received: 0, error: null });
    expect(tesla.count("/invoice/")).toBe(2);
    expect((await listPluginDocuments(orgId, ID)).every((d) => d.status === "RECEIVED" && d.incomingInvoiceId !== null)).toBe(true);
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_NEW" } })).toBe(1);
  });

  it("schon vorhandene Datei: Dublette mit Verweis, kein zweiter Beleg", async () => {
    const { orgId, tesla } = await ready("Dublette");
    tesla.invoices = [{ id: "d1", pdf: pdf("gleich") }, { id: "d2", pdf: pdf("gleich") }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, tesla.transport)).toMatchObject({ received: 1, duplicates: 1 });
    const docs = await listPluginDocuments(orgId, ID);
    expect(new Set(docs.map((d) => d.incomingInvoiceId)).size).toBe(1);
  });

  it("grosser Rueckstand wird auf mehrere Laeufe verteilt, nichts fehlt", async () => {
    const { orgId, tesla } = await ready("Rueckstand");
    tesla.invoices = Array.from({ length: 53 }, (_, i) => ({ id: `r${i}`, pdf: pdf(`r${i}`) }));
    let total = 0;
    for (let i = 0; i < 3; i += 1) {
      resetRateLimits();
      const r = await fetchPluginForOrg(orgId, ID, later(i * 5), tesla.transport);
      total += r.received;
      expect(r.more).toBe(i < 2);
      expect((await conn(orgId)).syncedUntil === null).toBe(i < 2);
    }
    expect(total).toBe(53);
    expect(await dbInternal.incomingInvoice.count({ where: { orgId } })).toBe(53);
  });

  it("ein fehlerhafter Beleg haelt die anderen nicht auf und wird hoechstens fuenfmal versucht", async () => {
    const { orgId, tesla } = await ready("Fehler");
    tesla.invoices = [{ id: "f1", pdf: "<html>" }, { id: "f2", pdf: pdf("f2") }];
    expect(await fetchPluginForOrg(orgId, ID, NOW, tesla.transport)).toMatchObject({ received: 1, failed: 1, error: null });
    for (let i = 1; i <= 6; i += 1) await fetchPluginForOrg(orgId, ID, later(i), tesla.transport);
    expect(tesla.count("/invoice/f1")).toBe(5);
    // Von Hand geht es weiter.
    tesla.invoices[0]!.pdf = pdf("f1");
    expect(await runPluginNow(orgId, ID, later(10), { transport: tesla.transport })).toMatchObject({ locked: false, result: { received: 1, failed: 0 } });
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_ERROR" } })).toBe(1);
  });

  it("erneuert ein ablaufendes Token genau einmal und speichert das neue Paar", async () => {
    const { orgId, tesla } = await ready("Token");
    await fetchPluginForOrg(orgId, ID, later(1), tesla.transport);
    expect(tesla.count("/token")).toBe(1);
    await fetchPluginForOrg(orgId, ID, later(8 * 60), tesla.transport);
    await fetchPluginForOrg(orgId, ID, later(8 * 60 + 1), tesla.transport);
    expect(tesla.count("/token")).toBe(2);
    expect(await fetchPluginForOrg(orgId, ID, later(17 * 60), tesla.transport)).toMatchObject({ error: null });
  });

  it("abgelehnte Erneuerung: fester Fehler und Meldung, der Zugang bleibt bis zum neuen Verbinden gestoert", async () => {
    const { orgId, tesla } = await ready("Abgelaufen");
    tesla.refreshToken = "woanders-benutzt";
    expect(await fetchPluginForOrg(orgId, ID, later(9 * 60), tesla.transport)).toMatchObject({ error: "AUTH_EXPIRED" });
    expect(await getPlugin(orgId, ID)).toMatchObject({ lastRunOk: false, lastRunError: "AUTH_EXPIRED" });
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_ERROR" } })).toBe(1);
    tesla.refreshToken = "x";
    await connect(orgId, tesla, later(9 * 60 + 1));
    expect(await fetchPluginForOrg(orgId, ID, later(9 * 60 + 2), tesla.transport)).toMatchObject({ error: null });
  });

  it("Einstellungen, die waehrend des Laufs geaendert werden, gelten beim naechsten Lauf voll", async () => {
    const { orgId, tesla } = await ready("Gleichzeitig");
    tesla.onList = async () => {
      tesla.onList = null;
      await savePluginSettings(orgId, ID, { ...INPUT, fetchSince: "2248-01-01" }, "tester", NOW);
    };
    await fetchPluginForOrg(orgId, ID, NOW, tesla.transport);
    expect((await conn(orgId)).syncedUntil).toBeNull();
    await fetchPluginForOrg(orgId, ID, later(1), tesla.transport);
    expect(new URL(tesla.seen.at(-1)!.url).searchParams.get("startTime")).toBe("2248-01-01T00:00:00.000Z");
  });

  it("ausgeschaltet: keine Anfrage; Fehler des Anbieters erscheint als fester Text", async () => {
    const { orgId, tesla } = await ready("Aus");
    tesla.listStatus = 429;
    expect(await fetchPluginNowCore(orgId, ID, { transport: tesla.transport })).toMatchObject({ ok: false, error: expect.stringContaining("keine weiteren Anfragen") });
    await setPluginEnabled(orgId, ID, false, "tester", NOW);
    const before = tesla.seen.length;
    expect(await fetchPluginForOrg(orgId, ID, NOW, tesla.transport)).toMatchObject({ error: "DISABLED" });
    expect(tesla.seen).toHaveLength(before);
  });
});

describe("Job", () => {
  it("Faelligkeit: Takt, Rueckstand und Fehler", () => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000);
    expect(isPluginDue({ lastRunAt: null, lastRunOk: null, syncedUntil: null }, 6, NOW)).toBe(true);
    expect(isPluginDue({ lastRunAt: at(10), lastRunOk: true, syncedUntil: at(10) }, 6, NOW)).toBe(false);
    expect(isPluginDue({ lastRunAt: at(361), lastRunOk: true, syncedUntil: at(361) }, 6, NOW)).toBe(true);
    expect(isPluginDue({ lastRunAt: at(10), lastRunOk: true, syncedUntil: at(400) }, 6, NOW)).toBe(true);
    expect(isPluginDue({ lastRunAt: at(10), lastRunOk: false, syncedUntil: null }, 6, NOW)).toBe(false);
    expect(isPluginDue({ lastRunAt: at(61), lastRunOk: false, syncedUntil: null }, 6, NOW)).toBe(true);
  });

  it("laeuft nur bei Faelligkeit; „Jetzt abrufen“ nutzt dieselbe Sperre", async () => {
    const { orgId, tesla } = await ready("Job");
    tesla.invoices = [{ id: "j1", pdf: pdf("j1") }];
    expect(await runPluginsJob(NOW, { transport: tesla.transport })).toEqual({ plugins: 1, received: 1, forwarded: 0, failed: 0, errors: 0 });
    expect(await runPluginsJob(later(30), { transport: tesla.transport })).toMatchObject({ plugins: 0 });
    await dbInternal.schedulerLock.create({ data: { job: "plugins", runId: "fremd-lauf", lockedAt: new Date() } });
    try {
      expect(await runPluginNow(orgId, ID, new Date(), { transport: tesla.transport })).toEqual({ locked: true });
    } finally {
      await dbInternal.schedulerLock.deleteMany({ where: { job: "plugins" } });
    }
    expect(await runPluginNow(orgId, ID, later(31), { transport: tesla.transport })).toMatchObject({ locked: false, result: { received: 0, error: null } });
  });
});
