/**
 * REST und MCP der schreibenden Buchhaltung: Kontierung (PUT/GET mit Vorschlag), Belegbuchung, Eingangszahlungen,
 * Handbuchung, Storno, Klaer-Aktionen, Perioden (lesen, schliessen; kein Wiederoeffnen). Idempotency-Key Pflicht,
 * Wiederholung = Replay, fremde Firma = 404, MCP liefert dieselben Ergebnisse. Testjahr: Vorjahr der realen Uhr (siehe unten).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { server } from "@/mcp/server";
import * as AllocationRoute from "@/app/api/v1/IncomingInvoice/[id]/allocation/route";
import * as FxRateRoute from "@/app/api/v1/IncomingInvoice/[id]/exchange-rate/route";
import * as BookingRoute from "@/app/api/v1/IncomingInvoice/[id]/booking/route";
import * as BookingReverseRoute from "@/app/api/v1/IncomingInvoice/[id]/booking/reverse/route";
import * as PaymentRoute from "@/app/api/v1/IncomingInvoice/[id]/payment/route";
import * as PaymentReverseRoute from "@/app/api/v1/IncomingInvoice/[id]/payment/[paymentId]/reverse/route";
import * as ManualRoute from "@/app/api/v1/Accounting/ManualEntry/route";
import * as JournalReverseRoute from "@/app/api/v1/Accounting/JournalEntry/[id]/reverse/route";
import * as PeriodRoute from "@/app/api/v1/Accounting/Period/route";
import * as PeriodCloseRoute from "@/app/api/v1/Accounting/Period/close/route";
import * as ClarificationRoute from "@/app/api/v1/Accounting/Clarification/route";
import * as RetryAllRoute from "@/app/api/v1/Accounting/PostingTask/retry/route";
import * as RetryRoute from "@/app/api/v1/Accounting/PostingTask/[id]/retry/route";
import * as ResolveRoute from "@/app/api/v1/Accounting/PostingTask/[id]/resolve/route";
import * as DismissRoute from "@/app/api/v1/Accounting/PostingTask/[id]/dismiss/route";
import * as IstRoute from "@/app/api/v1/Accounting/PostingTask/[id]/ist-credit/route";
import * as NextMonthRoute from "@/app/api/v1/Accounting/PostingTask/[id]/next-month/route";
import * as AccountGapRoute from "@/app/api/v1/Accounting/AccountGap/route";
import * as StatusRoute from "@/app/api/v1/Accounting/Status/route";
import { setupAccountingOrg } from "../helpers/accounting";
import { mkIncoming, systemAccount } from "../helpers/accounting-incoming";

// Reale Uhr (der Idempotenz-Ablauf rechnet gegen die Datenbankzeit): Vorjahr, damit alle Tage in der Vergangenheit liegen.
// Jede Firma ist neu, daher stoert die Jahreszahl keine globale Eindeutigkeit (Testjahr 2450 gilt fuer Belegnummern).
const YEAR = new Date().getFullYear() - 1;
const REASON = "Falsch erfasst, bitte neu buchen";
const LINES = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" }];

let orgId = "";
let otherOrgId = "";
let token = "";
let adminToken = "";
let otherToken = "";
let readToken = "";
let bank = 0;

interface Env {
  data?: Record<string, unknown>;
  error?: { code: string; message: string; reason?: string };
}
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function call(h: unknown, method: string, params: Record<string, string>, opts: { token?: string; key?: string | null; body?: unknown; query?: string } = {}): Promise<{ status: number; body: Env & Record<string, unknown>; headers: Headers }> {
  const headers = new Headers({ authorization: `Bearer ${opts.token ?? token}` });
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.key !== null) headers.set("idempotency-key", opts.key ?? randomUUID());
  const req = new Request(`http://x/api/v1/t${opts.query ?? ""}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  const res = await (h as Handler)(req, { params: Promise.resolve(params) });
  return { status: res.status, body: (await res.json()) as Env & Record<string, unknown>, headers: res.headers };
}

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
const json = (r: ToolResult): Record<string, unknown> => JSON.parse(r.content.map((c) => c.text).join("\n")) as Record<string, unknown>;
const text = (r: ToolResult): string => r.content.map((c) => c.text).join("\n");

async function newIncoming(org = orgId, gross = 11900): Promise<string> {
  return mkIncoming(org, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: gross });
}
const id = (x: string) => ({ id: x });

beforeAll(async () => {
  const org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Api" });
  const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Api Fremd" });
  orgId = org.orgId;
  otherOrgId = other.orgId;
  orgStore.id = orgId;
  bank = await systemAccount(orgId, "BANK");
  token = (await createApiKey(orgId, { name: "Acc-Write", scopes: ["read", "write"] })).token;
  adminToken = (await createApiKey(orgId, { name: "Acc-Admin", scopes: ["read", "write", "admin"] })).token;
  readToken = (await createApiKey(orgId, { name: "Acc-Read2", scopes: ["read"] })).token;
  otherToken = (await createApiKey(otherOrgId, { name: "Acc-Fremd-W", scopes: ["read", "write"] })).token;
});

afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Eingangsrechnung: Kontierung, Buchung, Zahlung (REST)", () => {
  let inc = "";
  let entryId = "";
  let payId = "";

  it("PUT speichert die Kontierung, GET liefert Zeilen, Vorschlag und Sperrgruende", async () => {
    inc = await newIncoming();
    const before = await call(AllocationRoute.GET, "GET", id(inc), { key: null });
    expect(before.status).toBe(200);
    expect(before.body.data?.blockers).toContain("ALLOCATION_MISSING");
    const put = await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: LINES }, key: null });
    expect(put.status).toBe(200);
    const alloc = put.body.data?.allocation as { lines: { netCents: number; taxCents: number }[] };
    expect(alloc.lines).toHaveLength(1);
    expect(alloc.lines[0]).toMatchObject({ netCents: 10000, taxCents: 1900 });
    expect(put.body.data?.blockers).toEqual([]);
    const get = await call(AllocationRoute.GET, "GET", id(inc), { key: null });
    expect((get.body.data?.allocation as { lines: unknown[] }).lines).toHaveLength(1);
    expect(Array.isArray(get.body.data?.suggestion)).toBe(true);
  });

  it("ungueltige Eingaben -> 400, schreibende Aufrufe mit Lese-Schluessel -> 403, fremde Firma -> 404", async () => {
    expect((await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: [] }, key: null })).status).toBe(400);
    expect((await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: [{ categoryKey: "X", netCents: -1, taxCode: "VST19" }] }, key: null })).status).toBe(400);
    expect((await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: LINES }, token: readToken, key: null })).status).toBe(403);
    expect((await call(AllocationRoute.GET, "GET", id(inc), { token: otherToken, key: null })).status).toBe(404);
    expect((await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: LINES }, token: otherToken, key: null })).status).toBe(404);
    expect((await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" }, token: otherToken })).status).toBe(404);
  });

  it("Buchen ohne Idempotency-Key -> 400, mit Schluessel gebucht, Wiederholung = Replay", async () => {
    const noKey = await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" }, key: null });
    expect(noKey.status).toBe(400);
    expect((await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "PAID" } })).status).toBe(400); // PAID ohne Geldkonto
    const key = randomUUID();
    const first = await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" }, key });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ objectName: "IncomingBooking", mode: "OPEN", totalCents: 11900 });
    // Gelernter Vorschlag eines weiteren Belegs mit demselben Lieferantennamen: Grund, kein Zahlweg; MCP gleich REST.
    const next = await newIncoming();
    const learned = await call(AllocationRoute.GET, "GET", id(next), { key: null });
    expect(learned.body.data).toMatchObject({ suggestionReason: "gleicher Name, bitte prüfen", suggestedPaymentMethod: null });
    expect(json(await tool("get_incoming_accounting", { id: next }))).toEqual(learned.body.data);
    entryId = String(first.body.data?.entryId);
    const again = await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" }, key });
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body.data).toEqual(first.body.data);
    // Neuer Schluessel, schon gebucht -> fachliche Ablehnung mit Code
    const dup = await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" } });
    expect(dup.status).toBe(409);
    expect(dup.body.error?.reason).toBe("INCOMING_BOOKED");
    expect(dup.body.error?.message).toBeTruthy();
  });

  it("Zahlung: Pflicht-Schluessel, Erfassung, Wiederholung, Teilzahlung, Liste", async () => {
    const body = { amountCents: 11900, paidAt: `${YEAR}-03-20`, moneyAccountNumber: bank };
    expect((await call(PaymentRoute.POST, "POST", id(inc), { body, key: null })).status).toBe(400);
    expect((await call(PaymentRoute.POST, "POST", id(inc), { body: { ...body, amountCents: 0 } })).status).toBe(400);
    const key = randomUUID();
    const idem = randomUUID();
    const paid = await call(PaymentRoute.POST, "POST", id(inc), { body: { ...body, idempotencyKey: idem }, key });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.data).toMatchObject({ objectName: "IncomingPaymentBooking", amountCents: 11900, openCents: 0, replayed: false });
    payId = String(paid.body.data?.paymentId);
    expect(payId).toBeTruthy();
    const replay = await call(PaymentRoute.POST, "POST", id(inc), { body: { ...body, idempotencyKey: idem }, key });
    expect(replay.headers.get("idempotent-replayed"), JSON.stringify(replay.body)).toBe("true");
    // Anderer Header-Schluessel, gleiche Zahlungs-Id und Daten -> Domaene meldet Wiederholung
    const viaBody = await call(PaymentRoute.POST, "POST", id(inc), { body: { ...body, idempotencyKey: idem } });
    expect(viaBody.status).toBe(200);
    expect(viaBody.body.data?.replayed).toBe(true);
    // Andere Daten mit derselben Zahlungs-Id -> Konflikt
    const conflict = await call(PaymentRoute.POST, "POST", id(inc), { body: { ...body, amountCents: 5000, idempotencyKey: idem } });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.reason).toBe("IDEMPOTENCY_CONFLICT");
    const list = await call(PaymentRoute.GET, "GET", id(inc), { key: null });
    expect(list.status).toBe(200);
    expect((list.body.data?.payments as { id: string; active: boolean }[]).map((p) => p.id)).toEqual([payId]);
    expect(list.body.data?.openCents).toBe(0);
  });

  it("Zahlungsstorno prueft Beleg UND Firma, Belegstorno erst ohne aktive Zahlung", async () => {
    const other = await newIncoming();
    const rev = { reason: REASON };
    // Zahlung gehoert zu einem anderen Beleg -> 404
    expect((await call(PaymentReverseRoute.POST, "POST", { id: other, paymentId: payId }, { body: rev })).status).toBe(404);
    // Fremde Firma -> 404
    expect((await call(PaymentReverseRoute.POST, "POST", { id: inc, paymentId: payId }, { body: rev, token: otherToken })).status).toBe(404);
    expect((await call(PaymentReverseRoute.POST, "POST", { id: inc, paymentId: payId }, { body: { reason: "kurz" } })).status).toBe(400);
    expect((await call(PaymentReverseRoute.POST, "POST", { id: inc, paymentId: payId }, { body: rev, key: null })).status).toBe(400);
    // Belegstorno bei aktiver Zahlung -> 409
    const blocked = await call(BookingReverseRoute.POST, "POST", id(inc), { body: rev });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error?.reason).toBe("PAYMENTS_EXIST");
    const ok = await call(PaymentReverseRoute.POST, "POST", { id: inc, paymentId: payId }, { body: rev });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ objectName: "JournalReversal", reversedPaymentId: payId });
    const bookingRev = await call(BookingReverseRoute.POST, "POST", id(inc), { body: rev });
    expect(bookingRev.status).toBe(200);
    expect(bookingRev.body.data?.reversalEntryId).toBeTruthy();
    expect(entryId).not.toBe("");
  });
});

describe("Handbuchung und Storno (REST)", () => {
  const base = { mode: "ACCOUNTS", date: `${YEAR}-03-15`, text: "Kontofuehrung", reason: "Gebuehr von Hand gebucht", amountCents: 500 };
  let manualId = "";
  let invoiceEntryId = "";

  it("Handbuchung: Pflicht-Schluessel, Validierung, Anlage, Replay", async () => {
    const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId, archived: false }, select: { number: true, kind: true }, orderBy: { number: "asc" } });
    const expense = accounts.find((a) => a.kind === "EXPENSE")!.number;
    const body = { ...base, debitAccount: expense, creditAccount: bank, idempotencyKey: `man-${randomUUID().slice(0, 12)}` };
    expect((await call(ManualRoute.POST, "POST", {}, { body, key: null })).status).toBe(400);
    expect((await call(ManualRoute.POST, "POST", {}, { body: { ...body, mode: "OTHER" } })).status).toBe(400);
    expect((await call(ManualRoute.POST, "POST", {}, { body: { ...body, idempotencyKey: "x" } })).status).toBe(400);
    expect((await call(ManualRoute.POST, "POST", {}, { body: { ...body, amountCents: 0 } })).status).toBe(400);
    const key = randomUUID();
    const first = await call(ManualRoute.POST, "POST", {}, { body, key });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ objectName: "ManualEntry", totalCents: 500, replayed: false });
    manualId = String(first.body.data?.id);
    const replay = await call(ManualRoute.POST, "POST", {}, { body, key });
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    // Gleicher Fachschluessel, anderer Header-Schluessel: Domaene meldet die vorhandene Buchung
    const viaDomain = await call(ManualRoute.POST, "POST", {}, { body });
    expect(viaDomain.body.data?.replayed).toBe(true);
    expect(viaDomain.body.data?.id).toBe(manualId);
    const conflict = await call(ManualRoute.POST, "POST", {}, { body: { ...body, amountCents: 700 } });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.reason).toBe("DUPLICATE_ORIGIN"); // gleicher Fachschluessel, anderer Inhalt
  });

  it("Storno der Handbuchung ok, Buchung aus einem Beleg -> 409, fremde Firma -> 404", async () => {
    const inc = await newIncoming();
    expect((await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: LINES }, key: null })).status).toBe(200);
    const booked = await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" } });
    invoiceEntryId = String(booked.body.data?.entryId);
    const refused = await call(JournalReverseRoute.POST, "POST", id(invoiceEntryId), { body: { reason: REASON } });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.reason).toBe("ORIGIN_NOT_REVERSIBLE");
    expect((await call(JournalReverseRoute.POST, "POST", id(manualId), { body: { reason: REASON }, token: otherToken })).status).toBe(404); // fremde Buchung
    expect((await call(JournalReverseRoute.POST, "POST", id(manualId), { body: { reason: "kurz" } })).status).toBe(400);
    expect((await call(JournalReverseRoute.POST, "POST", id(manualId), { body: { reason: REASON }, key: null })).status).toBe(400);
    const ok = await call(JournalReverseRoute.POST, "POST", id(manualId), { body: { reason: REASON } });
    expect(ok.status).toBe(200);
    expect(ok.body.data?.objectName).toBe("JournalReversal");
    const twice = await call(JournalReverseRoute.POST, "POST", id(manualId), { body: { reason: REASON } });
    expect(twice.status).toBe(409);
  });
});

describe("Perioden und Klaerung (REST)", () => {
  let taskId = "";

  it("Status traegt die Zeitnaehe", async () => {
    const r = await call(StatusRoute.GET, "GET", {}, { key: null });
    expect(r.status).toBe(200);
    expect(r.body.data?.timeliness).toMatchObject({ enabled: true, days: expect.any(Number) });
  });

  it("Perioden lesen, Schliessen mit offener Aufgabe -> 409, Klaeraktionen, danach Schliessen", async () => {
    const list = await call(PeriodRoute.GET, "GET", {}, { key: null, query: `?year=${YEAR}` });
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(12);
    expect((await call(PeriodRoute.GET, "GET", {}, { key: null, query: "?year=1999" })).status).toBe(400);
    expect((await call(PeriodRoute.GET, "GET", {}, { key: null })).status).toBe(400);

    const task = await dbInternal.postingTask.create({
      data: { orgId, origin: "INVOICE", originId: "unbekannt-rest", status: "BLOCKED", reasonCode: "UNKNOWN_ACCOUNT", reasonText: "Konto fehlt", createdBy: "t" },
      select: { id: true },
    });
    taskId = task.id;
    const closeBody = { year: YEAR, month: 1 };
    expect((await call(PeriodCloseRoute.POST, "POST", {}, { body: closeBody, key: null })).status).toBe(400);
    expect((await call(PeriodCloseRoute.POST, "POST", {}, { body: { year: YEAR, month: 13 } })).status).toBe(400);
    const open = await call(PeriodCloseRoute.POST, "POST", {}, { body: closeBody });
    expect(open.status).toBe(409);
    expect(open.body.error?.reason).toBe("PERIOD_OPEN_TASKS");
    expect((await call(PeriodCloseRoute.POST, "POST", {}, { body: { year: YEAR, month: 12 } })).status).toBe(409); // Monat nicht beendet

    const clar = await call(ClarificationRoute.GET, "GET", {}, { key: null });
    expect(clar.status).toBe(200);
    const items = clar.body.data as unknown as { id: string; reasonCode: string; reasonText: string; actions: string[] }[];
    const mine = items.find((i) => i.id === taskId)!;
    expect(mine.reasonCode).toBe("UNKNOWN_ACCOUNT");
    expect(mine.actions).toContain("RETRY");
    expect(clar.body.counts).toMatchObject({ total: expect.any(Number) });
    expect((await call(ClarificationRoute.GET, "GET", {}, { key: null, token: otherToken })).body.data).toEqual([]);

    // Klaer-Aktionen: Validierung, Zustand, Org-Grenze
    expect((await call(RetryRoute.POST, "POST", id(taskId), { key: null })).status).toBe(400);
    expect((await call(RetryAllRoute.POST, "POST", {}, { body: { ids: [taskId], reason: "UNKNOWN_ACCOUNT" } })).status).toBe(400);
    expect((await call(ResolveRoute.POST, "POST", id(taskId), { body: { reason: "kurz", lines: [] } })).status).toBe(400);
    expect((await call(DismissRoute.POST, "POST", id(taskId), { body: { reason: "kurz" } })).status).toBe(400);
    expect((await call(DismissRoute.POST, "POST", id(taskId), { body: { reason: REASON }, token: otherToken })).status).toBe(404);
    // Unbekannte oder fremde Ids -> 404 bei allen Task-Aktionen
    for (const route of [RetryRoute, ResolveRoute, DismissRoute, IstRoute, NextMonthRoute]) {
      expect((await call(route.POST, "POST", id("gibt-es-nicht"), { body: { reason: REASON, lines: [] } })).status).toBe(404);
      expect((await call(route.POST, "POST", id(taskId), { body: { reason: REASON, lines: [] }, token: otherToken })).status).toBe(404);
    }
    expect((await call(IstRoute.GET, "GET", id(taskId), { key: null, token: otherToken })).status).toBe(404);
    expect((await call(RetryAllRoute.POST, "POST", {}, { body: { ids: [taskId, "gibt-es-nicht"] } })).status).toBe(404);
    expect((await call(JournalReverseRoute.POST, "POST", id("gibt-es-nicht"), { body: { reason: REASON } })).status).toBe(404);
    expect((await call(NextMonthRoute.POST, "POST", id(taskId), {})).status).toBe(409);
    expect((await call(IstRoute.POST, "POST", id(taskId), {})).status).toBe(409);
    expect((await call(IstRoute.GET, "GET", id(taskId), { key: null })).status).toBe(409);
    expect((await call(IstRoute.POST, "POST", id(taskId), { body: { digest: "zz" } })).status).toBe(400);
    const retry = await call(RetryRoute.POST, "POST", id(taskId), {});
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ objectName: "PostingRetry" });

    // Aufgabe wieder blockieren und verwerfen, dann schliessen
    const account = { number: 99001, name: "Nachgetragenes Konto", kind: "EXPENSE" };
    expect((await call(AccountGapRoute.POST, "POST", {}, { body: account })).status).toBe(403);
    const gap = await call(AccountGapRoute.POST, "POST", {}, { body: account, token: adminToken });
    expect(gap.status).toBe(200);
    expect(gap.body.data).toMatchObject({ objectName: "AccountGap", number: 99001 });
    expect((await call(AccountGapRoute.POST, "POST", {}, { body: { number: 0, name: "" }, token: adminToken })).status).toBe(400);
    await dbInternal.postingTask.update({ where: { id: taskId }, data: { status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", reasonText: "Manuelle Klaerung" } });
    const dis = await call(DismissRoute.POST, "POST", id(taskId), { body: { reason: REASON } });
    expect(dis.status, JSON.stringify(dis.body)).toBe(200);
    expect(dis.body.data).toMatchObject({ objectName: "PostingDismissal", id: taskId });
    const closed = await call(PeriodCloseRoute.POST, "POST", {}, { body: closeBody });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({ objectName: "AccountingPeriodClose", year: YEAR, month: 1, status: "CLOSED" });
    const after = await call(PeriodRoute.GET, "GET", {}, { key: null, query: `?year=${YEAR}` });
    expect((after.body.data as unknown as { month: number; status: string }[])[0]).toMatchObject({ month: 1, status: "CLOSED" });
  });

  it("Buchhaltung eingerichtet, aber ausgeschaltet: Schliessen per REST -> 409 NOT_ENABLED, per MCP abgelehnt, nichts geschlossen", async () => {
    const off = await setupAccountingOrg({ year: YEAR, name: "Eingang Api Aus" });
    const offToken = (await createApiKey(off.orgId, { name: "Acc-Aus-W", scopes: ["read", "write"] })).token;
    const rest = await call(PeriodCloseRoute.POST, "POST", {}, { body: { year: YEAR, month: 1 }, token: offToken });
    expect(rest.status).toBe(409);
    expect(rest.body.error?.reason).toBe("NOT_ENABLED");
    orgStore.id = off.orgId;
    try {
      const r = await tool("close_accounting_period", { year: YEAR, month: 1 });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("NOT_ENABLED");
    } finally {
      orgStore.id = orgId;
    }
    expect(await dbInternal.accountingPeriod.count({ where: { orgId: off.orgId } })).toBe(0);
  });

  it("es gibt kein Wiederoeffnen und keine Uebergabe per REST oder MCP", async () => {
    const fs = await import("node:fs");
    const dir = "src/app/api/v1/Accounting/Period";
    expect(fs.readdirSync(dir).sort()).toEqual(["close", "route.ts"]);
    const names = Object.keys(registered());
    expect(names.filter((n) => /period/.test(n) && /reopen|hand/.test(n))).toEqual([]);
    expect(names.filter((n) => /^reopen_(accounting|period)|handover/.test(n))).toEqual([]);
    expect(Object.keys(PeriodCloseRoute).filter((k) => ["PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
    expect(Object.keys(PeriodRoute).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
  });
});

describe("MCP liefert dieselben Ergebnisse", () => {
  it("registriert genau die vorgesehenen Werkzeuge", () => {
    const expected = [
      "get_incoming_accounting", "save_incoming_allocation", "set_incoming_exchange_rate", "book_incoming_invoice", "reverse_incoming_booking", "record_incoming_payment",
      "reverse_incoming_payment", "create_manual_entry", "reverse_journal_entry", "list_accounting_periods", "close_accounting_period",
      "list_clarifications", "retry_posting_tasks", "add_missing_account", "resolve_posting_task", "confirm_ist_credit",
      "book_posting_task_next_month", "dismiss_posting_task",
    ];
    for (const n of expected) expect(registered()[n], n).toBeDefined();
  });

  it("Kontierung, Buchung, Zahlung, Storno wie bei REST; Eingaben validiert; fremde Beleg-Id nicht gefunden", async () => {
    const inc = await newIncoming();
    const rest = await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: LINES }, key: null });
    const saved = json(await tool("save_incoming_allocation", { id: inc, lines: LINES }));
    const strip = (v: Record<string, unknown>) => ({ ...v, allocation: { ...(v.allocation as Record<string, unknown>), updatedAt: null, updatedBy: null } });
    expect(strip(saved)).toEqual(strip(rest.body.data as Record<string, unknown>));
    expect(json(await tool("get_incoming_accounting", { id: inc }))).toEqual((await call(AllocationRoute.GET, "GET", id(inc), { key: null })).body.data);
    expect((await tool("save_incoming_allocation", { id: inc, lines: [] })).isError).toBe(true);
    expect((await tool("book_incoming_invoice", { id: inc, mode: "PAID" })).isError).toBe(true);
    const booked = json(await tool("book_incoming_invoice", { id: inc, mode: "OPEN" }));
    expect(booked).toMatchObject({ objectName: "IncomingBooking", totalCents: 11900 });
    const again = await tool("book_incoming_invoice", { id: inc, mode: "OPEN" });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain("INCOMING_BOOKED");

    const idem = randomUUID();
    expect((await tool("record_incoming_payment", { id: inc, amountCents: 5000, paidAt: `${YEAR}-03-21`, moneyAccountNumber: bank })).isError).toBe(true); // Schluessel Pflicht
    const pay = { id: inc, amountCents: 5000, paidAt: `${YEAR}-03-21`, moneyAccountNumber: bank, idempotencyKey: idem };
    const paid = json(await tool("record_incoming_payment", pay));
    expect(paid).toMatchObject({ openCents: 6900, replayed: false });
    const mcpPayId = String(paid.paymentId);
    expect(json(await tool("record_incoming_payment", pay))).toMatchObject({ paymentId: mcpPayId, replayed: true });
    expect((await tool("record_incoming_payment", { ...pay, amountCents: 4000 })).isError).toBe(true);
    expect(text(await tool("record_incoming_payment", { ...pay, amountCents: 4000 }))).toContain("IDEMPOTENCY_CONFLICT");
    // Zahlung gehoert nicht zu diesem Beleg
    const foreignInc = await newIncoming();
    expect(text(await tool("reverse_incoming_payment", { id: foreignInc, paymentId: mcpPayId, reason: REASON }))).toContain("Zahlung nicht gefunden");
    const rev = json(await tool("reverse_incoming_payment", { id: inc, paymentId: mcpPayId, reason: REASON }));
    expect(rev).toMatchObject({ objectName: "JournalReversal", reversedPaymentId: mcpPayId });
    expect(json(await tool("reverse_incoming_booking", { id: inc, reason: REASON }))).toMatchObject({ objectName: "JournalReversal" });
    expect(text(await tool("get_incoming_accounting", { id: "gibt-es-nicht" }))).toContain("nicht gefunden");
  });

  it("Fremdwährung: Kurs über REST und MCP, danach Beträge in Euro; fxSettled bei der Zahlung", async () => {
    const usd = () => mkIncoming(orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: 2000, currency: "USD" });
    const inc = await usd();
    const put = (body: unknown, extra = {}) => call(FxRateRoute.PUT, "PUT", id(inc), { body, key: null, ...extra });
    expect((await put({})).status).toBe(400); // kein Kurs fuer diesen Monat gespeichert, also kein Vorschlag
    expect((await put({ rate: "abc" })).status).toBe(400);
    expect((await put({ rate: "1.084" }, { token: otherToken })).status).toBe(404);
    const set = await put({ rate: "1.084" });
    expect(set.body.data).toMatchObject({ header: { currency: "EUR", grossCents: 1845 }, fx: { currency: "USD", grossCents: 2000, rateMicros: 1_084_000, source: "MANUAL" }, blockers: ["ALLOCATION_MISSING"] });
    const second = await usd();
    expect(json(await tool("set_incoming_exchange_rate", { id: second, rate: "1,0840" }))).toMatchObject({ header: { currency: "EUR", grossCents: 1845 } });
    expect(json(await tool("set_incoming_exchange_rate", { id: second, rate: null }))).toMatchObject({ header: { currency: "USD", grossCents: 2000 }, fx: null });
    await call(AllocationRoute.PUT, "PUT", id(inc), { body: { lines: [{ ...LINES[0], netCents: 1550, taxCents: 295 }] }, key: null });
    expect((await call(BookingRoute.POST, "POST", id(inc), { body: { mode: "OPEN" } })).status).toBe(200);
    expect((await put({ rate: "1.09" })).body.error?.reason).toBe("INCOMING_BOOKED");
    const pay = await call(PaymentRoute.POST, "POST", id(inc), { body: { amountCents: 1899, paidAt: `${YEAR}-03-21`, moneyAccountNumber: bank, fxSettled: true } });
    expect(pay.body.data).toMatchObject({ amountCents: 1899, fxDifferenceCents: -54, openCents: 0 });
  });

  it("Handbuchung, Storno, Perioden und Klaerung per MCP", async () => {
    const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId, archived: false, kind: "EXPENSE" }, select: { number: true }, orderBy: { number: "asc" }, take: 1 });
    const m = { mode: "ACCOUNTS", date: `${YEAR}-03-16`, text: "Gebuehr", reason: "Gebuehr von Hand gebucht", amountCents: 250, debitAccount: accounts[0].number, creditAccount: bank, idempotencyKey: `mcp-${randomUUID().slice(0, 12)}` };
    const first = json(await tool("create_manual_entry", m));
    expect(first).toMatchObject({ objectName: "ManualEntry", totalCents: 250, replayed: false });
    expect(json(await tool("create_manual_entry", m))).toMatchObject({ id: first.id, replayed: true });
    expect((await tool("create_manual_entry", { ...m, mode: "CATEGORY" })).isError).toBe(true);
    expect((await tool("create_manual_entry", { ...m, mode: "BOTH" })).isError).toBe(true);
    expect(json(await tool("reverse_journal_entry", { id: first.id, reason: REASON }))).toMatchObject({ objectName: "JournalReversal" });

    const periods = json(await tool("list_accounting_periods", { year: YEAR })).items as { month: number; status: string }[];
    expect(periods).toHaveLength(12);
    expect(periods[0]).toMatchObject({ month: 1, status: "CLOSED" });
    expect((await tool("list_accounting_periods", { year: 1900 })).isError).toBe(true);
    expect((await tool("close_accounting_period", { year: YEAR, month: 2 })).isError).toBeFalsy(); // Februar 2450 ist beendet, keine offenen Aufgaben
    expect(text(await tool("close_accounting_period", { year: YEAR, month: 12 }))).toContain("PERIOD_ORDER");

    const task = await dbInternal.postingTask.create({
      data: { orgId, origin: "INVOICE", originId: "unbekannt-mcp", status: "BLOCKED", reasonCode: "UNKNOWN_ACCOUNT", reasonText: "Konto fehlt", createdBy: "t" },
      select: { id: true },
    });
    const list = json(await tool("list_clarifications", {})) as { items: { id: string }[]; counts: { total: number } };
    expect(list.items.map((i) => i.id)).toContain(task.id);
    expect(json(await tool("retry_posting_tasks", { ids: [task.id] }))).toMatchObject({ objectName: "PostingRetry" });
    expect((await tool("retry_posting_tasks", { ids: [task.id], reason: "UNKNOWN_ACCOUNT" })).isError).toBe(true);
    expect(json(await tool("add_missing_account", { number: 99002, name: "Mcp Konto", kind: "EXPENSE" }))).toMatchObject({ objectName: "AccountGap", number: 99002 });
    expect((await tool("confirm_ist_credit", { id: task.id })).isError).toBe(true);
    expect(text(await tool("dismiss_posting_task", { id: "gibt-es-nicht", reason: REASON }))).toContain("nicht gefunden");
    expect(text(await tool("reverse_journal_entry", { id: "gibt-es-nicht", reason: REASON }))).toContain("nicht gefunden");
    expect((await tool("book_posting_task_next_month", { id: task.id })).isError).toBe(true);
    expect((await tool("resolve_posting_task", { id: task.id, reason: "kurz", lines: [] })).isError).toBe(true);
    await dbInternal.postingTask.update({ where: { id: task.id }, data: { status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" } });
    expect(json(await tool("dismiss_posting_task", { id: task.id, reason: REASON }))).toMatchObject({ objectName: "PostingDismissal" });
    expect(json(await tool("get_accounting_status"))).toHaveProperty("timeliness");
  });
});
