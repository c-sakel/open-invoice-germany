/**
 * REST und MCP der Auswertung (Berichte, Anlagen, AfA-Lauf, Wertabgabe, 10-Tage-Regel): jeder Bericht per REST und MCP gleich,
 * Idempotency-Key Pflicht (Header, zugleich Schlüssel des Dienstes), Wiederholung = Replay, unveränderliche Felder = 400, veralteter
 * Hash des AfA-Laufs = 409, fremde Ids und fremde Firma = 404, Lese-Schlüssel = 403, Buchhaltung aus = 409, kein Endpunkt zum
 * Markieren einer Meldung, ZM-Datei mit Content-Type und Dateiname, gleiche Fehlertexte im MCP.
 * Reale Uhr (die Schnittstelle kennt keine eingespeiste Zeit, Buchungen dürfen nicht in der Zukunft liegen): Vorjahr statt Testjahr.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { server } from "@/mcp/server";
import * as EuerRoute from "@/app/api/v1/Accounting/Report/Euer/route";
import * as VatRoute from "@/app/api/v1/Accounting/Report/VatReturn/route";
import * as PrepayRoute from "@/app/api/v1/Accounting/Report/SpecialPrepayment/route";
import * as ZmRoute from "@/app/api/v1/Accounting/Report/Zm/route";
import * as ZmCsvRoute from "@/app/api/v1/Accounting/Report/Zm/csv/route";
import * as SummaryRoute from "@/app/api/v1/Accounting/Report/Summary/route";
import * as BwaRoute from "@/app/api/v1/Accounting/Report/Bwa/route";
import * as GuvRoute from "@/app/api/v1/Accounting/Report/Guv/route";
import * as AccountSheetRoute from "@/app/api/v1/Accounting/Report/AccountSheet/route";
import * as SnapshotRoute from "@/app/api/v1/Accounting/Report/Snapshot/route";
import * as DeviationRoute from "@/app/api/v1/Accounting/Report/Deviation/route";
import * as TenDayRoute from "@/app/api/v1/Accounting/Report/TenDay/route";
import * as AssetsRoute from "@/app/api/v1/Accounting/FixedAsset/route";
import * as AssetRoute from "@/app/api/v1/Accounting/FixedAsset/[id]/route";
import * as DisposeRoute from "@/app/api/v1/Accounting/FixedAsset/[id]/dispose/route";
import * as CancelRoute from "@/app/api/v1/Accounting/FixedAsset/[id]/cancel/route";
import * as PreviewRoute from "@/app/api/v1/Accounting/Depreciation/preview/route";
import * as RunRoute from "@/app/api/v1/Accounting/Depreciation/run/route";
import * as ReverseRoute from "@/app/api/v1/Accounting/Depreciation/[eventId]/reverse/route";
import * as RegisterRoute from "@/app/api/v1/Accounting/AssetRegister/route";
import * as CandidateRoute from "@/app/api/v1/Accounting/AssetCandidate/route";
import * as WithdrawalRoute from "@/app/api/v1/Accounting/Withdrawal/route";
import * as PeriodRoute from "@/app/api/v1/Accounting/Period/route";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { REPORT_DISCLAIMER } from "@/domain/accounting/report/common";
import { buyAssetViaBank, accountId, bookDepreciation } from "../helpers/accounting-asset";
import { bankCategory, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const NOW = new Date();
const YEAR = NOW.getFullYear() - 1;
const NEXT = YEAR + 1;
// formYear bleibt ausdrücklich 2026: das ist die einzige hinterlegte Formulartabelle (abgeleitet aus YEAR fehlte sie ab 2028).
const FORM = 2026;
const key = (): string => `rk-${randomUUID()}`;
const REASON = "Falsch erfasst, bitte neu buchen";

let o: ReportTestOrg;
let other: ReportTestOrg;
let off: ReportTestOrg;
let token = "";
let readToken = "";
let otherToken = "";
let offToken = "";

interface Env {
  data?: Record<string, unknown> | Record<string, unknown>[];
  error?: { code: string; message: string; reason?: string };
}
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Out = { status: number; body: Env & Record<string, unknown>; headers: Headers };

async function raw(h: unknown, method: string, params: Record<string, string>, opts: { token?: string; key?: string | null; body?: unknown; query?: Record<string, string | number> } = {}): Promise<Response> {
  const headers = new Headers({ authorization: `Bearer ${opts.token ?? token}` });
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.key !== null && opts.key !== undefined) headers.set("idempotency-key", opts.key);
  const qs = opts.query ? `?${new URLSearchParams(Object.entries(opts.query).map(([k, v]) => [k, String(v)])).toString()}` : "";
  const req = new Request(`http://x/api/v1/t${qs}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  return (h as Handler)(req, { params: Promise.resolve(params) });
}

async function call(h: unknown, method: string, params: Record<string, string>, opts: Parameters<typeof raw>[3] = {}): Promise<Out> {
  const res = await raw(h, method, params, opts);
  return { status: res.status, body: (await res.json()) as Env & Record<string, unknown>, headers: res.headers };
}

const handlerOf = (h: unknown): unknown => (typeof h === "function" ? h : (h as { GET: unknown }).GET);
const get = (h: unknown, query: Record<string, string | number> = {}, opts: { token?: string; params?: Record<string, string> } = {}) => call(handlerOf(h), "GET", opts.params ?? {}, { query, ...(opts.token ? { token: opts.token } : {}) });
/** Schreibender Aufruf mit frischem Schlüssel, sofern nicht anders angegeben. */
const send = (h: unknown, method: string, body: unknown, opts: { params?: Record<string, string>; key?: string | null; token?: string } = {}) =>
  call(h, method, opts.params ?? {}, { body, key: opts.key === undefined ? key() : opts.key, ...(opts.token ? { token: opts.token } : {}) });

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}
interface RegisteredTool {
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
  inputSchema?: { safeParseAsync: (d: unknown) => Promise<{ success: true; data: unknown } | { success: false; error: { message: string } }> };
}
const registered = () => (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools;
async function tool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const t = registered()[name];
  if (!t) throw new Error(`MCP-Tool "${name}" ist nicht registriert.`);
  if (t.inputSchema) {
    const parsed = await t.inputSchema.safeParseAsync(args);
    if (!parsed.success) return { content: [{ type: "text", text: `Validierung fehlgeschlagen: ${parsed.error.message}` }], isError: true };
    return t.handler(parsed.data as Record<string, unknown>);
  }
  return t.handler(args);
}
const text = (r: ToolResult): string => r.content.map((c) => c.text).join("\n");
const json = (r: ToolResult): unknown => JSON.parse(text(r));

