/**
 * REST und MCP der Bankzuordnung, Regeln, fehlenden Belege, des Saldo-Abgleichs, der Geldkonten und des Kassenbuchs:
 * Idempotency-Key Pflicht (Header, zugleich Schluessel des Dienstes), Wiederholung = Replay, ungueltig = 400, fremde Ids
 * und fremde Firma = 404, Lese-Schluessel = 403, Buchhaltung aus = 409 NOT_ENABLED, IBAN maskiert, keine Autobuchung ueber
 * die Schnittstelle, MCP liefert dieselben Ergebnisse. Reale Uhr (Idempotenz rechnet gegen die Datenbankzeit): Vorjahr.
 */
import { randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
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
import * as TxAccountingRoute from "@/app/api/v1/BankTransaction/[id]/accounting/route";
import * as AssignRoute from "@/app/api/v1/BankTransaction/[id]/assign/route";
import * as UndoRoute from "@/app/api/v1/BankTransaction/[id]/assign/[assignmentId]/undo/route";
import * as ReceiptRoute from "@/app/api/v1/BankTransaction/[id]/receipt/route";
import * as MissingRoute from "@/app/api/v1/Accounting/MissingReceipt/route";
import * as OwnRoute from "@/app/api/v1/Accounting/OwnReceipt/route";
import * as BalanceRoute from "@/app/api/v1/Accounting/BalanceCheck/route";
import * as MoneyRoute from "@/app/api/v1/Accounting/MoneyAccount/route";
import * as RuleRoute from "@/app/api/v1/Accounting/BankRule/route";
import * as RuleIdRoute from "@/app/api/v1/Accounting/BankRule/[id]/route";
import * as RuleArchiveRoute from "@/app/api/v1/Accounting/BankRule/[id]/archive/route";
import * as HitRoute from "@/app/api/v1/Accounting/BankRuleHit/route";
import * as CashRoute from "@/app/api/v1/Accounting/CashBook/route";
import * as EntriesRoute from "@/app/api/v1/Accounting/CashBook/[id]/entries/route";
import * as ReverseRoute from "@/app/api/v1/Accounting/CashBook/[id]/entries/[entryId]/reverse/route";
import * as CashReceiptRoute from "@/app/api/v1/Accounting/CashBook/[id]/entries/[entryId]/receipt/route";
import * as CashArchiveRoute from "@/app/api/v1/Accounting/CashBook/[id]/archive/route";
import * as CountRoute from "@/app/api/v1/Accounting/CashBook/[id]/count/route";
import * as PeriodRoute from "@/app/api/v1/Accounting/Period/route";
import * as StatusRoute from "@/app/api/v1/Accounting/Status/route";
import * as StatementRoute from "@/app/api/v1/BankStatement/route";
import { cashIdFor } from "@/domain/accounting/cash/entry";
import { mkIncoming } from "../helpers/accounting-incoming";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = new Date().getFullYear() - 1;
const REASON = "Falsch erfasst, bitte neu buchen";

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let off: BankAccountingOrg;
let token = "";
let readToken = "";
let otherToken = "";
let offToken = "";
let tmp = "";
const previous = { dir: process.env.ARCHIVE_DIR, validation: process.env.INCOMING_VALIDATION, secret: process.env.AUTH_SECRET };

interface Env {
  data?: Record<string, unknown>;
  error?: { code: string; message: string; reason?: string };
}
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Out = { status: number; body: Env & Record<string, unknown>; headers: Headers };

async function call(h: unknown, method: string, params: Record<string, string>, opts: { token?: string; key?: string | null; body?: unknown; query?: string } = {}): Promise<Out> {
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

const id = (x: string) => ({ id: x });
const day = (m: number, d: number) => `${YEAR}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const key = () => `k-${randomUUID()}`;
const catLine = (cents: number, categoryKey = "BUEROBEDARF") => ({ target: "CATEGORY", categoryKey, amountCents: cents });
const receipt = (gross: number, issue = day(3, 1), org = o) => mkIncoming(org.orgId, { issueDate: new Date(`${issue}T10:00:00.000Z`), grossCents: gross });

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bank-accounting-api-"));
  process.env.ARCHIVE_DIR = tmp;
  process.env.INCOMING_VALIDATION = "off";
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-secret-fuer-bank-schnittstellen-0123456";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Bank Api Haupt" });
  other = await mkBankAccountingOrg({ year: YEAR, name: "Bank Api Fremd" });
  off = await mkBankAccountingOrg({ year: YEAR, enabled: false, name: "Bank Api Aus" });
  orgStore.id = o.orgId;
  token = (await createApiKey(o.orgId, { name: "Bank-W", scopes: ["read", "write"] })).token;
  readToken = (await createApiKey(o.orgId, { name: "Bank-R", scopes: ["read"] })).token;
  otherToken = (await createApiKey(other.orgId, { name: "Bank-Fremd", scopes: ["read", "write"] })).token;
  offToken = (await createApiKey(off.orgId, { name: "Bank-Aus", scopes: ["read", "write"] })).token;
}, 120_000);

afterAll(async () => {
  if (previous.dir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = previous.dir;
  if (previous.validation === undefined) delete process.env.INCOMING_VALIDATION;
  else process.env.INCOMING_VALIDATION = previous.validation;
  if (previous.secret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previous.secret;
  await fsp.rm(tmp, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

beforeEach(() => resetRateLimits());

describe("Zuordnung eines Umsatzes (REST)", () => {
  let tx = "";
  let assignmentId = "";
  const assignKey = key();

  it("liest den Zuordnungsstand mit maskierter IBAN; fremde Firma und unbekannte Id -> 404", async () => {
    tx = await mkAccountingTx(o, { amountCents: 5950, day: day(3, 10), direction: "DBIT" });
    const r = await call(TxAccountingRoute.GET, "GET", id(tx), { key: null });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ objectName: "BankTransactionAccounting", enabled: true, restCents: 5950 });
    expect(r.body.data?.moneyAccount).toMatchObject({ number: o.bank });
    expect(JSON.stringify(r.body)).not.toContain(TEST_IBANS.A);
    expect(JSON.stringify(r.body)).not.toContain("Verwendungszweck");
    expect((await call(TxAccountingRoute.GET, "GET", id(tx), { key: null, token: otherToken })).status).toBe(404);
    expect((await call(TxAccountingRoute.GET, "GET", id("gibt-es-nicht"), { key: null })).status).toBe(404);
  });

  it("ohne Idempotency-Key -> 400, mit Lese-Schluessel -> 403, ungueltiger Rumpf -> 400, fremde Firma -> 404", async () => {
    const body = { expectedAllocatedCents: 0, assignments: [catLine(5950)] };
    const noKey = await call(AssignRoute.POST, "POST", id(tx), { key: null, body });
    expect(noKey.status).toBe(400);
    expect(JSON.stringify(noKey.body.error)).toContain("Idempotency-Key");
    expect((await call(AssignRoute.POST, "POST", id(tx), { body, token: readToken })).status).toBe(403);
    expect((await call(AssignRoute.POST, "POST", id(tx), { body: { expectedAllocatedCents: 0, assignments: [] } })).status).toBe(400);
    expect((await call(AssignRoute.POST, "POST", id(tx), { body: { expectedAllocatedCents: -1, assignments: [catLine(100)] } })).status).toBe(400);
    expect((await call(AssignRoute.POST, "POST", id(tx), { body: { ...body, idempotencyKey: "anderer-schluessel-1" }, key: key() })).status).toBe(400);
    expect((await call(AssignRoute.POST, "POST", id(tx), { body, token: otherToken })).status).toBe(404);
    expect((await call(AssignRoute.POST, "POST", id("gibt-es-nicht"), { body })).status).toBe(404);
    expect((await dbInternal.bankAssignment.count({ where: { transactionId: tx } }))).toBe(0);
  });

  it("ordnet zu; dieselbe Anfrage mit demselben Schluessel liefert den Replay und bucht nicht doppelt", async () => {
    const body = { expectedAllocatedCents: 0, assignments: [catLine(5950)], text: "Papier" };
    const first = await call(AssignRoute.POST, "POST", id(tx), { body, key: assignKey });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ objectName: "BankAssignment", replayed: false });
    expect(first.body.data?.transaction).toMatchObject({ status: "MATCHED", allocatedCents: 5950, restCents: 0, bookingDate: day(3, 10) });
    assignmentId = (first.body.data?.assignments as { id: string }[])[0]!.id;
    const again = await call(AssignRoute.POST, "POST", id(tx), { body, key: assignKey });
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body.data).toEqual(first.body.data);
    expect(await dbInternal.bankAssignment.count({ where: { transactionId: tx, kind: "ASSIGN" } })).toBe(1);
    const state = await call(TxAccountingRoute.GET, "GET", id(tx), { key: null });
    expect((state.body.data?.assignments as { id: string; undone: boolean }[])[0]).toMatchObject({ id: assignmentId, undone: false });
  });

  it("derselbe Schluessel mit anderem Inhalt -> 409 IDEMPOTENCY_MISMATCH", async () => {
    const r = await call(AssignRoute.POST, "POST", id(tx), { body: { expectedAllocatedCents: 0, assignments: [catLine(100)] }, key: assignKey });
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe("IDEMPOTENCY_MISMATCH");
  });

  it("zu viel zuordnen -> 409 mit fachlichem Code", async () => {
    const t2 = await mkAccountingTx(o, { amountCents: 1000, day: day(3, 11), direction: "DBIT" });
    const r = await call(AssignRoute.POST, "POST", id(t2), { body: { expectedAllocatedCents: 0, assignments: [catLine(2000)] } });
    expect(r.status).toBe(409);
    expect(r.body.error?.reason).toBe("BANK_OVERALLOCATION");
  });

  it("verknuepft einen Beleg: Betrag stimmt, fremde Zuordnung/Beleg -> 404, falscher Betrag -> 409", async () => {
    const inc = await receipt(5950);
    const k = key();
    const body = { assignmentId, incomingInvoiceId: inc };
    expect((await call(ReceiptRoute.POST, "POST", id(tx), { body, key: null })).status).toBe(400);
    expect((await call(ReceiptRoute.POST, "POST", id(tx), { body: { assignmentId: "x", incomingInvoiceId: inc } })).status).toBe(404);
    expect((await call(ReceiptRoute.POST, "POST", id(tx), { body: { assignmentId, incomingInvoiceId: "fremd" } })).status).toBe(404);
    expect((await call(ReceiptRoute.POST, "POST", id(tx), { body, token: otherToken })).status).toBe(404);
    const t3 = await mkAccountingTx(o, { amountCents: 1000, day: day(3, 12), direction: "DBIT" });
    // Zuordnung gehoert zu einem anderen Umsatz als in der URL -> 404
    expect((await call(ReceiptRoute.POST, "POST", id(t3), { body })).status).toBe(404);
    const wrong = await receipt(1234);
    const mismatch = await call(ReceiptRoute.POST, "POST", id(tx), { body: { assignmentId, incomingInvoiceId: wrong } });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error?.reason).toBe("RECEIPT_AMOUNT_MISMATCH");
    const ok = await call(ReceiptRoute.POST, "POST", id(tx), { body, key: k });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ objectName: "ReceiptLink", mode: "BANK", incomingInvoiceId: inc, replayed: false });
    expect((await call(ReceiptRoute.POST, "POST", id(tx), { body, key: k })).headers.get("Idempotent-Replayed")).toBe("true");
  });

  it("nimmt die Zuordnung zurueck: Gegenbuchung, Rest wieder offen; fremde/unbekannte Zuordnung -> 404", async () => {
    const k = key();
    const body = { reason: REASON };
    expect((await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body, key: null })).status).toBe(400);
    expect((await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body: { reason: "kurz" } })).status).toBe(400);
    expect((await call(UndoRoute.POST, "POST", { id: tx, assignmentId: "gibt-es-nicht" }, { body })).status).toBe(404);
    expect((await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body, token: otherToken })).status).toBe(404);
    const r = await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body, key: k });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ objectName: "BankAssignmentUndo", reversedAssignmentId: assignmentId, replayed: false });
    expect(r.body.data?.transaction).toMatchObject({ restCents: 5950, allocatedCents: 0 });
    expect(r.body.data?.reversalEntryId).toEqual(expect.any(String));
    expect((await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body, key: k })).headers.get("Idempotent-Replayed")).toBe("true");
    const again = await call(UndoRoute.POST, "POST", { id: tx, assignmentId }, { body });
    expect(again.status).toBe(409);
    expect(again.body.error?.reason).toBe("ASSIGNMENT_STATE");
  });

  it("Buchhaltung aus -> 409 NOT_ENABLED", async () => {
    const t = await mkAccountingTx(off, { amountCents: 1000, day: day(3, 13), direction: "DBIT" });
    const r = await call(AssignRoute.POST, "POST", id(t), { body: { expectedAllocatedCents: 0, assignments: [catLine(1000)] }, token: offToken });
    expect(r.status).toBe(409);
    expect(r.body.error?.reason).toBe("NOT_ENABLED");
  });
});

describe("Beleg fehlt, Eigenbeleg, Saldo-Abgleich, Geldkonten (REST)", () => {
  it("listet fehlende Belege mit Vorschlag; limit/cursor ungueltig -> 400; fremde Firma sieht sie nicht", async () => {
    const t = await mkAccountingTx(o, { amountCents: 7140, day: day(4, 2), direction: "DBIT" });
    const a = await call(AssignRoute.POST, "POST", id(t), { body: { expectedAllocatedCents: 0, assignments: [catLine(7140)] } });
    const aid = (a.body.data?.assignments as { id: string }[])[0]!.id;
    await receipt(7140, day(4, 1));
    const r = await call(MissingRoute.GET, "GET", {}, { key: null, query: "?limit=50" });
    expect(r.status).toBe(200);
    const rows = r.body.data?.rows as { id: string; source: string; transactionId: string; suggestions: unknown[] }[];
    const row = rows.find((x) => x.id === aid)!;
    expect(row).toMatchObject({ source: "BANK", transactionId: t });
    expect(row.suggestions.length).toBeGreaterThan(0);
    expect((await call(MissingRoute.GET, "GET", {}, { key: null, query: "?limit=0" })).status).toBe(400);
    expect((await call(MissingRoute.GET, "GET", {}, { key: null, query: "?limit=abc" })).status).toBe(400);
    expect((await call(MissingRoute.GET, "GET", {}, { key: null, query: "?cursor=kaputt" })).status).toBe(400);
    const fremd = await call(MissingRoute.GET, "GET", {}, { key: null, token: otherToken });
    expect((fremd.body.data?.rows as { id: string }[]).map((x) => x.id)).not.toContain(aid);
    const aus = await call(MissingRoute.GET, "GET", {}, { key: null, token: offToken });
    expect(aus.body.data).toMatchObject({ enabled: false, rows: [] });
  });

  it("legt einen Eigenbeleg an (Key Pflicht, Replay), ungueltig -> 400, Lese-Schluessel -> 403", async () => {
    const body = { date: day(4, 3), amountCents: 2380, payee: "Kiosk Muster", reason: "Quittung verloren, Kauf von Papier", categoryKey: "BUEROBEDARF" };
    expect((await call(OwnRoute.POST, "POST", {}, { body, key: null })).status).toBe(400);
    expect((await call(OwnRoute.POST, "POST", {}, { body, token: readToken })).status).toBe(403);
    expect((await call(OwnRoute.POST, "POST", {}, { body: { ...body, amountCents: 0 } })).status).toBe(400);
    expect((await call(OwnRoute.POST, "POST", {}, { body: { ...body, reason: "kurz" } })).status).toBe(400);
    const k = key();
    const r = await call(OwnRoute.POST, "POST", {}, { body, key: k });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ objectName: "OwnReceipt", replayed: false, link: { requested: false, linked: false } });
    const doc = await dbInternal.incomingInvoice.findFirst({ where: { id: r.body.data?.incomingInvoiceId as string, orgId: o.orgId }, select: { docType: true } });
    expect(doc?.docType).toBe("OWN_RECEIPT");
    const again = await call(OwnRoute.POST, "POST", {}, { body, key: k });
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body.data).toEqual(r.body.data);
    expect((await call(OwnRoute.POST, "POST", {}, { body, token: offToken })).status).toBe(409);
  });

  it("Saldo-Abgleich und Geldkonten: IBAN nur maskiert, Firmen getrennt", async () => {
    const b = await call(BalanceRoute.GET, "GET", {}, { key: null });
    expect(b.status).toBe(200);
    expect(b.body.data).toMatchObject({ objectName: "BalanceCheck" });
    const acc = (b.body.data?.accounts as { accountNumber: number; ibanMasked: string; status: string }[]).find((x) => x.accountNumber === o.bank)!;
    expect(acc.status).toBe("NO_STATEMENT");
    expect(acc.ibanMasked).not.toContain(TEST_IBANS.A);
    expect(JSON.stringify(b.body)).not.toContain(TEST_IBANS.A);
    const m = await call(MoneyRoute.GET, "GET", {}, { key: null });
    expect(m.status).toBe(200);
    expect(JSON.stringify(m.body)).not.toContain(TEST_IBANS.A);
    expect((m.body.data?.accounts as { number: number; ibanMasked: string | null }[]).find((x) => x.number === o.bank)?.ibanMasked).toEqual(expect.any(String));
    // fremde Firma: eigene Konten, nie die der Haupt-Firma
    const fm = await call(MoneyRoute.GET, "GET", {}, { key: null, token: otherToken });
    expect(fm.status).toBe(200);
    expect((await call(BalanceRoute.GET, "GET", {}, { key: null, token: "ungueltig" })).status).toBe(401);
  });
});

describe("Bankregeln (REST)", () => {
  let ruleId = "";
  const ruleKey = key();
  const ruleBody = { name: "Papier Muster", textContains: "Papier", categoryKey: "BUEROBEDARF", direction: "DBIT" };

  it("legt an: Key Pflicht, Autobuchung im Rumpf -> 400, Replay, ungueltig -> 400", async () => {
    expect((await call(RuleRoute.POST, "POST", {}, { body: ruleBody, key: null })).status).toBe(400);
    expect((await call(RuleRoute.POST, "POST", {}, { body: ruleBody, token: readToken })).status).toBe(403);
    expect((await call(RuleRoute.POST, "POST", {}, { body: { ...ruleBody, autoBook: true } })).status).toBe(400);
    expect((await call(RuleRoute.POST, "POST", {}, { body: { ...ruleBody, autoBookMaxCents: 5000 } })).status).toBe(400);
    expect((await call(RuleRoute.POST, "POST", {}, { body: { name: "ohne Bedingung", categoryKey: "BUEROBEDARF" } })).status).toBe(400);
    expect((await call(RuleRoute.POST, "POST", {}, { body: { ...ruleBody, counterpartyIban: "DE00" } })).status).toBe(400);
    const r = await call(RuleRoute.POST, "POST", {}, { body: ruleBody, key: ruleKey });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ objectName: "BankRule", name: "Papier Muster", autoBook: false, archived: false, replayed: false });
    ruleId = r.body.data?.id as string;
    const again = await call(RuleRoute.POST, "POST", {}, { body: ruleBody, key: ruleKey });
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body.data?.id).toBe(ruleId);
    expect(await dbInternal.bankRule.count({ where: { orgId: o.orgId, name: "Papier Muster" } })).toBe(1);
  });

  it("legt mit eigener IBAN an, liest maskiert", async () => {
    const r = await call(RuleRoute.POST, "POST", {}, { body: { name: "Konto A", accountIban: TEST_IBANS.A, categoryKey: "BUEROBEDARF" } });
    expect(r.status).toBe(201);
    expect(r.body.data?.accountIbanMasked).toEqual(expect.any(String));
    expect(JSON.stringify(r.body)).not.toContain(TEST_IBANS.A);
    const list = await call(RuleRoute.GET, "GET", {}, { key: null });
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(TEST_IBANS.A);
  });

  it("aendert per PATCH: Key Pflicht, Autobuchung -> 400, Replay, fremd -> 404", async () => {
    const k = key();
    const patch = { priority: 50, textContains: null, amountMinCents: 100 };
    expect((await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: patch, key: null })).status).toBe(400);
    expect((await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: { autoBook: true } })).status).toBe(400);
    expect((await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: { priority: 5000 } })).status).toBe(400);
    expect((await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: patch, token: otherToken })).status).toBe(404);
    expect((await call(RuleIdRoute.PATCH, "PATCH", id("gibt-es-nicht"), { body: patch })).status).toBe(404);
    expect((await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: patch, token: readToken })).status).toBe(403);
    const r = await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: patch, key: k });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ priority: 50, textContains: null, amountMinCents: 100, changed: true, replayed: false });
    const again = await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: patch, key: k });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ replayed: true, priority: 50 });
    const conflict = await call(RuleIdRoute.PATCH, "PATCH", id(ruleId), { body: { priority: 60 }, key: k });
    expect(conflict.status).toBe(409);
  });

  it("Trefferprotokoll: Filter, fremde Regel/Umsatz -> 404; archivieren", async () => {
    const hits = await call(HitRoute.GET, "GET", {}, { key: null, query: `?ruleId=${ruleId}` });
    expect(hits.status).toBe(200);
    expect(hits.body.data).toEqual([]);
    expect((await call(HitRoute.GET, "GET", {}, { key: null, query: `?ruleId=${ruleId}`, token: otherToken })).status).toBe(404);
    expect((await call(HitRoute.GET, "GET", {}, { key: null, query: "?transactionId=gibt-es-nicht" })).status).toBe(404);
    expect((await call(HitRoute.GET, "GET", {}, { key: null, query: "?limit=500" })).status).toBe(400);
    expect((await call(RuleArchiveRoute.POST, "POST", id(ruleId), { key: null })).status).toBe(400);
    expect((await call(RuleArchiveRoute.POST, "POST", id(ruleId), { token: otherToken })).status).toBe(404);
    const r = await call(RuleArchiveRoute.POST, "POST", id(ruleId), {});
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ archived: true, changed: true });
    const ids = async (q: string) => ((await call(RuleRoute.GET, "GET", {}, { key: null, query: q })).body.data as unknown as { id: string }[]).map((x) => x.id);
    expect(await ids("")).not.toContain(ruleId);
    expect(await ids("?includeArchived=true")).toContain(ruleId);
    expect((await call(RuleRoute.GET, "GET", {}, { key: null, query: "?includeArchived=vielleicht" })).status).toBe(400);
  });
});

describe("Kassenbuch (REST)", () => {
  let book = "";
  let entry = "";

  it("legt an (Key Pflicht, Lese-Schluessel 403, aus 409 NOT_ENABLED) und listet mit Bestand", async () => {
    expect((await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse A" }, key: null })).status).toBe(400);
    expect((await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse A" }, token: readToken })).status).toBe(403);
    expect((await call(CashRoute.POST, "POST", {}, { body: { name: "" } })).status).toBe(400);
    const aus = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Aus" }, token: offToken });
    expect(aus.status).toBe(409);
    expect(aus.body.error?.reason).toBe("NOT_ENABLED");
    const r = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse A" } });
    expect(r.status).toBe(201);
    book = r.body.data?.id as string;
    const list = await call(CashRoute.GET, "GET", {}, { key: null });
    expect((list.body.data as unknown as { id: string; balanceCents: number }[]).find((b) => b.id === book)).toMatchObject({ balanceCents: 0, archived: false });
    const fremd = await call(CashRoute.GET, "GET", {}, { key: null, token: otherToken });
    expect((fremd.body.data as unknown as { id: string }[]).map((b) => b.id)).not.toContain(book);
  });

  it("bucht Eintraege: Key Pflicht, Replay, Bestand nie negativ, fremd -> 404", async () => {
    const body = { date: day(5, 2), direction: "IN", amountCents: 100_000, categoryKey: "PRIVATEINLAGE", text: "Einlage Muster" };
    expect((await call(EntriesRoute.POST, "POST", id(book), { body, key: null })).status).toBe(400);
    expect((await call(EntriesRoute.POST, "POST", id(book), { body: { ...body, amountCents: 0 } })).status).toBe(400);
    expect((await call(EntriesRoute.POST, "POST", id(book), { body: { ...body, date: "2999-01-01" } })).status).toBe(409);
    expect((await call(EntriesRoute.POST, "POST", id(book), { body, token: otherToken })).status).toBe(404);
    expect((await call(EntriesRoute.POST, "POST", id("gibt-es-nicht"), { body })).status).toBe(404);
    const k = key();
    const r = await call(EntriesRoute.POST, "POST", id(book), { body, key: k });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ objectName: "CashEntry", seq: 1, direction: "IN", amountCents: 100_000, kind: "CATEGORY", replayed: false });
    entry = r.body.data?.id as string;
    const again = await call(EntriesRoute.POST, "POST", id(book), { body, key: k });
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    const neg = await call(EntriesRoute.POST, "POST", id(book), { body: { ...body, date: day(5, 3), direction: "OUT", amountCents: 200_000, categoryKey: "BUEROBEDARF", text: "zu viel" } });
    expect(neg.status).toBe(409);
    expect(neg.body.error?.reason).toBe("CASH_NEGATIVE");
  });

  it("liest die Monatsliste (Bestand, Hinweis); Monat ungueltig -> 400", async () => {
    const r = await call(EntriesRoute.GET, "GET", id(book), { key: null, query: `?year=${YEAR}&month=5` });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ objectName: "CashBookMonth", openingCents: 0, closingCents: 100_000, year: YEAR, month: 5 });
    const rows = r.body.data?.rows as { balanceCents: number; kind: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ balanceCents: 100_000, kind: "CATEGORY" });
    expect(r.body.data?.notice).toContain("Kein Kassensystem");
    expect((await call(EntriesRoute.GET, "GET", id(book), { key: null, query: "?month=13" })).status).toBe(400);
    expect((await call(EntriesRoute.GET, "GET", id(book), { key: null, query: `?year=${YEAR}&month=5`, token: otherToken })).status).toBe(404);
    expect((await call(EntriesRoute.GET, "GET", id(book), { key: null })).status).toBe(200);
  });

  it("Kassensturz: Differenz nur mit Kategorie; Replay; fremd -> 404", async () => {
    const body = { date: day(5, 4), countedCents: 99_000 };
    expect((await call(CountRoute.POST, "POST", id(book), { body, key: null })).status).toBe(400);
    const noCat = await call(CountRoute.POST, "POST", id(book), { body });
    expect(noCat.status).toBe(409);
    expect(noCat.body.error?.reason).toBe("CASH_DIFF_CATEGORY_REQUIRED");
    expect((await call(CountRoute.POST, "POST", id(book), { body, token: otherToken })).status).toBe(404);
    const k = key();
    const full = { ...body, differenceCategoryKey: "PRIVATENTNAHME", note: "Zaehlung Muster" };
    const r = await call(CountRoute.POST, "POST", id(book), { body: full, key: k });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ objectName: "CashCount", countedCents: 99_000, bookBalanceCents: 100_000, differenceCents: -1000, replayed: false });
    expect(r.body.data?.differenceEntryId).toEqual(expect.any(String));
    expect((await call(CountRoute.POST, "POST", id(book), { body: full, key: k })).headers.get("Idempotent-Replayed")).toBe("true");
    expect(await dbInternal.cashCount.count({ where: { cashBookId: book } })).toBe(1);
  });

  it("Kassenbuch anlegen ist idempotent (Dienst-Schluessel): Replay, anderer Inhalt -> 409, Format 8 bis 100", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1597, null);
    const k = key();
    const first = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Idem", accountNumber: acc }, key: k });
    expect(first.status).toBe(201);
    expect(first.body.data?.replayed).toBe(false);
    const again = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Idem", accountNumber: acc }, key: k });
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body.data?.id).toBe(first.body.data?.id);
    expect(await dbInternal.cashBook.count({ where: { orgId: o.orgId, name: "Kasse Idem" } })).toBe(1);
    expect((await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Idem Zwei", accountNumber: acc }, key: k })).status).toBe(409);
    // Der Dienst leitet die Kassenbuch-Id aus dem Schluessel ab (Replay im Dienst: MCP-Test)
    expect(first.body.data?.id).toBe(cashIdFor(o.orgId, "book", k));
    expect((await call(CashRoute.POST, "POST", {}, { body: { name: "Kurz Key" }, key: "kurz" })).status).toBe(400);
    expect((await call(RuleArchiveRoute.POST, "POST", id("x"), { key: "kurz" })).status).toBe(400);
  });

  it("archiviert ein Kassenbuch: Key Pflicht, Lese-Schluessel 403, fremd 404, Bestand != 0 -> CASH_NOT_EMPTY, leer -> changed, danach changed false", async () => {
    const created = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Archiv", accountNumber: await mkMoneyAccount(o.orgId, 1594, null) } });
    expect(created.status).toBe(201);
    const b = created.body.data?.id as string;
    const dep = await call(EntriesRoute.POST, "POST", id(b), { body: { date: day(5, 3), direction: "IN", amountCents: 5_000, categoryKey: "PRIVATEINLAGE", text: "Einlage Archiv" } });
    expect(dep.status).toBe(201);
    expect((await call(CashArchiveRoute.POST, "POST", id(b), { key: null })).status).toBe(400);
    expect((await call(CashArchiveRoute.POST, "POST", id(b), { token: readToken })).status).toBe(403);
    expect((await call(CashArchiveRoute.POST, "POST", id(b), { token: otherToken })).status).toBe(404);
    expect((await call(CashArchiveRoute.POST, "POST", id("gibt-es-nicht"), {})).status).toBe(404);
    expect((await call(CashArchiveRoute.POST, "POST", id(b), { key: "kurz" })).status).toBe(400);
    const full = await call(CashArchiveRoute.POST, "POST", id(b), {});
    expect(full.status).toBe(409);
    expect(full.body.error?.reason).toBe("CASH_NOT_EMPTY");
    const rev = await call(ReverseRoute.POST, "POST", { id: b, entryId: dep.body.data?.id as string }, { body: { reason: REASON } });
    expect(rev.status).toBe(200);
    const ok = await call(CashArchiveRoute.POST, "POST", id(b), {});
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ id: b, changed: true });
    expect((await call(CashArchiveRoute.POST, "POST", id(b), {})).body.data).toMatchObject({ changed: false });
    const list = await call(CashRoute.GET, "GET", {}, { key: null });
    expect((list.body.data as unknown as { id: string; archived: boolean }[]).find((x) => x.id === b)).toMatchObject({ archived: true });
  });

  it("verknuepft einen Beleg nachtraeglich an einen Kasseneintrag: Betrag, Containment, fremd -> 404, Replay", async () => {
    const accBook = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse Beleg", accountNumber: await mkMoneyAccount(o.orgId, 1596, null) } });
    const b = accBook.body.data?.id as string;
    await call(EntriesRoute.POST, "POST", id(b), { body: { date: day(7, 1), direction: "IN", amountCents: 50_000, categoryKey: "PRIVATEINLAGE", text: "Einlage" } });
    const out = await call(EntriesRoute.POST, "POST", id(b), { body: { date: day(7, 2), direction: "OUT", amountCents: 2380, categoryKey: "BUEROBEDARF", text: "Papier bar" } });
    const eid = out.body.data?.id as string;
    const inc = await receipt(2380, day(7, 1));
    const body = { incomingInvoiceId: inc };
    expect((await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body, key: null })).status).toBe(400);
    expect((await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body, token: otherToken })).status).toBe(404);
    expect((await call(CashReceiptRoute.POST, "POST", { id: book, entryId: eid }, { body })).status).toBe(404);
    expect((await call(CashReceiptRoute.POST, "POST", { id: b, entryId: "gibt-es-nicht" }, { body })).status).toBe(404);
    expect((await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body: { incomingInvoiceId: "fremd" } })).status).toBe(404);
    const wrong = await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body: { incomingInvoiceId: await receipt(999, day(7, 1)) } });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error?.reason).toBe("RECEIPT_AMOUNT_MISMATCH");
    const k = key();
    const ok = await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body, key: k });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ objectName: "ReceiptLink", mode: "CASH", incomingInvoiceId: inc });
    expect((await call(CashReceiptRoute.POST, "POST", { id: b, entryId: eid }, { body, key: k })).headers.get("Idempotent-Replayed")).toBe("true");
    // MCP: gleicher Beleg am selben Eintrag = Replay des Dienstes; fremde Ids -> Fehler
    const m = json(await tool("link_cash_receipt", { cashBookId: b, cashEntryId: eid, incomingInvoiceId: inc, idempotencyKey: key() }));
    expect(m).toMatchObject({ mode: "CASH", replayed: true });
    expect((await tool("link_cash_receipt", { cashBookId: book, cashEntryId: eid, incomingInvoiceId: inc, idempotencyKey: key() })).isError).toBe(true);
  });

  it("storniert: Key Pflicht, Eintrag muss zum Kassenbuch der URL gehoeren, Replay, doppelt -> 409", async () => {
    const sec = await call(CashRoute.POST, "POST", {}, { body: { name: "Kasse B", accountNumber: await mkMoneyAccount(o.orgId, 1599, null) } });
    expect(sec.status).toBe(201);
    const second = sec.body.data?.id as string;
    const body = { reason: REASON };
    expect((await call(ReverseRoute.POST, "POST", { id: book, entryId: entry }, { body, key: null })).status).toBe(400);
    expect((await call(ReverseRoute.POST, "POST", { id: book, entryId: entry }, { body: { reason: "kurz" } })).status).toBe(400);
    expect((await call(ReverseRoute.POST, "POST", { id: second, entryId: entry }, { body })).status).toBe(404);
    expect((await call(ReverseRoute.POST, "POST", { id: book, entryId: entry }, { body, token: otherToken })).status).toBe(404);
    expect((await call(ReverseRoute.POST, "POST", { id: book, entryId: "gibt-es-nicht" }, { body })).status).toBe(404);
    // Bestand nach dem Kassensturz 99.000: Storno der Einlage (100.000) wuerde ihn negativ machen
    const neg = await call(ReverseRoute.POST, "POST", { id: book, entryId: entry }, { body });
    expect(neg.status).toBe(409);
    expect(neg.body.error?.reason).toBe("CASH_NEGATIVE");
    // Einlage in der zweiten Kasse, dann Storno gelingt und wiederholt sich als Replay
    const e2 = await call(EntriesRoute.POST, "POST", id(second), { body: { date: day(5, 5), direction: "IN", amountCents: 5000, categoryKey: "PRIVATEINLAGE", text: "Einlage B" } });
    expect(e2.status).toBe(201);
    const eid = e2.body.data?.id as string;
    const k = key();
    const r = await call(ReverseRoute.POST, "POST", { id: second, entryId: eid }, { body, key: k });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ kind: "REVERSAL", direction: "OUT", amountCents: 5000 });
    expect((await call(ReverseRoute.POST, "POST", { id: second, entryId: eid }, { body, key: k })).headers.get("Idempotent-Replayed")).toBe("true");
    const dbl = await call(ReverseRoute.POST, "POST", { id: second, entryId: eid }, { body });
    expect(dbl.status).toBe(409);
  });
});

describe("Perioden, Status und Kontoauszug-Import (REST)", () => {
  it("Periode und Status tragen die neuen Hinweisfelder", async () => {
    const p = await call(PeriodRoute.GET, "GET", {}, { key: null, query: `?year=${YEAR}` });
    expect(p.status).toBe(200);
    const m3 = (p.body.data as unknown as { month: number; openBankTransactions: number; missingReceipts: number }[]).find((x) => x.month === 3)!;
    expect(m3.openBankTransactions).toEqual(expect.any(Number));
    expect(m3.missingReceipts).toEqual(expect.any(Number));
    const s = await call(StatusRoute.GET, "GET", {}, { key: null });
    expect(s.status).toBe(200);
    const t = s.body.data?.timeliness as Record<string, unknown>;
    expect(t).toMatchObject({ bankDays: expect.any(Number), openBankTransactions: { count: expect.any(Number) }, negativeCashDays: { count: expect.any(Number) } });
    expect(Array.isArray(t.cashNotCurrent)).toBe(true);
  });

  it("Import: mode ungueltig -> 400", async () => {
    const r = await call(StatementRoute.POST, "POST", {}, { body: { contentBase64: "AAAA", mode: "ANDERS" }, key: null });
    expect(r.status).toBe(400);
  });
});

describe("MCP", () => {
  const names = [
    "get_bank_transaction_accounting", "assign_bank_transaction", "undo_bank_assignment", "link_bank_receipt", "list_missing_receipts", "create_own_receipt",
    "get_balance_check", "list_money_accounts", "list_bank_rules", "create_bank_rule", "update_bank_rule", "archive_bank_rule", "list_bank_rule_hits",
    "list_cash_books", "create_cash_book", "archive_cash_book", "list_cash_entries", "add_cash_entry", "reverse_cash_entry", "count_cash",
  ];

  it("registriert alle Werkzeuge, aber keines fuer Autobuchung oder IBAN-Zuordnung", () => {
    for (const n of names) expect(registered()[n], n).toBeDefined();
    const all = Object.keys(registered());
    expect(all.filter((n) => /auto_?book|ledger_iban|set_.*iban/i.test(n))).toEqual([]);
  });

  it("Schreibwerkzeuge verlangen idempotencyKey (Validierungsfehler ohne)", async () => {
    const tx = await mkAccountingTx(o, { amountCents: 4000, day: day(6, 1), direction: "DBIT" });
    const bad = await tool("assign_bank_transaction", { transactionId: tx, expectedAllocatedCents: 0, assignments: [catLine(4000)] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("Validierung");
    for (const [n, args] of [
      ["create_bank_rule", { name: "x", categoryKey: "BUEROBEDARF", textContains: "ab" }],
      ["add_cash_entry", { cashBookId: "x", date: day(6, 1), direction: "IN", amountCents: 1, categoryKey: "PRIVATEINLAGE", text: "x" }],
      ["create_cash_book", { name: "ohne Schluessel" }],
      ["archive_bank_rule", { ruleId: "x" }],
      ["archive_cash_book", { cashBookId: "x" }],
      ["link_cash_receipt", { cashBookId: "x", cashEntryId: "y", incomingInvoiceId: "z" }],
      ["count_cash", { cashBookId: "x", date: day(6, 1), countedCents: 0 }],
      ["create_own_receipt", { date: day(6, 1), amountCents: 100, payee: "x", reason: "Grund fuer den Beleg", categoryKey: "BUEROBEDARF" }],
    ] as [string, Record<string, unknown>][]) {
      expect((await tool(n, args)).isError, n).toBe(true);
    }
  });

  it("Zuordnen, Lesen, Verknuepfen, Zuruecknehmen liefern dieselben Ergebnisse wie REST", async () => {
    const tx = await mkAccountingTx(o, { amountCents: 4760, day: day(6, 2), direction: "DBIT" });
    const rest = await call(TxAccountingRoute.GET, "GET", id(tx), { key: null });
    const mcp = json(await tool("get_bank_transaction_accounting", { transactionId: tx }));
    expect(mcp).toEqual(rest.body.data);
    const k = key();
    const args = { transactionId: tx, expectedAllocatedCents: 0, idempotencyKey: k, assignments: [catLine(4760)] };
    const a = json(await tool("assign_bank_transaction", args));
    expect(a).toMatchObject({ objectName: "BankAssignment", replayed: false });
    expect(json(await tool("assign_bank_transaction", args))).toMatchObject({ replayed: true });
    const aid = (a.assignments as { id: string }[])[0]!.id;
    const inc = await receipt(4760, day(6, 1));
    const link = json(await tool("link_bank_receipt", { transactionId: tx, assignmentId: aid, incomingInvoiceId: inc, idempotencyKey: key() }));
    expect(link).toMatchObject({ objectName: "ReceiptLink", mode: "BANK" });
    const missing = json(await tool("list_missing_receipts", { limit: 100 }));
    expect((missing.rows as { id: string }[]).map((r) => r.id)).not.toContain(aid);
    const undo = json(await tool("undo_bank_assignment", { transactionId: tx, assignmentId: aid, reason: REASON, idempotencyKey: key() }));
    expect(undo).toMatchObject({ objectName: "BankAssignmentUndo", reversedAssignmentId: aid });
    const bad = await tool("undo_bank_assignment", { transactionId: tx, assignmentId: aid, reason: "kurz", idempotencyKey: key() });
    expect(bad.isError).toBe(true);
  });

  it("fremde Ids -> Fehler ohne Inhalt; Lesewerkzeuge entsprechen REST", async () => {
    const foreignTx = await mkAccountingTx(other, { amountCents: 1000, day: day(6, 3), direction: "DBIT" });
    const r = await tool("get_bank_transaction_accounting", { transactionId: foreignTx });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("nicht gefunden");
    expect((await tool("assign_bank_transaction", { transactionId: foreignTx, expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [catLine(1000)] })).isError).toBe(true);
    expect(json(await tool("get_balance_check"))).toEqual((await call(BalanceRoute.GET, "GET", {}, { key: null })).body.data);
    expect(json(await tool("list_money_accounts"))).toEqual((await call(MoneyRoute.GET, "GET", {}, { key: null })).body.data);
    expect(text(await tool("list_money_accounts"))).not.toContain(TEST_IBANS.A);
  });

  it("Regeln: anlegen (Autobuchung wird nicht uebernommen), Replay, ändern, archivieren, Treffer, 404", async () => {
    const k = key();
    const a = json(await tool("create_bank_rule", { name: "MCP Regel", textContains: "Porto", categoryKey: "PORTO", idempotencyKey: k, autoBook: true }));
    expect(a).toMatchObject({ objectName: "BankRule", autoBook: false, replayed: false });
    expect(json(await tool("create_bank_rule", { name: "MCP Regel", textContains: "Porto", categoryKey: "PORTO", idempotencyKey: k }))).toMatchObject({ id: a.id, replayed: true });
    const u = json(await tool("update_bank_rule", { ruleId: a.id as string, priority: 20, idempotencyKey: key() }));
    expect(u).toMatchObject({ priority: 20, changed: true });
    expect((await tool("update_bank_rule", { ruleId: "gibt-es-nicht", priority: 20, idempotencyKey: key() })).isError).toBe(true);
    const list = json(await tool("list_bank_rules"));
    expect((list.items as { id: string }[]).map((r) => r.id)).toContain(a.id);
    expect(json(await tool("list_bank_rule_hits", { ruleId: a.id as string })).items).toEqual([]);
    expect((await tool("list_bank_rule_hits", { ruleId: "gibt-es-nicht" })).isError).toBe(true);
    expect(json(await tool("archive_bank_rule", { ruleId: a.id as string, idempotencyKey: key() }))).toMatchObject({ archived: true });
    const incl = json(await tool("list_bank_rules", { includeArchived: true }));
    expect((incl.items as { id: string }[]).map((r) => r.id)).toContain(a.id);
    expect((json(await tool("list_bank_rules")).items as { id: string }[]).map((r) => r.id)).not.toContain(a.id);
  });

  it("Kasse: anlegen, buchen, lesen, zaehlen, stornieren", async () => {
    const ck = key();
    const mk = { name: "Kasse MCP", accountNumber: await mkMoneyAccount(o.orgId, 1598, null), idempotencyKey: ck };
    const created = json(await tool("create_cash_book", mk));
    expect(created.replayed).toBe(false);
    expect(json(await tool("create_cash_book", mk))).toMatchObject({ id: created.id, replayed: true });
    expect((await tool("create_cash_book", { ...mk, name: "Kasse MCP Zwei" })).isError).toBe(true);
    const book = created.id as string;
    expect((json(await tool("list_cash_books")).items as { id: string }[]).map((b) => b.id)).toContain(book);
    const k = key();
    const args = { cashBookId: book, date: day(6, 4), direction: "IN", amountCents: 20_000, categoryKey: "PRIVATEINLAGE", text: "Einlage MCP", idempotencyKey: k };
    const e = json(await tool("add_cash_entry", args));
    expect(e).toMatchObject({ objectName: "CashEntry", seq: 1, replayed: false });
    expect(json(await tool("add_cash_entry", args))).toMatchObject({ replayed: true });
    const month = json(await tool("list_cash_entries", { cashBookId: book, year: YEAR, month: 6 }));
    expect(month).toMatchObject({ closingCents: 20_000 });
    const cnt = json(await tool("count_cash", { cashBookId: book, date: day(6, 5), countedCents: 20_000, idempotencyKey: key() }));
    expect(cnt).toMatchObject({ differenceCents: 0, differenceEntryId: null });
    const notEmpty = await tool("archive_cash_book", { cashBookId: book, idempotencyKey: key() });
    expect(notEmpty.isError).toBe(true);
    expect(text(notEmpty)).toContain("CASH_NOT_EMPTY");
    const rev = json(await tool("reverse_cash_entry", { cashBookId: book, cashEntryId: e.id as string, reason: REASON, idempotencyKey: key() }));
    expect(rev).toMatchObject({ kind: "REVERSAL" });
    expect((await tool("archive_cash_book", { cashBookId: "gibt-es-nicht", idempotencyKey: key() })).isError).toBe(true);
    expect(json(await tool("archive_cash_book", { cashBookId: book, idempotencyKey: key() }))).toMatchObject({ id: book, changed: true });
    expect(json(await tool("archive_cash_book", { cashBookId: book, idempotencyKey: key() }))).toMatchObject({ changed: false });
    expect((await tool("reverse_cash_entry", { cashBookId: "gibt-es-nicht", cashEntryId: e.id as string, reason: REASON, idempotencyKey: key() })).isError).toBe(true);
    expect((await tool("list_cash_entries", { cashBookId: "gibt-es-nicht" })).isError).toBe(true);
  });

  it("Eigenbeleg ueber MCP, Buchhaltung aus -> NOT_ENABLED", async () => {
    const own = json(await tool("create_own_receipt", { date: day(6, 6), amountCents: 1190, payee: "Kiosk MCP", reason: "Quittung verloren, Porto", categoryKey: "PORTO", idempotencyKey: key() }));
    expect(own).toMatchObject({ objectName: "OwnReceipt", replayed: false });
    orgStore.id = off.orgId;
    try {
      const r = await tool("create_cash_book", { name: "Kasse Aus", idempotencyKey: key() });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("NOT_ENABLED");
    } finally {
      orgStore.id = o.orgId;
    }
  });
});
