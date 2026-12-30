/** Annahme aus der Browser-Erweiterung: Schlüssel, Kennung, PDF-Prüfung, Dubletten, Route, Download. Testjahr 2251. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { amazonBrowserPlugin } from "@/lib/plugin/amazon-browser";
import { createPushKey } from "@/domain/plugin/push";
import { disconnectPlugin, getPlugin, listPluginDocuments, setPluginEnabled } from "@/domain/plugin/settings";
import { runPluginNow, runPluginsJob } from "@/domain/plugin/job";
import { buildExtensionZip } from "@/domain/plugin/extension-zip";
import { GET, POST } from "@/app/api/public/plugin/[id]/beleg/route";

const ID = amazonBrowserPlugin.id;
const NOW = new Date("2251-04-02T10:00:00.000Z");
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const pdf = (n: string) => Buffer.from(`%PDF-1.4\n% ${n}\n%%EOF\n`).toString("base64");
const doc = (over: Record<string, unknown> = {}) => ({ externalId: "302-1234567-1234567:rechnung", label: "Kabel, Rechnung", documentDate: "2251-03-30", kind: "INVOICE", contentBase64: pdf("a"), ...over });
const post = async (key: string | null, body: unknown, id = ID) => {
  const r = await POST(new Request("https://tool.example/api/public/plugin/x/beleg", { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: typeof body === "string" ? body : JSON.stringify(body) }), ctx(id));
  return { status: r.status, body: (await r.json()) as Record<string, string>, headers: r.headers };
};

let tmp = "";
const prev: Record<string, string | undefined> = {};
async function mkOrg(name: string): Promise<string> {
  return (await dbInternal.organization.create({ data: { legalName: `Erweiterung ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
}

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "plugin-push-"));
  for (const k of ["ATTACHMENTS_DIR", "ARCHIVE_DIR"]) prev[k] = process.env[k];
  process.env.ATTACHMENTS_DIR = path.join(tmp, "att");
  process.env.ARCHIVE_DIR = path.join(tmp, "arch");
});
afterAll(async () => {
  await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
  for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(() => resetRateLimits());

describe("Annahme aus der Browser-Erweiterung", () => {
  it("nimmt einen Beleg genau einmal an und legt ihn als Plugin-Beleg ab", async () => {
    const org = await mkOrg("Einmal");
    const key = await createPushKey(org, ID, "tester", NOW);
    expect((await GET(new Request("https://tool.example/x", { headers: { authorization: `Bearer ${key}` } }), ctx())).status).toBe(200);
    const first = await post(key, doc());
    expect(first).toMatchObject({ status: 200, body: { status: "RECEIVED" } });
    expect(first.headers.get("access-control-allow-origin")).toBeNull();
    expect((await post(key, doc({ contentBase64: pdf("andere Bytes") }))).body).toEqual({ status: "DUPLICATE" });
    expect((await post(key, doc({ externalId: "302-1234567-1234567:rechnung-2" }))).body).toEqual({ status: "DUPLICATE" });
    expect((await post(key, doc({ externalId: "302-1234567-1234567:gutschrift", kind: "CREDIT_NOTE", contentBase64: pdf("g") }))).body).toEqual({ status: "RECEIVED" });
    const invoices = await dbInternal.incomingInvoice.findMany({ where: { orgId: org }, select: { channel: true, docType: true, status: true, originalFileName: true }, orderBy: { docType: "asc" } });
    expect(invoices).toEqual([
      { channel: "PLUGIN", docType: "CREDIT_NOTE", status: "NEW", originalFileName: "302-1234567-1234567_gutschrift.pdf" },
      { channel: "PLUGIN", docType: "INVOICE", status: "NEW", originalFileName: "302-1234567-1234567_rechnung.pdf" },
    ]);
    expect((await listPluginDocuments(org, ID)).map((d) => d.status).sort()).toEqual(["DUPLICATE", "RECEIVED", "RECEIVED"]);
  });

  it("lehnt fremde, alte, ausgeschaltete und gelöschte Schlüssel ab", async () => {
    const [a, b] = [await mkOrg("A"), await mkOrg("B")];
    const old = await createPushKey(a, ID, "tester", NOW);
    const key = await createPushKey(a, ID, "tester", NOW);
    const other = await createPushKey(b, ID, "tester", NOW);
    expect((await dbInternal.pluginConnection.findFirstOrThrow({ where: { orgId: a } })).tokenEnc).not.toContain(key.split("_").slice(2).join("_"));
    const mixed = `${key.slice(0, key.indexOf("_", 5))}${other.slice(other.indexOf("_", 5))}`;
    for (const k of [null, "", "oigb_x", old, mixed]) expect((await post(k, doc())).status).toBe(401);
    expect((await post(key, doc(), "tesla-supercharger")).status).toBe(401);
    await setPluginEnabled(a, ID, false, "tester", NOW);
    expect(await post(key, doc())).toMatchObject({ status: 403, body: { error: "DISABLED" } });
    await setPluginEnabled(a, ID, true, "tester", NOW);
    await disconnectPlugin(a, ID, "tester", NOW);
    expect((await post(key, doc())).status).toBe(401);
    await expect(setPluginEnabled(a, ID, true, "tester", NOW)).rejects.toMatchObject({ code: "KEY_MISSING" });
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: { in: [a, b] } } })).toBe(0);
  });

  it("weist Fehlerseiten, falsche Kennungen und kaputte Anfragen ab", async () => {
    const org = await mkOrg("Form");
    const key = await createPushKey(org, ID, "tester", NOW);
    expect(await post(key, doc({ contentBase64: Buffer.from("<html>Anmelden</html>").toString("base64") }))).toMatchObject({ status: 422, body: { error: "NOT_A_PDF" } });
    for (const bad of ["{", {}, doc({ externalId: "../../x" }), doc({ externalId: "302-1234567-1234567" }), doc({ mehr: 1 }), doc({ contentBase64: "%%%" }), doc({ documentDate: "30.03.2251" })]) expect((await post(key, bad)).status).toBe(400);
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: org } })).toBe(0);
  });

  it("läuft weder im Job noch über „Jetzt abrufen“", async () => {
    const org = await mkOrg("Job");
    await dbInternal.pluginConnection.updateMany({ data: { enabled: false } });
    await createPushKey(org, ID, "tester", NOW);
    expect((await runPluginsJob(NOW)).plugins).toBe(0);
    await expect(runPluginNow(org, ID, NOW)).rejects.toMatchObject({ code: "DISABLED" });
    expect(await getPlugin(org, ID)).toMatchObject({ kind: "PUSH", enabled: true, connected: true });
  });

  it("packt alle Dateien der Erweiterung", async () => {
    const zip = Buffer.from(await buildExtensionZip(amazonBrowserPlugin, new Date("2026-12-30T10:00:00Z"))).toString("latin1");
    const files = await fsp.readdir(path.join(process.cwd(), "public", "erweiterung", "amazon"));
    expect([...amazonBrowserPlugin.extension.files].sort()).toEqual(files.sort());
    for (const f of files) expect(zip).toContain(`amazon-browser/${f}`);
  });
});
