/** Plugin „DATEV Upload Mail“: Auswahl, genau ein Versand je Beleg, Formate, unklarer Ausgang. Nie ein echter Versand. Testjahr 2249. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { createMemoryProvider } from "@/lib/mail/memory";
import { datevMailPlugin } from "@/lib/plugin/datev-mail";
import { saveMailSettings } from "@/domain/email/settings";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { incomingHistory } from "@/domain/incoming/history";
import { getPlugin, listPluginDocuments, savePluginSettings, setPluginEnabled } from "@/domain/plugin/settings";
import { forwardForOrg } from "@/domain/plugin/forward";
import { runPluginsJob } from "@/domain/plugin/job";
import { fetchPluginNowCore, savePluginCore } from "@/components/plugins/plugin-actions-core";
import { craftJpeg } from "../helpers/jpeg-craft";

const ID = datevMailPlugin.id;
const NOW = new Date("2249-05-10T10:00:00.000Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const ADDRESS = "geheim-4711@upload.datev.de";
const input = (over: Record<string, string> = {}, fetchSince: string | null = "2249-05-10") => ({ values: { address: ADDRESS, trigger: "ANY", channel: "ALL", ...over }, fetchSince });

let tmp = "";
const prev: Record<string, string | undefined> = {};
let n = 0;

async function mkOrg(name: string, over: Record<string, string> = {}): Promise<string> {
  const { id } = await dbInternal.organization.create({ data: { legalName: `Weitergabe ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
  await saveMailSettings(id, { host: "smtp.example.org", port: 587, security: "STARTTLS", username: "u", password: "p", fromName: "Test", fromEmail: "rechnung@example.org", replyTo: "", defaultCc: "cc@example.org", defaultBcc: "bcc@example.org", copyToSelf: true });
  await savePluginSettings(id, ID, input(over), "tester", NOW);
  await setPluginEnabled(id, ID, true, "tester", NOW);
  return id;
}
async function receipt(orgId: string, opts: { at?: Date; bytes?: Uint8Array; name?: string; channel?: "UPLOAD" | "PLUGIN"; status?: string } = {}): Promise<string> {
  n += 1;
  const r = await receiveIncomingInvoice(orgId, opts.bytes ?? new TextEncoder().encode(`%PDF-1.4\n% ${n}\n%%EOF\n`), { channel: opts.channel ?? "UPLOAD", fileName: opts.name ?? `beleg-${n}.pdf`, actor: "tester", now: opts.at ?? NOW });
  if (opts.status) await dbInternal.incomingInvoice.update({ where: { id: r.id }, data: { status: opts.status }, select: { id: true } });
  return r.id;
}
const status = async (orgId: string) => (await listPluginDocuments(orgId, ID)).map((d) => d.status).sort();

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "plugin-forward-"));
  for (const k of ["ATTACHMENTS_DIR", "ARCHIVE_DIR", "AUTH_SECRET"]) prev[k] = process.env[k];
  process.env.ATTACHMENTS_DIR = path.join(tmp, "att");
  process.env.ARCHIVE_DIR = path.join(tmp, "arch");
  process.env.AUTH_SECRET = "plugin-forward-0123456789abcdef0123";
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

describe("Einstellungen", () => {
  it("nur Adressen bei DATEV; die Adresse erscheint nirgends; Aendern schaltet aus", async () => {
    const orgId = await mkOrg("Adresse");
    for (const address of ["a@example.org", "a@datev.de.example.org", "a@xdatev.de", "a@upload.datev.de,b@example.org", "a b@upload.datev.de"]) {
      expect(await savePluginCore(orgId, "tester", ID, input({ address }, null)), address).toMatchObject({ ok: false });
    }
    const view = await getPlugin(orgId, ID);
    expect(view).toMatchObject({ kind: "TARGET", enabled: true, connected: true, registered: true, storedSecrets: ["address"] });
    const dump = JSON.stringify([view, await dbInternal.pluginConnection.findMany({ where: { orgId } }), await dbInternal.activityLog.findMany({ where: { orgId } })]);
    expect(dump).not.toContain("geheim-4711");
    expect(await savePluginSettings(orgId, ID, input({ address: "neu@upload.datev.de" }), "tester", NOW)).toMatchObject({ enabled: false });
  });

  it("Einschalten verlangt eingerichteten Mailversand", async () => {
    const { id } = await dbInternal.organization.create({ data: { legalName: "Ohne Mail GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    await savePluginSettings(id, ID, input(), "tester", NOW);
    await expect(setPluginEnabled(id, ID, true, "tester", NOW)).rejects.toMatchObject({ code: "MAIL_NOT_CONFIGURED" });
  });
});

describe("Weiterleitung", () => {
  it("sendet jeden Beleg genau einmal, nur an DATEV, unveraendert, mit Eintrag im Verlauf", async () => {
    const orgId = await mkOrg("Einmal");
    const mail = createMemoryProvider();
    const id = await receipt(orgId, { name: "Rechnung 1/ä\u0007.pdf" });
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, mail)).toMatchObject({ received: 1, failed: 0, error: null });
    expect(await forwardForOrg(orgId, datevMailPlugin, later(15), mail, true)).toMatchObject({ received: 0, error: null });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: [ADDRESS], cc: [], bcc: [], from: { address: "rechnung@example.org" } });
    expect(mail.sent[0]!.attachments).toHaveLength(1);
    expect(mail.sent[0]!.attachments[0]!.content.toString()).toMatch(/^%PDF-1\.4\n% \d+\n%%EOF\n$/);
    expect((await incomingHistory(orgId, id)).map((h) => h.action)).toContain("FORWARD");
    expect(await dbInternal.emailLog.count({ where: { orgId } })).toBe(0);
    expect(JSON.stringify(await dbInternal.changeLog.findMany({ where: { orgId } }).then((r) => r.map((c) => c.diffJson)))).not.toContain("geheim-4711");
  });

  it.each([
    ["APPROVED", ["APPROVED", "PAID"]],
    ["CHECKED", ["CHECKED", "APPROVED", "PAID"]],
    ["ANY", ["NEW", "CHECKED", "APPROVED", "PAID"]],
  ])("Ausloeser %s", async (trigger, sent) => {
    const orgId = await mkOrg(`Ausloeser ${trigger}`, { trigger });
    for (const s of ["NEW", "CHECKED", "APPROVED", "PAID", "REJECTED"]) await receipt(orgId, { status: s });
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, createMemoryProvider())).toMatchObject({ received: sent.length });
    const docs = await dbInternal.pluginDocument.findMany({ where: { orgId }, select: { incomingInvoice: { select: { status: true } } } });
    expect(docs.map((d) => d.incomingInvoice?.status).sort()).toEqual([...sent].sort());
  });

  it("beachtet Eingangsdatum (Berliner Tag) und Kanal", async () => {
    const orgId = await mkOrg("Auswahl", { channel: "PLUGIN" });
    await receipt(orgId, { channel: "UPLOAD" });
    await receipt(orgId, { channel: "PLUGIN", at: new Date("2249-05-09T21:59:59.000Z") });
    const first = await receipt(orgId, { channel: "PLUGIN", at: new Date("2249-05-09T22:00:00.000Z") });
    await forwardForOrg(orgId, datevMailPlugin, NOW, createMemoryProvider());
    expect((await listPluginDocuments(orgId, ID)).map((d) => d.incomingInvoiceId)).toEqual([first]);
  });

  it("Foto wird als PDF gesendet; XML und PNG werden ausgewiesen statt still ausgelassen", async () => {
    const orgId = await mkOrg("Formate");
    const mail = createMemoryProvider();
    await receipt(orgId, { bytes: craftJpeg(), name: "foto.jpg" });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    await receipt(orgId, { bytes: png, name: "foto.png" });
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, mail)).toMatchObject({ received: 1, failed: 1 });
    expect(mail.sent[0]!.attachments[0]).toMatchObject({ filename: "foto.pdf", contentType: "application/pdf" });
    expect(mail.sent[0]!.attachments[0]!.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await status(orgId)).toEqual(["SENT", "SKIPPED"]);
    expect(datevMailPlugin.convert({ bytes: new Uint8Array([60]), mime: "application/xml" })).toBeNull();
    expect(await dbInternal.notification.count({ where: { orgId, type: "PLUGIN_ERROR" } })).toBe(1);
  });

  it("abgelehnte Mail wird wiederholt, unklarer Ausgang nie", async () => {
    const orgId = await mkOrg("Ausgang");
    const mail = createMemoryProvider();
    await receipt(orgId);
    mail.failNext("550", "NOT_SENT");
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, mail)).toMatchObject({ received: 0, failed: 1, error: null });
    mail.failNext("Verbindung abgebrochen", "UNKNOWN");
    expect(await forwardForOrg(orgId, datevMailPlugin, later(15), mail)).toMatchObject({ received: 0, failed: 1 });
    expect(await status(orgId)).toEqual(["UNCLEAR"]);
    expect(await forwardForOrg(orgId, datevMailPlugin, later(30), mail, true)).toMatchObject({ received: 0, failed: 0 });
    expect(mail.sent).toHaveLength(0);
  });

  it("abgebrochener Lauf: Beleg im Versand wird unklar und nicht erneut gesendet", async () => {
    const orgId = await mkOrg("Abbruch");
    const mail = createMemoryProvider();
    const id = await receipt(orgId);
    await dbInternal.pluginDocument.create({ data: { orgId, pluginId: ID, externalId: id, incomingInvoiceId: id, status: "SENDING" } });
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, mail)).toMatchObject({ received: 0, failed: 1, error: null });
    expect(mail.sent).toHaveLength(0);
    expect(await status(orgId)).toEqual(["UNCLEAR"]);
  });

  it("gestoerter Mailserver beendet den Lauf nach zwei Belegen", async () => {
    const orgId = await mkOrg("Stoerung");
    for (let i = 0; i < 4; i += 1) await receipt(orgId);
    const mail = createMemoryProvider();
    const send = mail.send.bind(mail);
    mail.send = async (m) => {
      mail.failNext("421", "NOT_SENT");
      return send(m);
    };
    expect(await forwardForOrg(orgId, datevMailPlugin, NOW, mail)).toMatchObject({ received: 0, error: "MAIL_NOT_SENT" });
    expect(await status(orgId)).toEqual(["FAILED", "FAILED"]);
  });

  it("Job nimmt mehr als zwanzig Belege in mehreren Laeufen; ohne Attrappe bleibt das Netz gesperrt", async () => {
    const orgId = await mkOrg("Job");
    for (let i = 0; i < 23; i += 1) {
      resetRateLimits();
      await receipt(orgId);
    }
    const mail = createMemoryProvider();
    expect(await runPluginsJob(NOW, { mail })).toEqual({ plugins: 1, received: 0, forwarded: 20, failed: 0, errors: 0 });
    expect(await runPluginsJob(later(1), { mail })).toMatchObject({ forwarded: 3 });
    expect(await runPluginsJob(later(2), { mail })).toMatchObject({ plugins: 1, forwarded: 0 });
    expect(new Set(mail.sent.map((m) => m.attachments[0]!.content.toString())).size).toBe(23);
    expect(await fetchPluginNowCore(orgId, ID)).toMatchObject({ ok: false, error: expect.stringContaining("gesperrt") });
  });
});
