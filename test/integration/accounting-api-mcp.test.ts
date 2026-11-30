/**
 * REST und MCP der Buchhaltung (nur lesend): Status, Journal (Jahr/Monat/Herkunft, Cursor, Einzelabruf),
 * Konten, Kategorien, Buchungsaufgaben. Org-Scope, Validierung, keine Schreibmethoden. Testjahr 2431.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { createApiKey } from "@/domain/api-key/create";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { server } from "@/mcp/server";
import * as StatusRoute from "@/app/api/v1/Accounting/Status/route";
import * as JournalRoute from "@/app/api/v1/Accounting/JournalEntry/route";
import * as JournalIdRoute from "@/app/api/v1/Accounting/JournalEntry/[id]/route";
import * as AccountRoute from "@/app/api/v1/Accounting/LedgerAccount/route";
import * as CategoryRoute from "@/app/api/v1/Accounting/BookingCategory/route";
import * as TaskRoute from "@/app/api/v1/Accounting/PostingTask/route";
import { setupAccountingOrg } from "../helpers/accounting";

const YEAR = 2431;
const NOW = new Date(Date.UTC(YEAR, 5, 1, 8, 0, 0));
const D = (m: number, d: number) => berlinMidnight(YEAR, m, d);

let orgId = "";
let otherOrgId = "";
let token = "";
let otherToken = "";
const entryIds: string[] = [];

function req(url: string, t?: string): Request {
  const headers = new Headers();
  if (t) headers.set("authorization", `Bearer ${t}`);
  return new Request(url, { method: "GET", headers });
}
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = async <T = Record<string, unknown>>(res: Response): Promise<T> => (await res.json()) as T;
interface ListBody<T = Record<string, unknown>> {
  data: T[];
  total: number;
  limit: number;
  nextCursor?: string | null;
}
const U = "http://x/api/v1/Accounting";

function draft(originId: string, month: number, origin: JournalEntryDraft["origin"] = "INVOICE"): JournalEntryDraft {
  return {
    origin,
    originId,
    documentDate: D(month, 10),
    bookingDate: D(month, 10),
    text: `Beleg ${originId}`,
    lines: [
      { accountNumber: 1400, side: "D", amountCents: 11900, customerId: "kd-1" },
      { accountNumber: 8400, side: "C", amountCents: 10000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000 },
    ],
  };
}

async function book(org: string, d: JournalEntryDraft): Promise<string> {
  const r = await withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, org, d, { actor: "tester", now: NOW })));
  return r.id;
}

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}
interface RegisteredTool {
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
  inputSchema?: { safeParseAsync: (d: unknown) => Promise<{ success: true; data: unknown } | { success: false; error: { message: string } }> };
}
async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const tool = (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools[name];
  if (!tool) throw new Error(`MCP-Tool "${name}" ist nicht registriert.`);
  if (tool.inputSchema) {
    const parsed = await tool.inputSchema.safeParseAsync(args);
    if (!parsed.success) return { content: [{ type: "text", text: `Validierung fehlgeschlagen: ${parsed.error.message}` }], isError: true };
    return tool.handler(parsed.data as Record<string, unknown>);
  }
  return tool.handler(args);
}
const text = (r: ToolResult): string => r.content.map((c) => c.text).join("\n");

beforeAll(async () => {
  const org = await setupAccountingOrg({ year: YEAR, name: "Buchhaltung Api 2431" });
  const other = await setupAccountingOrg({ year: YEAR, name: "Buchhaltung Api Fremd 2431" });
  orgId = org.orgId;
  otherOrgId = other.orgId;
  orgStore.id = orgId;
  entryIds.push(await book(orgId, draft("inv-a", 3)));
  entryIds.push(await book(orgId, draft("inv-b", 3)));
  entryIds.push(await book(orgId, draft("inv-c", 4)));
  entryIds.push(await book(orgId, draft("pay-d", 4, "PAYMENT")));
  await book(otherOrgId, draft("inv-fremd", 3));
  await dbInternal.postingTask.createMany({
    data: [
      { orgId, origin: "INVOICE", originId: "inv-x", status: "BLOCKED", reasonCode: "UNKNOWN_ACCOUNT", reasonText: "Freitext Kunde Mustermann\n    at stack (file.ts:1:1)\n    at more", createdBy: "t" },
      { orgId, origin: "INVOICE", originId: "inv-m", status: "BLOCKED", reasonCode: "MISSING_MAPPING", reasonText: "Kontenzuordnung fehlt (REVENUE REGULAR|S|19)", createdBy: "t" },
      { orgId, origin: "PAYMENT", originId: "pay-s", status: "SKIPPED", reasonCode: "FOLDED_SKONTO", reasonText: "Skonto", createdBy: "t" },
      { orgId, origin: "PAYMENT", originId: "pay-y", status: "PENDING", createdBy: "t" },
      { orgId, origin: "INVOICE", originId: "inv-z", status: "POSTED", journalEntryId: entryIds[0], postedAt: NOW, createdBy: "t" },
      { orgId: otherOrgId, origin: "INVOICE", originId: "inv-f", status: "BLOCKED", reasonCode: "X", reasonText: "Geheim", createdBy: "t" },
    ],
  });
  token = (await createApiKey(orgId, { name: "Acc-Read", scopes: ["read"] })).token;
  otherToken = (await createApiKey(otherOrgId, { name: "Acc-Fremd", scopes: ["read"] })).token;
});

afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Zugriff und Methoden", () => {
  it("ohne Schluessel 401", async () => {
    for (const r of [StatusRoute, JournalRoute, AccountRoute, CategoryRoute, TaskRoute]) expect((await r.GET(req(`${U}/x`))).status).toBe(401);
    expect((await JournalIdRoute.GET(req(`${U}/JournalEntry/x`), idCtx("x"))).status).toBe(401);
  });
  it("nur GET: keine Schreibmethoden exportiert (405)", () => {
    for (const r of [StatusRoute, JournalRoute, JournalIdRoute, AccountRoute, CategoryRoute, TaskRoute]) {
      const mod = r as Record<string, unknown>;
      for (const m of ["POST", "PATCH", "PUT", "DELETE"]) expect(mod[m]).toBeUndefined();
      expect(typeof mod.GET).toBe("function");
    }
  });
});

describe("Status", () => {
  it("liefert Einrichtung, Jahre und Zaehler ohne Umgebungswerte", async () => {
    const res = await StatusRoute.GET(req(`${U}/Status`, token));
    expect(res.status).toBe(200);
    const raw = JSON.stringify(await res.clone().json());
    const { data } = await json<{ data: Record<string, unknown> }>(res);
    expect(data.setUp).toBe(true);
    expect(data.enabled).toBe(false);
    expect(data.chart).toBe("SKR03");
    expect(data.bookkeepingStart).toBe(`${YEAR}-01-01`);
    expect((data.years as { year: number; taxation: string }[]).map((y) => [y.year, y.taxation])).toContainEqual([YEAR, "SOLL"]);
    expect(data.tasks).toEqual({ PENDING: 1, POSTED: 1, BLOCKED: 2, SKIPPED: 1 });
    expect(raw).not.toMatch(/canEnable|ENABLE_LOCKED|ACCOUNTING_ENABLE|process\.env/);
  });
  it("MCP liefert dieselben Daten", async () => {
    const rest = (await json<{ data: unknown }>(await StatusRoute.GET(req(`${U}/Status`, token)))).data;
    expect(JSON.parse(text(await callTool("get_accounting_status")))).toEqual(rest);
  });
});

describe("Journal", () => {
  it("Liste neueste zuerst mit Zeilen und Herkunftsverweis", async () => {
    const res = await JournalRoute.GET(req(`${U}/JournalEntry?year=${YEAR}`, token));
    const body = await json<ListBody<{ originId: string; seq: number; lines: { side: string; amountCents: number; taxCode: string | null; vatKz: string | null }[]; totalCents: number }>>(res);
    expect(body.total).toBe(4);
    expect(body.data.map((e) => e.originId)).toEqual(["pay-d", "inv-c", "inv-b", "inv-a"]);
    expect(body.data[0].lines).toHaveLength(3);
    expect(body.data[0].totalCents).toBe(11900);
    expect(body.data[0].lines[2]).toMatchObject({ side: "C", amountCents: 1900, taxCode: "UST19", vatKz: "81" });
    expect(body.nextCursor).toBeNull();
  });
  it("Filter Monat und Herkunft", async () => {
    const march = await json<ListBody<{ originId: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry?year=${YEAR}&month=3`, token)));
    expect(march.data.map((e) => e.originId)).toEqual(["inv-b", "inv-a"]);
    expect(march.total).toBe(2);
    const pay = await json<ListBody<{ originId: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry?origin=PAYMENT`, token)));
    expect(pay.data.map((e) => e.originId)).toEqual(["pay-d"]);
  });
  it("Cursor-Seiten ohne Luecke und Doppel", async () => {
    const p1 = await json<ListBody<{ id: string; originId: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry?limit=3`, token)));
    expect(p1.data).toHaveLength(3);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await json<ListBody<{ id: string; originId: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry?limit=3&cursor=${p1.nextCursor}`, token)));
    expect(p2.data.map((e) => e.originId)).toEqual(["inv-a"]);
    expect(p2.nextCursor).toBeNull();
  });
  it("Validierung: Monat 13, Monat ohne Jahr, Herkunft, Limit, fremder Cursor -> 400", async () => {
    for (const q of ["year=2431&month=13", "month=3", "origin=NOPE", "limit=0", "limit=201", "year=1999"]) {
      expect((await JournalRoute.GET(req(`${U}/JournalEntry?${q}`, token))).status, q).toBe(400);
    }
    const foreign = await json<ListBody<{ id: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry`, otherToken)));
    const res = await JournalRoute.GET(req(`${U}/JournalEntry?cursor=${foreign.data[0].id}`, token));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain(foreign.data[0].id);
  });
  it("Einzelabruf; fremde und unbekannte Id -> 404", async () => {
    const ok = await JournalIdRoute.GET(req(`${U}/JournalEntry/${entryIds[0]}`, token), idCtx(entryIds[0]));
    expect(ok.status).toBe(200);
    expect((await json<{ data: { originId: string; number: string } }>(ok)).data).toMatchObject({ originId: "inv-a", number: `1/${YEAR}` });
    const foreign = await json<ListBody<{ id: string }>>(await JournalRoute.GET(req(`${U}/JournalEntry`, otherToken)));
    expect((await JournalIdRoute.GET(req(`${U}/JournalEntry/${foreign.data[0].id}`, token), idCtx(foreign.data[0].id))).status).toBe(404);
    expect((await JournalIdRoute.GET(req(`${U}/JournalEntry/gibtsnicht`, token), idCtx("gibtsnicht"))).status).toBe(404);
  });
  it("MCP liefert dieselben Daten wie REST und prueft gleich", async () => {
    const rest = await json<ListBody>(await JournalRoute.GET(req(`${U}/JournalEntry?year=${YEAR}&month=3`, token)));
    const mcp = JSON.parse(text(await callTool("list_journal_entries", { year: YEAR, month: 3 }))) as { items: unknown[]; total: number };
    expect(mcp.items).toEqual(rest.data);
    expect(mcp.total).toBe(rest.total);
    const bad = await callTool("list_journal_entries", { year: YEAR, month: 13 });
    expect(bad.isError).toBe(true);
    const noYear = await callTool("list_journal_entries", { month: 3 });
    expect(noYear.isError).toBe(true);
    const one = JSON.parse(text(await callTool("get_journal_entry", { id: entryIds[1] }))) as { originId: string };
    expect(one.originId).toBe("inv-b");
    expect((await callTool("get_journal_entry", { id: "gibtsnicht" })).isError).toBe(true);
  });
});

describe("Konten und Kategorien", () => {
  it("Konten nach Nummer, Filter Art, Archiv ausgeblendet, Cursor", async () => {
    await dbInternal.ledgerAccount.create({ data: { orgId, number: 4998, name: "Archiv-Konto", kind: "EXPENSE", archived: true }, select: { id: true } });
    const all = await json<ListBody<{ number: number; kind: string; archived: boolean }>>(await AccountRoute.GET(req(`${U}/LedgerAccount?limit=200`, token)));
    const numbers = all.data.map((a) => a.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(numbers).toContain(1400);
    expect(numbers).not.toContain(4998);
    const withArchived = await json<ListBody<{ number: number }>>(await AccountRoute.GET(req(`${U}/LedgerAccount?includeArchived=true&limit=200`, token)));
    expect(withArchived.data.map((a) => a.number)).toContain(4998);
    const money = await json<ListBody<{ kind: string }>>(await AccountRoute.GET(req(`${U}/LedgerAccount?kind=MONEY`, token)));
    expect(money.data.length).toBeGreaterThan(0);
    expect(money.data.every((a) => a.kind === "MONEY")).toBe(true);
    const p1 = await json<ListBody<{ number: number }>>(await AccountRoute.GET(req(`${U}/LedgerAccount?limit=2`, token)));
    const p2 = await json<ListBody<{ number: number }>>(await AccountRoute.GET(req(`${U}/LedgerAccount?limit=2&cursor=${p1.nextCursor}`, token)));
    expect(p2.data[0].number).toBeGreaterThan(p1.data[1].number);
    expect((await AccountRoute.GET(req(`${U}/LedgerAccount?kind=NOPE`, token))).status).toBe(400);
    expect((await AccountRoute.GET(req(`${U}/LedgerAccount?includeArchived=vielleicht`, token))).status).toBe(400);
  });
  it("Kategorien mit Kontonummer und Filter Richtung", async () => {
    const all = await json<ListBody<{ key: string; direction: string; accountNumber: number | null }>>(await CategoryRoute.GET(req(`${U}/BookingCategory?limit=200`, token)));
    expect(all.total).toBeGreaterThan(10);
    const income = await json<ListBody<{ direction: string }>>(await CategoryRoute.GET(req(`${U}/BookingCategory?direction=INCOME&limit=200`, token)));
    expect(income.data.length).toBeGreaterThan(0);
    expect(income.data.every((c) => c.direction === "INCOME")).toBe(true);
    expect((await CategoryRoute.GET(req(`${U}/BookingCategory?direction=NOPE`, token))).status).toBe(400);
  });
  it("MCP liefert dieselben Daten", async () => {
    const rest = await json<ListBody>(await AccountRoute.GET(req(`${U}/LedgerAccount?kind=REVENUE&limit=200`, token)));
    const mcp = JSON.parse(text(await callTool("list_ledger_accounts", { kind: "REVENUE", limit: 200 }))) as { items: unknown[] };
    expect(mcp.items).toEqual(rest.data);
    const restC = await json<ListBody>(await CategoryRoute.GET(req(`${U}/BookingCategory?direction=EXPENSE&limit=200`, token)));
    const mcpC = JSON.parse(text(await callTool("list_booking_categories", { direction: "EXPENSE", limit: 200 }))) as { items: unknown[] };
    expect(mcpC.items).toEqual(restC.data);
    expect((await callTool("list_ledger_accounts", { kind: "NOPE" })).isError).toBe(true);
  });
});

describe("Buchungsaufgaben", () => {
  it("Statusfilter BLOCKED mit festem Grundtext ohne Stacktrace, nur eigene Firma", async () => {
    const res = await TaskRoute.GET(req(`${U}/PostingTask?status=BLOCKED`, token));
    const body = await json<ListBody<{ originId: string; reasonCode: string; reasonText: string }>>(res);
    expect(body.total).toBe(2);
    // Grundtexte aus der Codeliste, die der Lauf tatsächlich schreibt.
    const byOrigin = new Map(body.data.map((t) => [t.originId, t]));
    expect(byOrigin.get("inv-x")).toMatchObject({ reasonCode: "UNKNOWN_ACCOUNT", reasonText: "Ein Konto der Buchung fehlt im Kontenplan oder ist archiviert" });
    expect(byOrigin.get("inv-m")).toMatchObject({ reasonCode: "MISSING_MAPPING", reasonText: "Kontenzuordnung fehlt" });
    const skipped = await json<ListBody<{ originId: string; reasonCode: string; reasonText: string }>>(await TaskRoute.GET(req(`${U}/PostingTask?status=SKIPPED`, token)));
    expect(skipped.data).toEqual([expect.objectContaining({ originId: "pay-s", reasonCode: "FOLDED_SKONTO", reasonText: "Skonto, gebucht mit der zugehörigen Zahlung" })]);
    expect(JSON.stringify(body)).not.toContain("Mustermann");
    expect(JSON.stringify(body)).not.toContain("stack");
    const other = await json<ListBody<{ originId: string }>>(await TaskRoute.GET(req(`${U}/PostingTask?status=BLOCKED`, otherToken)));
    expect(other.data.map((t) => t.originId)).toEqual(["inv-f"]);
    expect((other.data as unknown as { reasonText: string }[])[0].reasonText).toBe("Buchung nicht möglich");
  });
  it("alle, Herkunftsfilter, Validierung", async () => {
    const all = await json<ListBody>(await TaskRoute.GET(req(`${U}/PostingTask`, token)));
    expect(all.total).toBe(5);
    const pay = await json<ListBody<{ originId: string }>>(await TaskRoute.GET(req(`${U}/PostingTask?origin=PAYMENT`, token)));
    expect(pay.data.map((t) => t.originId).sort()).toEqual(["pay-s", "pay-y"]);
    expect((await TaskRoute.GET(req(`${U}/PostingTask?status=NOPE`, token))).status).toBe(400);
    expect((await TaskRoute.GET(req(`${U}/PostingTask?cursor=fremd`, token))).status).toBe(400);
  });
  it("MCP liefert dieselben Daten", async () => {
    const rest = await json<ListBody>(await TaskRoute.GET(req(`${U}/PostingTask?status=BLOCKED`, token)));
    const mcp = JSON.parse(text(await callTool("list_posting_tasks", { status: "BLOCKED" }))) as { items: unknown[]; total: number };
    expect(mcp.items).toEqual(rest.data);
    expect(mcp.total).toBe(2);
    expect((await callTool("list_posting_tasks", { status: "NOPE" })).isError).toBe(true);
  });
});
