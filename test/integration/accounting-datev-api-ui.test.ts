/**
 * DATEV-Stapel aus dem Journal ueber REST, MCP und Oberflaeche: Rechte, Vorschau, Uebergabe, Dateien, Kreditoren, Sperre des
 * bisherigen Exports, Meldung bei Nachtraegen, fremde Firma. Belegjahr 2093, Uhr 2094-02-10. Fiktive Daten, kein Netz.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: "u1" as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/einstellungen/datev", notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { reopenPeriod } from "@/domain/accounting/period";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { runNotificationsJob } from "@/domain/notifications/job";
import { server } from "@/mcp/server";
import { GET as StatusGet, POST as BatchPost } from "@/app/api/v1/Accounting/DatevBatch/route";
import { GET as SettingsGet, PUT as SettingsPut } from "@/app/api/v1/Accounting/DatevBatch/settings/route";
import { PUT as CreditorPut } from "@/app/api/v1/Accounting/DatevBatch/creditor/route";
import { GET as ReceiptsGet } from "@/app/api/v1/Accounting/DatevBatch/[id]/receipts/route";
import { GET as FileGet } from "@/app/api/v1/DatevExport/[id]/file/route";
import { POST as OldPost } from "@/app/api/v1/DatevExport/route";
import { GET as SessionReceipts } from "@/app/api/datev/[id]/receipts/route";
import { incomingOpen, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { closeMonth } from "../helpers/bank-accounting";
import { mkPostingInvoice, mkPostingOrg } from "../helpers/posting-fixtures";

const Y = 2093;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const URL_BATCH = "http://x/api/v1/Accounting/DatevBatch";
const prevArchive = process.env.ARCHIVE_DIR;
const prevSecret = process.env.AUTH_SECRET;
let tmpDir: string;
let outDir: string;
let o: ReportTestOrg;
let other: ReportTestOrg;
let admin = "";
let write = "";
let foreign = "";
let supplierId = "";
let exportId = "";

const req = (url: string, token: string, method = "GET", body?: unknown): Request =>
  new Request(url, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
type Any = Record<string, never> & { data: Record<string, never>; error: { reason?: string; details?: { issues: { code: string }[] } } };
const json = async (res: Response): Promise<Any> => (await res.json()) as Any;
const post = (token: string, body: unknown) => BatchPost(req(URL_BATCH, token, "POST", body));

interface Tool {
  handler: (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
}
async function tool(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const r = await (server as unknown as { _registeredTools: Record<string, Tool> })._registeredTools[name].handler(args);
  return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError === true };
}

const manual = (org: ReportTestOrg, date: string, cents: number) =>
  createManualEntry(org.orgId, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: cents, date, text: "Umbuchung", reason: "Umbuchung im Test", idempotencyKey: randomUUID() }, "tester", { now: NOW });

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-datev-stapel-0123456789abcdef";
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-datev-stapel-"));
  outDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-datev-stapel-out-"));
  process.env.ARCHIVE_DIR = tmpDir;
  const mk = async (name: string) => {
    const org = await mkReportOrg({ year: Y, name, now: NOW });
    await saveDatevSettings(org.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
    await confirmDatevMapping(org.orgId, "abgestimmt", "test");
    return org;
  };
  o = await mk("Stapel Schnittstelle GmbH");
  other = await mk("Stapel Schnittstelle Fremd GmbH");
  const inc = await incomingOpen(o, `${Y}-03-05`, [{ categoryKey: "BUEROBEDARF", netCents: 10_000, taxCode: "VST19" }]);
  supplierId = (await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: inc.incomingId }, select: { supplierContactId: true } })).supplierContactId!;
  await closeMonth(o.orgId, Y, 3);
  admin = (await createApiKey(o.orgId, { name: "Stapel-Admin", scopes: ["read", "write", "admin"] })).token;
  write = (await createApiKey(o.orgId, { name: "Stapel-Write", scopes: ["read", "write"] })).token;
  foreign = (await createApiKey(other.orgId, { name: "Stapel-Fremd", scopes: ["read", "write", "admin"] })).token;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  if (prevSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = prevSecret;
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.rm(outDir, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

beforeEach(() => {
  session.orgId = o.orgId;
  session.userId = "u1";
  session.site = "same-origin";
});

describe("REST", () => {
  it("ohne admin 403 auf allen Wegen", async () => {
    const calls = [
      StatusGet(req(`${URL_BATCH}?year=${Y}`, write)), post(write, { month: `${Y}-03` }), SettingsGet(req(`${URL_BATCH}/settings`, write)),
      SettingsPut(req(`${URL_BATCH}/settings`, write, "PUT", { creditorMode: "PERSONAL" })), CreditorPut(req(`${URL_BATCH}/creditor`, write, "PUT", { contactId: supplierId, account: 70005 })),
      ReceiptsGet(req(`${URL_BATCH}/x/receipts`, write), idCtx("x")),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(403);
  });

  it("Prüfungen als 422, danach Kreditoren einstellen; fremder Kontakt 404", async () => {
    const res = await post(admin, { month: `${Y}-03` });
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.error.reason).toBe("CHECKS_FAILED");
    expect(body.error.details!.issues.map((i) => i.code)).toEqual(["MISSING_CREDITOR"]);
    expect((await post(admin, { month: `${Y}-3` })).status).toBe(400);
    expect((await post(admin, { month: `${Y}-03`, unbekannt: 1 })).status).toBe(400);

    expect((await SettingsPut(req(`${URL_BATCH}/settings`, admin, "PUT", { collectiveCreditorAccount: 1600 }))).status).toBe(422);
    const put = await SettingsPut(req(`${URL_BATCH}/settings`, admin, "PUT", { creditorMode: "PERSONAL", collectiveCreditorAccount: 70000 }));
    expect((await json(put)).data).toEqual({ objectName: "DatevCreditorSettings", creditorMode: "PERSONAL", collectiveCreditorAccount: 70000 });
    expect((await CreditorPut(req(`${URL_BATCH}/creditor`, admin, "PUT", { contactId: supplierId, account: 70123 }))).status).toBe(200);
    expect((await CreditorPut(req(`${URL_BATCH}/creditor`, foreign, "PUT", { contactId: supplierId, account: 70123 }))).status).toBe(404);
  });

  it("Vorschau 200 ohne Schreiben, Übergabe 201, zweites Mal 409; Dateien nur für die eigene Firma", async () => {
    const preview = await post(admin, { month: `${Y}-03`, dryRun: true });
    expect(preview.status).toBe(200);
    expect((await json(preview)).data).toMatchObject({ objectName: "DatevJournalPlan", ready: true, entryCount: 1, checks: [] });
    expect(await dbInternal.datevExport.count({ where: { orgId: o.orgId } })).toBe(0);
    const run = await post(admin, { month: `${Y}-03` });
    expect(run.status).toBe(201);
    const data = (await json(run)).data as unknown as { id: string; source: string; files: { kind: string }[] };
    exportId = data.id;
    expect(data).toMatchObject({ objectName: "DatevExport", source: "JOURNAL", mode: "PERIOD" });
    expect(data.files.map((f) => f.kind)).toEqual(["BOOKINGS", "CREDITORS", "LABELS", "TOTALS", "PROTOCOL"]);
    const again = await post(admin, { month: `${Y}-03` });
    expect(again.status).toBe(409);
    expect((await json(again)).error.reason).toBe("NOTHING_TO_EXPORT");
    const status = (await json(await StatusGet(req(`${URL_BATCH}?year=${Y}`, admin)))).data as unknown as { state: string; handedOverAt: string }[];
    expect(status[2]).toMatchObject({ state: "HANDED_OVER", handedOverAt: NOW.toISOString(), exportId });
    expect((await FileGet(req("http://x", admin), idCtx(exportId))).status).toBe(200);
    const receipts = await ReceiptsGet(req("http://x", admin), idCtx(exportId));
    expect(receipts.status).toBe(200);
    expect(receipts.headers.get("content-type")).toBe("application/zip");
    expect((await ReceiptsGet(req("http://x", foreign), idCtx(exportId))).status).toBe(404);
    const old = await OldPost(req("http://x/api/v1/DatevExport", admin, "POST", { from: `${Y}-03`, to: `${Y}-03`, mode: "PERIOD" }));
    expect(old.status).toBe(409);
    expect((await json(old)).error.reason).toBe("REPLACED_BY_JOURNAL");
  });
});

describe("MCP", () => {
  it("Vorschau, Übergabe mit Dateien, Stand und Sperre des bisherigen Werkzeugs", async () => {
    // Neues Zeitfenster der Aufrufgrenze (10 je Minute, gemeinsam mit REST).
    vi.setSystemTime(new Date(NOW.getTime() + 120_000));
    await manual(o, `${Y}-04-05`, 1_000);
    const blocked = await tool("export_datev_journal", { month: `${Y}-04`, outputDir: outDir });
    expect(blocked).toMatchObject({ isError: true });
    expect(blocked.text).toContain("nicht geschlossen");
    await closeMonth(o.orgId, Y, 4);
    expect((await tool("export_datev_journal", { month: `${Y}-04`, dryRun: true })).text).toContain('"ready": true');
    const run = await tool("export_datev_journal", { month: `${Y}-04`, outputDir: outDir, receipts: true });
    expect(run.isError).toBe(false);
    expect(run.text).toContain("Zu diesem Stapel gibt es keine Belege.");
    expect(await fs.readdir(outDir)).toEqual([expect.stringMatching(new RegExp(`^datev-journal-${Y}-04-[0-9a-f]{8}\\.zip$`))]);
    expect(JSON.parse((await tool("get_datev_journal_status", { year: Y })).text)).toMatchObject({ settings: { creditorMode: "PERSONAL" }, months: { length: 12 } });
    expect((await tool("export_datev", { from: `${Y}-04`, to: `${Y}-04`, mode: "PERIOD", outputDir: outDir })).text).toContain("REPLACED_BY_JOURNAL");
    expect((await tool("set_datev_creditor_account", { contactId: supplierId, account: 70124 })).text).toContain("DEBTOR_LOCKED");
    expect(JSON.parse((await tool("update_datev_journal_settings", { creditorMode: "COLLECTIVE" })).text)).toMatchObject({ creditorMode: "COLLECTIVE", collectiveCreditorAccount: 70000 });
  });
});

describe("Oberfläche", () => {
  const actions = () => import("@/app/actions/accounting-datev");
  const page = async () => renderToStaticMarkup(await (await import("@/app/buchhaltung/datev/page")).default({ searchParams: Promise.resolve({ year: String(Y) }) }));

  it("Vorschau und Übergabe; fremder Ursprung und fehlende Sitzung werden abgelehnt", async () => {
    const a = await actions();
    await manual(o, `${Y}-05-05`, 1_000);
    await closeMonth(o.orgId, Y, 5);
    session.site = "cross-site";
    expect(await a.runDatevBatchAction({ month: `${Y}-05` })).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    session.site = "same-origin";
    session.userId = null;
    await expect(a.runDatevBatchAction({ month: `${Y}-05` })).rejects.toThrow();
    session.userId = "u1";
    expect(await a.previewDatevBatchAction({ month: `${Y}-05` })).toMatchObject({ ok: true, data: { entryCount: 1 } });
    expect(await a.runDatevBatchAction({ month: `${Y}-05` })).toMatchObject({ ok: true, data: { mode: "PERIOD" } });
    expect(await a.runDatevBatchAction({ month: `${Y}-05` })).toMatchObject({ ok: false, error: expect.stringContaining("keine noch nicht übergebenen Buchungen") });
    expect(await a.saveDatevBatchSettingsAction({ creditorMode: "PERSONAL" })).toMatchObject({ ok: true });
    expect(await a.setDatevCreditorAction({ contactId: supplierId, account: null })).toMatchObject({ ok: false, error: expect.stringContaining("gesperrt") });
  });

  it("Seite: Hinweis Vorerfassung, Stand je Monat, Downloads, Lieferant; bisherige Seite verweist hierher", async () => {
    const html = await page();
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
    expect(html).toContain("an Kanzlei übergeben");
    expect(html).toContain(`href="/api/datev/${exportId}/file"`);
    expect(html).toContain(`href="/api/datev/${exportId}/receipts"`);
    expect(html).toContain("Lieferant Muster GmbH");
    const old = renderToStaticMarkup(await (await import("@/app/einstellungen/datev/page")).default());
    expect(old).toContain('href="/buchhaltung/datev"');
    expect(old).not.toContain("Bis (Monat)");
    expect((await SessionReceipts(new Request("http://x"), idCtx(exportId))).status).toBe(200);
    session.orgId = other.orgId;
    expect((await SessionReceipts(new Request("http://x"), idCtx(exportId))).status).toBe(404);
  });

  it("ohne eingeschaltete Buchhaltung: Hinweis statt Übergabe, Einstellungen unverändert mit bisherigem Export", async () => {
    session.orgId = other.orgId;
    await setAccountingEnabled(other.orgId, false, "test", { now: NOW });
    const html = await page();
    expect(html).toContain("Die Buchhaltung ist nicht eingeschaltet.");
    expect(html).not.toContain("Übergabestand");
    const old = renderToStaticMarkup(await (await import("@/app/einstellungen/datev/page")).default());
    expect(old).toContain("Bis (Monat)");
  });

  it("Vorgänge vor dem Buchführungsbeginn: bisherige Seite bietet den Export bis dahin weiter an", async () => {
    const mid = await mkPostingOrg({ year: Y, start: `${Y}-04-18` });
    await mkPostingInvoice(mid, new Date(`${Y}-04-02T10:00:00.000Z`));
    session.orgId = mid.orgId;
    const html = renderToStaticMarkup(await (await import("@/app/einstellungen/datev/page")).default());
    expect(html).toContain(`vor dem Buchführungsbeginn am 18.04.${Y}`);
    expect(html).toContain('href="/buchhaltung/datev"');
    expect(html.match(new RegExp(`type="month"[^>]*value="${Y}-04"`, "g"))).toHaveLength(2);
    session.orgId = o.orgId;
  });

  it("Nachbuchung in einen übergebenen Monat: eine Meldung mit Link auf die Seite", async () => {
    await reopenPeriod(o.orgId, Y, 5, { reason: "Beleg nachgereicht", supplement: true }, "tester", { now: NOW });
    await manual(o, `${Y}-05-20`, 500);
    await runNotificationsJob(NOW, { orgId: o.orgId });
    const notes = await dbInternal.notification.findMany({ where: { orgId: o.orgId, type: "DATEV_LATE_ITEMS" }, select: { title: true, link: true } });
    expect(notes).toEqual([{ title: expect.stringContaining(`1 Buchungen in bereits exportierten Monaten (${Y}-05)`), link: "/buchhaltung/datev" }]);
    expect(await page()).toContain("übergeben, Nachtrag offen");
  });
});