const day = (m: number, d: number, y = YEAR) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

beforeAll(async () => {
  o = await mkReportOrg({ year: YEAR, nextYear: true, now: NOW, name: "Auswertung Api Haupt" });
  other = await mkReportOrg({ year: YEAR, nextYear: true, now: NOW, name: "Auswertung Api Fremd" });
  off = await mkReportOrg({ year: YEAR, now: NOW, name: "Auswertung Api Aus" });
  await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { zmPeriod: "QUARTER" }, select: { orgId: true } });
  await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { orgId: true } });
  orgStore.id = o.orgId;
  token = (await createApiKey(o.orgId, { name: "Ausw-W", scopes: ["read", "write"] })).token;
  readToken = (await createApiKey(o.orgId, { name: "Ausw-R", scopes: ["read"] })).token;
  otherToken = (await createApiKey(other.orgId, { name: "Ausw-Fremd", scopes: ["read", "write"] })).token;
  offToken = (await createApiKey(off.orgId, { name: "Ausw-Aus", scopes: ["read", "write"] })).token;
}, 180_000);

afterAll(async () => {
  await dbInternal.$disconnect();
});

beforeEach(() => resetRateLimits());

describe("Berichte lesen: REST und MCP liefern dasselbe", () => {
  let ust = "";

  beforeAll(async () => {
    await bankCategory(o, day(3, 10), "CRDT", 119_000, "EINNAHME_19");
    await bankCategory(o, day(4, 2), "DBIT", 11_900, "BUEROBEDARF");
    ust = await bankCategory(o, `${NEXT}-01-10`, "DBIT", 30_000, "UST_ZAHLUNG");
  }, 120_000);

  const same = async (route: unknown, toolName: string, query: Record<string, string | number>) => {
    const rest = await get(route, query);
    expect(rest.status).toBe(200);
    const mcp = json(await tool(toolName, query));
    expect(mcp).toEqual(rest.body.data);
    return rest.body.data as Record<string, unknown>;
  };

  it("EÜR: Zeilen, Summen, Hinweis als Feld", async () => {
    const d = await same(EuerRoute, "get_euer_report", { year: YEAR, formYear: FORM });
    expect(d).toMatchObject({ objectName: "EuerReport", disclaimer: REPORT_DISCLAIMER, year: YEAR, formYear: FORM });
    expect((d.totals as { incomeCents: number }).incomeCents).toBe(119_000);
    expect(typeof d.valuesSha256).toBe("string");
    const bad = await get(EuerRoute, { year: "abc" });
    expect(bad.status).toBe(400);
    const unknownForm = await get(EuerRoute, { year: YEAR, formYear: 2999 });
    expect(unknownForm.body.error?.reason).toBe("FORM_YEAR_MISSING");
  });

  it("USt-VA, Sondervorauszahlung, Kurzauswertung, Anlagenverzeichnis", async () => {
    const vat = await same(VatRoute, "get_vat_return", { year: YEAR, period: "Q1", formYear: FORM });
    expect(vat).toMatchObject({ objectName: "VatReturn", disclaimer: REPORT_DISCLAIMER, period: "Q1", from: day(1, 1), to: day(3, 31) });
    const wrongPeriod = await get(VatRoute, { year: YEAR, period: "03" });
    expect(wrongPeriod.status).toBe(400);
    expect(wrongPeriod.body.error?.reason).toBe("VALIDATION");

    expect(await same(PrepayRoute, "get_special_prepayment", { year: YEAR })).toMatchObject({ objectName: "SpecialPrepayment", disclaimer: REPORT_DISCLAIMER, required: false });
    expect(await same(SummaryRoute, "get_report_summary", { year: YEAR, formYear: FORM })).toMatchObject({ objectName: "ReportSummary", disclaimer: REPORT_DISCLAIMER });
    expect(await same(RegisterRoute, "get_asset_register", { year: YEAR, formYear: FORM })).toMatchObject({ objectName: "AssetRegister", disclaimer: REPORT_DISCLAIMER, year: YEAR });
  });

  it("BWA, GuV und Kontenblatt: gleiche Zahlen, ohne Adressen und Sätze der Oberfläche", async () => {
    const bwa = await same(BwaRoute, "get_bwa", { year: YEAR, period: "YEAR" });
    expect(bwa).toMatchObject({ objectName: "Bwa", disclaimer: REPORT_DISCLAIMER, year: YEAR, period: "YEAR" });
    expect(bwa).not.toHaveProperty("sentences");
    expect(JSON.stringify(bwa)).not.toContain("/buchhaltung/");
    const guv = await same(GuvRoute, "get_guv", { year: YEAR, period: "YEAR" });
    expect(guv).toMatchObject({ objectName: "Guv", disclaimer: REPORT_DISCLAIMER });
    // Erlös 1.000,00 netto, Bürobedarf 100,00 netto.
    expect((bwa.totals as { resultCents: number }).resultCents).toBe(90_000);
    expect(guv.resultCents).toBe(90_000);

    const revenue = (bwa.rows as { key: string; accounts: { accountNumber: number }[] }[]).find((r) => r.key === "umsatz")!.accounts[0]!.accountNumber;
    const sheet = await same(AccountSheetRoute, "get_account_sheet", { account: revenue, year: YEAR });
    expect(sheet).toMatchObject({ objectName: "AccountSheet", account: { number: revenue }, openingCents: 0, creditCents: 100_000, closingCents: -100_000, total: 1 });
    expect(JSON.stringify(sheet)).not.toContain("/buchhaltung/");

    // Ohne Zeitraum gilt das ganze Jahr.
    expect((await get(BwaRoute, { year: YEAR })).body.data).toMatchObject({ period: "YEAR" });
    for (const q of [{ year: YEAR, period: "13" }, { year: YEAR, foo: "1" }, { period: "01" }] as Record<string, string | number>[]) expect((await get(BwaRoute, q)).status).toBe(400);
    expect((await get(AccountSheetRoute, { year: YEAR })).status).toBe(400);
    const unknown = await get(AccountSheetRoute, { year: YEAR, account: 77_777_777 });
    expect(unknown.body.error?.reason).toBe("ACCOUNT_UNKNOWN");
  });

  it("ZM: Bericht und Portal-Datei (Content-Type, Dateiname, ohne BOM)", async () => {
    const zm = await same(ZmRoute, "get_zm_report", { year: YEAR, period: "Q1" });
    expect(zm).toMatchObject({ objectName: "ZmReport", disclaimer: REPORT_DISCLAIMER, zmPeriod: "QUARTER", from: day(1, 1), to: day(3, 31) });
    expect((await get(ZmRoute, { year: YEAR, period: "03" })).status).toBe(400);
    expect((await get(ZmRoute, { year: YEAR, period: "Q1", formYear: FORM })).status).toBe(400);
    expect((await get(ZmCsvRoute, { year: YEAR, period: "Q1", foo: "1" })).status).toBe(400);
    expect((await get(EuerRoute, { year: YEAR, foo: "1" })).status).toBe(400);

    const res = await raw(ZmCsvRoute.GET, "GET", {}, { query: { year: YEAR, period: "Q1" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="zm-${YEAR}-Q1.csv"`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes[0]).not.toBe(0xef);
    const csv = new TextDecoder().decode(bytes);
    const mcp = json(await tool("get_zm_csv", { year: YEAR, period: "Q1" })) as { filename: string; csv: string; contentType: string };
    expect(mcp).toMatchObject({ filename: `zm-${YEAR}-Q1.csv`, csv, contentType: "text/csv; charset=utf-8" });
  });

  it("Meldungen: Liste und Abweichung nur lesend; kein Endpunkt und kein Werkzeug zum Markieren", async () => {
    const list = await same(SnapshotRoute, "list_tax_report_snapshots", {});
    expect(list).toEqual([]);
    const dev = await same(DeviationRoute, "get_report_deviation", { kind: "EUER", year: YEAR, periodKey: "YEAR", formYear: FORM });
    expect(dev).toMatchObject({ objectName: "ReportDeviation", snapshot: null, correctionNeeded: false });
    expect((await get(DeviationRoute, { kind: "EUER", year: YEAR, periodKey: "03" })).status).toBe(400);

    expect((SnapshotRoute as Record<string, unknown>).POST).toBeUndefined();
    expect((SnapshotRoute as Record<string, unknown>).PATCH).toBeUndefined();
    expect((ZmRoute as Record<string, unknown>).POST).toBeUndefined();
    const names = Object.keys(registered());
    for (const forbidden of ["mark_report_submitted", "mark_tax_report_submitted", "set_fiscal_year_vat", "set_zm_period", "add_ledger_account", "mark_report"]) {
      expect(names).not.toContain(forbidden);
    }
  });

  it("10-Tage-Regel: Vorschläge gleich, Entscheidung mit Schlüssel, Wiederholung, fremde Buchung -> 404", async () => {
    const list = (await same(TenDayRoute, "list_ten_day_candidates", { year: YEAR })) as unknown as { entryId: string }[];
    expect(list.map((c) => c.entryId)).toContain(ust);

    const body = { journalEntryId: ust, targetYear: YEAR, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", reason: "Vorauszahlung Dezember" };
    expect((await send(TenDayRoute.POST, "POST", body, { key: null })).status).toBe(400);
    const k = key();
    const first = await send(TenDayRoute.POST, "POST", body, { key: k });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ objectName: "TenDayDecision", journalEntryId: ust, decision: "CONFIRMED", targetYear: YEAR, replayed: false });
    const again = await send(TenDayRoute.POST, "POST", body, { key: k });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body.data).toEqual(first.body.data);
    // Zweite Bestätigung mit neuem Schlüssel: fester Fehler; MCP liefert denselben Text.
    const second = await send(TenDayRoute.POST, "POST", body);
    expect(second.status).toBe(409);
    expect(second.body.error?.reason).toBe("EUER_DECISION_STATE");
    const mcp = await tool("decide_ten_day", { ...body, idempotencyKey: key() });
    expect(mcp.isError).toBe(true);
    expect(text(mcp)).toContain(second.body.error?.message);
    expect(text(mcp)).toContain("EUER_DECISION_STATE");
    // Gleicher Schlüssel über MCP wie der REST-Aufruf: derselbe Dienst erkennt die Wiederholung.
    expect(json(await tool("decide_ten_day", { ...body, idempotencyKey: k }))).toMatchObject({ replayed: true, decision: "CONFIRMED" });

    const foreignEntry = await bankCategory(other, `${NEXT}-01-08`, "DBIT", 20_000, "UST_ZAHLUNG");
    const foreign = await send(TenDayRoute.POST, "POST", { ...body, journalEntryId: foreignEntry });
    expect(foreign.status).toBe(404);
    expect(text(await tool("decide_ten_day", { ...body, journalEntryId: foreignEntry, idempotencyKey: key() }))).toContain(foreign.body.error?.message);
  });
});

describe("Anlagen und AfA-Lauf", () => {
  let lineId = "";
  let otherLineId = "";
  let assetA = "";
  let assetCancel = "";
  let assetDispose = "";
  let ledger = 0;
  let ledgerId = "";
  let otherLedgerId = "";

  beforeAll(async () => {
    ledgerId = await accountId(o.orgId, 420);
    otherLedgerId = await accountId(other.orgId, 420);
    ledger = 420;
    const buy = await buyAssetViaBank(o, { day: day(3, 12), grossCents: 59_500, now: NOW });
    lineId = buy.assetLineId;
    otherLineId = (await buyAssetViaBank(other, { day: day(3, 12), grossCents: 59_500, now: NOW })).assetLineId;
  }, 120_000);

  const manual = (name: string, extra: Record<string, unknown> = {}) => ({
    source: "MANUAL",
    acquisitionDate: day(5, 1),
    costCents: 120_000,
    ledgerAccountId: ledgerId,
    name,
    group: "OFFICE",
    method: "LINEAR",
    usefulLifeMonths: 36,
    ...extra,
  });

  it("listet Kandidaten (REST = MCP) und legt ein Anlagegut aus der Buchungszeile an: Pflicht-Schlüssel, Replay, Konflikt", async () => {
    const cand = await get(CandidateRoute);
    expect(cand.status).toBe(200);
    expect((cand.body.data as { lineId: string }[]).map((c) => c.lineId)).toContain(lineId);
    expect(json(await tool("list_asset_candidates"))).toEqual(cand.body.data);

    const body = { source: "LINE", acquisitionLineId: lineId, name: "Schreibtisch Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36 };
    const noKey = await send(AssetsRoute.POST, "POST", body, { key: null });
    expect(noKey.status).toBe(400);
    const invalid = await send(AssetsRoute.POST, "POST", { ...body, usefulLifeMonths: undefined });
    expect(invalid.status).toBe(400);

    const k = key();
    const created = await send(AssetsRoute.POST, "POST", body, { key: k });
    expect(created.status).toBe(201);
    const asset = (created.body.data as { asset: { id: string; number: number; status: string } }).asset;
    expect(created.body.data).toMatchObject({ objectName: "FixedAssetResult", replayed: false, asset: { objectName: "FixedAssetDetail", status: "ACTIVE", method: "LINEAR", costCents: 50_000 } });
    assetA = asset.id;

    const replay = await send(AssetsRoute.POST, "POST", body, { key: k });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect((replay.body.data as { asset: { id: string } }).asset.id).toBe(assetA);
    const conflict = await send(AssetsRoute.POST, "POST", { ...body, name: "Anderer Name" }, { key: k });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe("IDEMPOTENCY_MISMATCH");
    const taken = await send(AssetsRoute.POST, "POST", body);
    expect(taken.status).toBe(409);
    expect(taken.body.error?.reason).toBe("ASSET_LINE_TAKEN");
    expect((await get(CandidateRoute)).body.data as unknown[]).not.toContainEqual(expect.objectContaining({ lineId }));

    // Fremde Buchungszeile und fremdes Anlagekonto: 404 bzw. fester Fehler; MCP mit gleichem Text.
    const foreignLine = await send(AssetsRoute.POST, "POST", { ...body, acquisitionLineId: otherLineId });
    expect(foreignLine.status).toBe(404);
    const mcpForeign = await tool("create_fixed_asset", { ...body, acquisitionLineId: otherLineId, idempotencyKey: key() });
    expect(mcpForeign.isError).toBe(true);
    expect(text(mcpForeign)).toContain(foreignLine.body.error?.message);
    const foreignAccount = await send(AssetsRoute.POST, "POST", manual("Fremdkonto", { ledgerAccountId: otherLedgerId }));
    expect(foreignAccount.status).toBe(404);
    expect((await send(AssetsRoute.POST, "POST", manual("Unbekannt", { ledgerAccountId: "gibt-es-nicht" }))).status).toBe(404);
    expect(text(await tool("create_fixed_asset", { ...manual("Fremdkonto", { ledgerAccountId: otherLedgerId }), idempotencyKey: key() }))).toBe(foreignAccount.body.error?.message);
  });

  it("legt über MCP manuell an (Pflicht-Schlüssel, Replay) und liest Liste und Detail gleich", async () => {
    const args = { ...manual("Regal Muster"), idempotencyKey: key() };
    const noKey = await tool("create_fixed_asset", { ...args, idempotencyKey: undefined });
    expect(noKey.isError).toBe(true);
    const c = json(await tool("create_fixed_asset", args)) as { replayed: boolean; asset: { id: string } };
    expect(c.replayed).toBe(false);
    assetCancel = c.asset.id;
    expect(json(await tool("create_fixed_asset", args))).toMatchObject({ replayed: true, asset: { id: assetCancel } });
    const changed = await tool("create_fixed_asset", { ...args, costCents: 130_000 });
    expect(changed.isError).toBe(true);
    expect(text(changed)).toContain("IDEMPOTENCY_CONFLICT");

    const d = await send(AssetsRoute.POST, "POST", manual("Drucker Muster", { acquisitionDate: day(6, 1), costCents: 90_000 }));
    expect(d.status).toBe(201);
    assetDispose = (d.body.data as { asset: { id: string } }).asset.id;

    const list = await get(AssetsRoute.GET);
    expect(list.status).toBe(200);
    expect((list.body.data as { id: string }[]).map((a) => a.id)).toEqual(expect.arrayContaining([assetA, assetCancel, assetDispose]));
    expect(json(await tool("list_fixed_assets"))).toEqual(list.body.data);
    const one = await get(AssetRoute.GET, {}, { params: { id: assetA } });
    expect(one.body.data).toMatchObject({ objectName: "FixedAssetDetail", id: assetA, name: "Schreibtisch Muster" });
    expect(json(await tool("get_fixed_asset", { assetId: assetA }))).toEqual(one.body.data);
    void ledger;
  });

  it("ändert nur den Stammtext: Schlüssel im Header Pflicht, costCents -> 400, Replay, fremde Id -> 404", async () => {
    const patch = (body: unknown, opts: { id?: string; key?: string | null; token?: string } = {}) =>
      call(AssetRoute.PATCH, "PATCH", { id: opts.id ?? assetA }, { body, key: opts.key === undefined ? key() : opts.key, ...(opts.token ? { token: opts.token } : {}) });
    expect((await patch({ name: "Neuer Name" }, { key: null })).status).toBe(400);
    const money = await patch({ costCents: 1 });
    expect(money.status).toBe(400);
    expect((await patch({ method: "GWG" })).status).toBe(400);
    expect((await patch({ name: "Neuer Name", costCents: 5 })).status).toBe(400);

    const k = key();
    const ok = await patch({ name: "Schreibtisch Büro", inventoryNo: "INV-1" }, { key: k });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ objectName: "FixedAssetResult", changed: true, replayed: false, asset: { name: "Schreibtisch Büro", inventoryNo: "INV-1" } });
    const replay = await patch({ name: "Schreibtisch Büro", inventoryNo: "INV-1" }, { key: k });
    expect(replay.body.data).toMatchObject({ replayed: true });
    const mismatch = await patch({ name: "Etwas anderes" }, { key: k });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error?.reason).toBe("IDEMPOTENCY_CONFLICT");

    expect((await patch({ name: "Fremd" }, { token: otherToken })).status).toBe(404);
    expect((await get(AssetRoute.GET, {}, { token: otherToken, params: { id: assetA } })).status).toBe(404);
    expect((await patch({ name: "Gibt es nicht" }, { id: "gibt-es-nicht" })).status).toBe(404);

    const viaMcp = await tool("update_fixed_asset", { assetId: assetA, note: "Notiz Muster", idempotencyKey: key() });
    expect(json(viaMcp)).toMatchObject({ changed: true, asset: { note: "Notiz Muster" } });
    const mcpMoney = await tool("update_fixed_asset", { assetId: assetA, costCents: 1, idempotencyKey: key() });
    expect(mcpMoney.isError).toBe(true);
    expect(text(mcpMoney)).toContain("Validierung fehlgeschlagen");
    const mcpForeign = await tool("get_fixed_asset", { assetId: "gibt-es-nicht" });
    expect(mcpForeign.isError).toBe(true);
    expect(text(mcpForeign)).toBe((await get(AssetRoute.GET, {}, { params: { id: "gibt-es-nicht" } })).body.error?.message);
  });

  it("storniert und bucht den Abgang: Schlüssel Pflicht, Replay, Zustandsfehler mit festem Text, fremde Id -> 404", async () => {
    const body = { reason: REASON };
    expect((await send(CancelRoute.POST, "POST", body, { params: { id: assetCancel }, key: null })).status).toBe(400);
    expect((await send(CancelRoute.POST, "POST", { reason: "kurz" }, { params: { id: assetCancel } })).status).toBe(400);
    expect((await send(CancelRoute.POST, "POST", body, { params: { id: assetCancel }, token: otherToken })).status).toBe(404);
    const k = key();
    const c = await send(CancelRoute.POST, "POST", body, { params: { id: assetCancel }, key: k });
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ objectName: "FixedAssetCancellation", replayed: false, asset: { status: "CANCELLED" } });
    expect((await send(CancelRoute.POST, "POST", body, { params: { id: assetCancel }, key: k })).headers.get("idempotent-replayed")).toBe("true");
    const again = await send(CancelRoute.POST, "POST", body, { params: { id: assetCancel } });
    expect(again.status).toBe(409);
    expect(again.body.error?.reason).toBe("ASSET_STATE");
    const mcpAgain = await tool("cancel_fixed_asset", { assetId: assetCancel, reason: REASON, idempotencyKey: key() });
    expect(text(mcpAgain)).toContain(again.body.error?.message);

    const dispose = { date: day(9, 30), kind: "SCRAP", reason: "Defekt, entsorgt" };
    expect((await send(DisposeRoute.POST, "POST", dispose, { params: { id: assetDispose }, key: null })).status).toBe(400);
    expect((await send(DisposeRoute.POST, "POST", { ...dispose, kind: "GIFT" }, { params: { id: assetDispose } })).status).toBe(400);
    expect((await send(DisposeRoute.POST, "POST", dispose, { params: { id: assetDispose }, token: otherToken })).status).toBe(404);
    const dk = key();
    const d = await send(DisposeRoute.POST, "POST", dispose, { params: { id: assetDispose }, key: dk });
    expect(d.status).toBe(201);
    expect(d.body.data).toMatchObject({ objectName: "FixedAssetDisposal", replayed: false, asset: { status: "DISPOSED" } });
    expect((d.body.data as { journalEntryIds: string[] }).journalEntryIds.length).toBeGreaterThan(0);
    expect((await send(DisposeRoute.POST, "POST", dispose, { params: { id: assetDispose }, key: dk })).headers.get("idempotent-replayed")).toBe("true");
    const mcpDispose = await tool("dispose_fixed_asset", { assetId: assetDispose, ...dispose, idempotencyKey: key() });
    expect(mcpDispose.isError).toBe(true);
    expect(text(mcpDispose)).toContain("ASSET_STATE");
  });

  it("AfA-Lauf: Vorschau gleich, veralteter Hash -> 409, Lauf mit Schlüssel, Replay, Gegenbuchung, fremdes Ereignis -> 404", async () => {
    const preview = await get(PreviewRoute.GET, { year: YEAR });
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ objectName: "DepreciationPreview", year: YEAR, bookingDate: day(12, 31) });
    expect(json(await tool("preview_depreciation", { year: YEAR }))).toEqual(preview.body.data);
    const items = (preview.body.data as { items: { assetId: string }[] }).items;
    expect(items.map((i) => i.assetId)).toContain(assetA);
    const hash = (preview.body.data as { previewHash: string }).previewHash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    expect((await send(RunRoute.POST, "POST", { year: YEAR, previewHash: hash }, { key: null })).status).toBe(400);
    expect((await send(RunRoute.POST, "POST", { year: YEAR, previewHash: "kein-hash" })).status).toBe(400);

    // Vorschau ändert sich (weiteres Anlagegut) -> der alte Hash ist veraltet.
    const extra = await send(AssetsRoute.POST, "POST", manual("Monitor Muster", { acquisitionDate: day(7, 1), costCents: 60_000 }));
    expect(extra.status).toBe(201);
    const depreciationsBefore = await dbInternal.assetEvent.count({ where: { orgId: o.orgId, kind: "DEPRECIATION" } });
    const stale = await send(RunRoute.POST, "POST", { year: YEAR, previewHash: hash });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.reason).toBe("PREVIEW_CHANGED");
    const mcpStale = await tool("run_depreciation", { year: YEAR, previewHash: hash, idempotencyKey: key() });
    expect(mcpStale.isError).toBe(true);
    expect(text(mcpStale)).toContain(stale.body.error?.message);
    expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, kind: "DEPRECIATION" } })).toBe(depreciationsBefore);

    const fresh = (await get(PreviewRoute.GET, { year: YEAR })).body.data as { previewHash: string; count: number; totalCents: number };
    const k = key();
    const run = await send(RunRoute.POST, "POST", { year: YEAR, previewHash: fresh.previewHash }, { key: k });
    expect(run.status).toBe(201);
    expect(run.body.data).toMatchObject({ objectName: "DepreciationRun", year: YEAR, count: fresh.count, totalCents: fresh.totalCents, replayed: false });
    const replay = await send(RunRoute.POST, "POST", { year: YEAR, previewHash: fresh.previewHash }, { key: k });
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.body.data).toEqual(run.body.data);
    // Ein zweiter Lauf desselben Jahres hat nichts mehr zu buchen: die Vorschau ändert sich -> alter Hash veraltet.
    expect((await send(RunRoute.POST, "POST", { year: YEAR, previewHash: fresh.previewHash })).body.error?.reason).toBe("PREVIEW_CHANGED");

    const events = (run.body.data as { events: { eventId: string; assetId: string }[] }).events;
    const ev = events.find((e) => e.assetId === assetA);
    expect(ev).toBeDefined();
    const eventId = ev?.eventId ?? "";
    const rev = { year: YEAR, reason: REASON };
    expect((await send(ReverseRoute.POST, "POST", rev, { params: { eventId }, key: null })).status).toBe(400);
    expect((await send(ReverseRoute.POST, "POST", rev, { params: { eventId }, token: otherToken })).status).toBe(404);
    expect((await send(ReverseRoute.POST, "POST", rev, { params: { eventId: "gibt-es-nicht" } })).status).toBe(404);
    // Ereignis einer fremden Firma.
    const foreignAsset = await createFixedAsset(other.orgId, manual("Fremdgut", { ledgerAccountId: otherLedgerId, idempotencyKey: key() }), "tester", { now: NOW });
    const foreign = await bookDepreciation(other.orgId, foreignAsset.asset.id, YEAR, 5_000, NOW);
    expect((await send(ReverseRoute.POST, "POST", rev, { params: { eventId: foreign.eventId } })).status).toBe(404);
    expect(text(await tool("reverse_depreciation", { eventId: foreign.eventId, ...rev, idempotencyKey: key() }))).toBe("Abschreibung nicht gefunden.");

    const rk = key();
    const reversed = await send(ReverseRoute.POST, "POST", rev, { params: { eventId }, key: rk });
    expect(reversed.status).toBe(201);
    expect(reversed.body.data).toMatchObject({ objectName: "DepreciationReversal", eventId, replayed: false });
    expect((await send(ReverseRoute.POST, "POST", rev, { params: { eventId }, key: rk })).headers.get("idempotent-replayed")).toBe("true");
    const mcpReverse = await tool("reverse_depreciation", { eventId, ...rev, idempotencyKey: key() });
    expect(mcpReverse.isError).toBe(true);
    expect(text(mcpReverse)).toContain("ASSET_STATE");
  });

  it("MCP: Vorschau und Lauf mit Pflicht-Schlüssel", async () => {
    const preview = json(await tool("preview_depreciation", { year: YEAR })) as { previewHash: string; count: number };
    const noKey = await tool("run_depreciation", { year: YEAR, previewHash: preview.previewHash });
    expect(noKey.isError).toBe(true);
    expect(text(noKey)).toContain("Validierung fehlgeschlagen");
    const k = key();
    const run = json(await tool("run_depreciation", { year: YEAR, previewHash: preview.previewHash, idempotencyKey: k })) as { count: number; replayed: boolean };
    expect(run).toMatchObject({ count: preview.count, replayed: false });
    expect(json(await tool("run_depreciation", { year: YEAR, previewHash: preview.previewHash, idempotencyKey: k }))).toMatchObject({ replayed: true });
  });

  it("Perioden zeigen die Anschaffungen ohne Anlagegut", async () => {
    const r = await get(PeriodRoute, { year: YEAR });
    expect(r.status).toBe(200);
    const months = r.body.data as unknown as { month: number; assetCandidates: number }[];
    expect(months.every((m) => typeof m.assetCandidates === "number")).toBe(true);
  });
});

describe("Wertabgabe", () => {
  const body = { categoryKey: "WERTABGABE_WAREN_19", date: day(8, 15), netCents: 12_000, reason: "Ware privat entnommen" };

  it("bucht mit Pflicht-Schlüssel, Replay, Konflikt; falsche Kategorie -> 409 mit festem Text; MCP gleich", async () => {
    expect((await send(WithdrawalRoute.POST, "POST", body, { key: null })).status).toBe(400);
    expect((await send(WithdrawalRoute.POST, "POST", { ...body, netCents: 0 })).status).toBe(400);
    const k = key();
    const w = await send(WithdrawalRoute.POST, "POST", body, { key: k });
    expect(w.status).toBe(201);
    expect(w.body.data).toMatchObject({ objectName: "Withdrawal", replayed: false, bookingDate: body.date, totalCents: 14_280 });
    const replay = await send(WithdrawalRoute.POST, "POST", body, { key: k });
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.body.data).toEqual(w.body.data);
    const conflict = await send(WithdrawalRoute.POST, "POST", { ...body, netCents: 13_000 }, { key: k });
    expect(conflict.body.error?.code).toBe("IDEMPOTENCY_MISMATCH");

    const wrong = await send(WithdrawalRoute.POST, "POST", { ...body, categoryKey: "BUEROBEDARF" });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error?.reason).toBe("WITHDRAWAL_CATEGORY");
    const mcpWrong = await tool("book_withdrawal", { ...body, categoryKey: "BUEROBEDARF", idempotencyKey: key() });
    expect(mcpWrong.isError).toBe(true);
    expect(text(mcpWrong)).toContain(wrong.body.error?.message);

    const mk = key();
    const viaMcp = json(await tool("book_withdrawal", { ...body, idempotencyKey: mk })) as { replayed: boolean; totalCents: number };
    expect(viaMcp).toMatchObject({ replayed: false, totalCents: 14_280 });
    expect(json(await tool("book_withdrawal", { ...body, idempotencyKey: mk }))).toMatchObject({ replayed: true });
    expect((await tool("book_withdrawal", { ...body, idempotencyKey: undefined })).isError).toBe(true);
  });
});

describe("Portal-Datei der ZM: gleiche Sperren in REST und MCP", () => {
  it("vor dem Ende des Meldezeitraums: 409 ZM_NOT_ENDED (REST) und fester Text (MCP); die Prüfansicht der Daten bleibt lesbar", async () => {
    const q = { year: NOW.getFullYear(), period: "Q4" };
    const rest = await get(ZmCsvRoute, q);
    expect(rest.status).toBe(409);
    expect(rest.body.error?.reason).toBe("ZM_NOT_ENDED");
    const mcp = await tool("get_zm_csv", q);
    expect(mcp.isError).toBe(true);
    expect(text(mcp)).toContain(rest.body.error?.message);
    expect((await get(ZmRoute, q)).status).toBe(200);
  });

  it("Kleinunternehmer: 409 ZM_SMALL_BUSINESS in REST und MCP", async () => {
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: true }, select: { id: true } });
    try {
      const q = { year: YEAR, period: "Q1" };
      const rest = await get(ZmCsvRoute, q);
      expect(rest.status).toBe(409);
      expect(rest.body.error?.reason).toBe("ZM_SMALL_BUSINESS");
      const mcp = await tool("get_zm_csv", q);
      expect(mcp.isError).toBe(true);
      expect(text(mcp)).toContain(rest.body.error?.message);
    } finally {
      await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: false }, select: { id: true } });
    }
  });
});

describe("Schreib-Rümpfe sind strikt, Anlagekonto nur Anlagekonto", () => {
  const dispose = { date: day(9, 1), kind: "SALE", reason: "Verkauft an Dritte, siehe Beleg" };
  const withdrawal = { categoryKey: "WERTABGABE_WAREN_19", date: day(8, 15), netCents: 12_000, reason: "Ware privat entnommen" };

  it("unbekannte Felder -> 400 (REST) bzw. Fehler (MCP) statt stillem Verwerfen", async () => {
    expect((await send(DisposeRoute.POST, "POST", { ...dispose, proceedsCents: 5_000 }, { params: { id: "x" } })).status).toBe(400);
    const d = await tool("dispose_fixed_asset", { ...dispose, assetId: "x", proceedsCents: 5_000, idempotencyKey: key() });
    expect(d.isError).toBe(true);
    expect(text(d)).toContain("Validierung");

    expect((await send(WithdrawalRoute.POST, "POST", { ...withdrawal, vatCents: 1 })).status).toBe(400);
    expect((await tool("book_withdrawal", { ...withdrawal, vatCents: 1, idempotencyKey: key() })).isError).toBe(true);

    const line = { source: "LINE", acquisitionLineId: "l1", name: "Muster", group: "OFFICE", method: "GWG" };
    expect((await send(AssetsRoute.POST, "POST", { ...line, costCents: 50_000 })).status).toBe(400);
    expect((await tool("create_fixed_asset", { ...line, costCents: 50_000, idempotencyKey: key() })).isError).toBe(true);
    expect((await send(CancelRoute.POST, "POST", { reason: REASON, foo: 1 }, { params: { id: "x" } })).status).toBe(400);
    expect((await send(RunRoute.POST, "POST", { year: YEAR, previewHash: "a".repeat(64), foo: 1 })).status).toBe(400);
  });

  it("Handanlage auf einem Forderungskonto (1400) -> 409 ASSET_ACCOUNT_MISSING in REST und MCP", async () => {
    const body = { source: "MANUAL", acquisitionDate: day(5, 1), costCents: 120_000, ledgerAccountId: await accountId(o.orgId, 1400), name: "Falsch", group: "OFFICE", method: "GWG" };
    const rest = await send(AssetsRoute.POST, "POST", body);
    expect(rest.status).toBe(409);
    expect(rest.body.error?.reason).toBe("ASSET_ACCOUNT_MISSING");
    const mcp = await tool("create_fixed_asset", { ...body, idempotencyKey: key() });
    expect(mcp.isError).toBe(true);
  });
});

describe("Zugriff", () => {
  it("Lese-Schlüssel darf lesen, aber nicht schreiben (403); ohne Schlüssel 401", async () => {
    expect((await get(EuerRoute, { year: YEAR }, { token: readToken })).status).toBe(200);
    expect((await get(AssetsRoute.GET, {}, { token: readToken })).status).toBe(200);
    for (const [h, body, params] of [
      [AssetsRoute.POST, manual0(), {}],
      [RunRoute.POST, { year: YEAR, previewHash: "0".repeat(64) }, {}],
      [WithdrawalRoute.POST, { categoryKey: "WERTABGABE_WAREN_19", date: day(8, 15), netCents: 100, reason: "Ware privat entnommen" }, {}],
      [TenDayRoute.POST, { journalEntryId: "x", targetYear: YEAR, dueDate: `${NEXT}-01-10`, decision: "REVOKED", reason: REASON }, {}],
      [DisposeRoute.POST, { date: day(9, 30), kind: "SCRAP", reason: REASON }, { id: "x" }],
    ] as const) {
      expect((await send(h, "POST", body, { token: readToken, params })).status).toBe(403);
    }
    const res = await (EuerRoute.GET as Handler)(new Request(`http://x/api/v1/t?year=${YEAR}`), { params: Promise.resolve({}) });
    expect(res.status).toBe(401);
  });

  it("fremde Firma sieht nichts von den Daten; Buchhaltung aus -> 409 NOT_ENABLED (REST und MCP gleicher Text)", async () => {
    const mine = await get(AssetsRoute.GET);
    expect((mine.body.data as unknown[]).length).toBeGreaterThan(0);
    const theirs = await get(AssetsRoute.GET, {}, { token: otherToken });
    expect(theirs.status).toBe(200);
    expect((theirs.body.data as { id: string }[]).every((a) => !(mine.body.data as { id: string }[]).some((m) => m.id === a.id))).toBe(true);

    const rest = await get(EuerRoute, { year: YEAR }, { token: offToken });
    expect(rest.status).toBe(409);
    expect(rest.body.error?.reason).toBe("NOT_ENABLED");
    orgStore.id = off.orgId;
    try {
      const mcp = await tool("get_euer_report", { year: YEAR });
      expect(mcp.isError).toBe(true);
      expect(text(mcp)).toBe(`${rest.body.error?.message} (NOT_ENABLED)`);
      const mcpWrite = await tool("book_withdrawal", { categoryKey: "WERTABGABE_WAREN_19", date: day(8, 15), netCents: 100, reason: "Ware privat entnommen", idempotencyKey: key() });
      expect(text(mcpWrite)).toContain("NOT_ENABLED");
    } finally {
      orgStore.id = o.orgId;
    }
    expect((await get(AssetsRoute.GET, {}, { token: offToken })).status).toBe(409);
  });
});

function manual0(): Record<string, unknown> {
  return { source: "MANUAL", acquisitionDate: `${YEAR}-05-01`, costCents: 10_000, ledgerAccountId: "x", name: "Nicht gebucht", group: "OFFICE", method: "GWG" };
}
