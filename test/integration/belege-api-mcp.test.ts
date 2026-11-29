/**
 * REST und MCP der Belegerfassung: Belegtyp (Annahme, Liste, Bearbeitung), Auslesen (LOCAL/AI), Ergebnisse mit Herkunft,
 * Status der KI-Auslesung ohne Geheimnisse, Idempotenz, Tageslimit. Testjahr 2419. Nie Netz (Transport per Mock).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtractionTransport, ExtractionTransportRequest } from "@/lib/extraction/types";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
const net: { calls: ExtractionTransportRequest[]; body: string } = vi.hoisted(() => ({ calls: [], body: "" }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "tester" }));
vi.mock("@/lib/extraction/transport", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/extraction/transport")>();
  const fake: ExtractionTransport = async (req) => {
    net.calls.push(req);
    return { status: 200, body: net.body };
  };
  return { ...orig, defaultExtractionTransport: () => fake };
});

import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { server } from "@/mcp/server";
import { GET as listGet, POST as receivePost } from "@/app/api/v1/IncomingInvoice/route";
import { GET as detailGet, PATCH as detailPatch } from "@/app/api/v1/IncomingInvoice/[id]/route";
import { POST as extractPost } from "@/app/api/v1/IncomingInvoice/[id]/extract/route";
import { GET as extractionGet } from "@/app/api/v1/IncomingInvoice/[id]/extraction/route";
import { GET as settingsGet } from "@/app/api/v1/ExtractionSettings/route";
import { POST as acceptPost } from "@/app/api/v1/InboundMail/[id]/accept/route";
import { makePdf, tinyPng } from "../helpers/belege-pdf";

const BASE = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8");
const GOOD_IBAN = "DE89370400440532013000";
const ENDPOINT = "https://api.dienst.example/v1";
const SECRET = "GEHEIMER-SCHLUESSEL-2419";
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64");

let tmp = "";
let prevDir: string | undefined;
let prevHosts: string | undefined;
let prevValidation: string | undefined;
let orgId = "";
let writeToken = "";
let readToken = "";
let seq = 0;

function aiBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: "modell-x",
    choices: [
      {
        message: {
          content: JSON.stringify({
            supplierName: "Muster Lieferant GmbH",
            supplierVatId: null,
            number: "KI-2419-1",
            issueDate: "2419-03-12",
            dueDate: null,
            currency: "EUR",
            grossCents: 11900,
            netCents: 10000,
            taxCents: 1900,
            taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }],
            iban: GOOD_IBAN,
            docType: "RECEIPT",
            ...over,
          }),
        },
      },
    ],
  });
}

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "belege-api-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = path.join(tmp, "archiv");
  prevHosts = process.env.EXTRACTION_HOSTS;
  process.env.EXTRACTION_HOSTS = "api.dienst.example";
  prevValidation = process.env.INCOMING_VALIDATION;
  process.env.INCOMING_VALIDATION = "off";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Belege Api 2419 GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg", vatId: "DE111111111" }, select: { id: true } })).id;
  orgStore.id = orgId;
  writeToken = (await createApiKey(orgId, { name: "Belege-Schreiber", scopes: ["write", "read"], expiresAt: null })).token;
  readToken = (await createApiKey(orgId, { name: "Belege-Leser", scopes: ["read"], expiresAt: null })).token;
});
afterAll(async () => {
  orgStore.id = null;
  const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  restore("ARCHIVE_DIR", prevDir);
  restore("EXTRACTION_HOSTS", prevHosts);
  restore("INCOMING_VALIDATION", prevValidation);
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  resetRateLimits();
  net.calls = [];
  net.body = aiBody();
  await dbInternal.extractionSettings.deleteMany({ where: { orgId } });
  await dbInternal.incomingExtraction.deleteMany({ where: { orgId } }); // Tageszaehler je Test neu
});

function req(url: string, token: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(init.headers ?? {}) };
  let body: string | undefined;
  if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers["content-type"] = "application/json";
  }
  return new Request(`http://x${url}`, { method: init.method ?? "GET", headers, body });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
interface Row {
  id: string;
  docType: string;
}
interface ExtractionRow {
  id: string;
  source: string;
  trigger?: string;
  suggestion: Record<string, string>;
}
interface Data extends Row {
  manual: unknown;
  extraction: ExtractionRow;
  extractions: ExtractionRow[];
  merged: { fields: Record<string, unknown>; ibanUnconfirmed: boolean };
}
interface Json {
  data?: Data;
  error?: { code: string; message: string; reason?: string };
}
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
const rowsOf = (j: Json): Row[] => j.data as unknown as Row[];

const receiveRest = async (bytes: Uint8Array, fileName: string, docType?: string): Promise<string> => {
  const res = await receivePost(req("/api/v1/IncomingInvoice", writeToken, { method: "POST", body: { contentBase64: b64(bytes), fileName, ...(docType ? { docType } : {}) } }));
  expect(res.status).toBe(201);
  return (await json(res)).data!.id;
};
const image = (): Buffer => Buffer.concat([tinyPng(), Buffer.from(`belege-api-${++seq}`)]);
const extract = (id: string, body: unknown, token = writeToken, headers?: Record<string, string>) =>
  extractPost(req(`/api/v1/IncomingInvoice/${id}/extract`, token, { method: "POST", body, ...(headers ? { headers } : {}) }), params(id));
const extraction = async (id: string) => json(await extractionGet(req(`/api/v1/IncomingInvoice/${id}/extraction`, readToken), params(id)));
async function enableAi(over: { dailyLimit?: number; apiKeyEnc?: string } = {}): Promise<void> {
  const data = { enabled: true, endpointUrl: ENDPOINT, model: "modell-x", dailyLimit: over.dailyLimit ?? 50, autoExtract: false, ...(over.apiKeyEnc ? { apiKeyEnc: over.apiKeyEnc } : {}) };
  await dbInternal.extractionSettings.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
}

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}
type Handler = (a: Record<string, unknown>) => Promise<ToolResult>;
const tools = () => (server as unknown as { _registeredTools: Record<string, { handler: Handler }> })._registeredTools;
const call = (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
  const tool = tools()[name];
  if (!tool) throw new Error(`MCP-Tool "${name}" ist nicht registriert.`);
  return tool.handler(args);
};
const parse = (r: ToolResult): Json => JSON.parse(r.content[0]!.text) as Json;

describe("Belegtyp ueber REST und MCP", () => {
  it("Annahme mit docType, Liste filtert, ungueltiger Typ 400", async () => {
    const a = await receiveRest(image(), "kassenbon.png", "RECEIPT");
    const b = await receiveRest(image(), "rechnung.png");
    const detail = await json(await detailGet(req(`/api/v1/IncomingInvoice/${a}`, readToken), params(a)));
    expect(detail.data!.docType).toBe("RECEIPT");
    const list = await json(await listGet(req("/api/v1/IncomingInvoice?docType=RECEIPT", readToken)));
    expect(rowsOf(list).map((r) => r.id)).toEqual([a]);
    expect(rowsOf(list)[0]!.docType).toBe("RECEIPT");
    const all = await json(await listGet(req("/api/v1/IncomingInvoice?docType=INVOICE", readToken)));
    expect(rowsOf(all).map((r) => r.id)).toContain(b);
    const bad = await receivePost(req("/api/v1/IncomingInvoice", writeToken, { method: "POST", body: { contentBase64: b64(image()), fileName: "x.png", docType: "RECHNUNG" } }));
    expect(bad.status).toBe(400);
    expect((await listGet(req("/api/v1/IncomingInvoice?docType=NIX", readToken))).status).toBe(400);
  });

  it("MCP: receive mit docType, Liste mit Filter, update mit docType", async () => {
    const r = parse(await call("receive_incoming_invoice", { contentBase64: b64(image()), fileName: "eigen.png", docType: "OWN_RECEIPT" }));
    const id = r.data === undefined ? (r as unknown as Row).id : r.data.id;
    const list = parse(await call("list_incoming_invoices", { docType: "OWN_RECEIPT" }));
    expect((list as unknown as { data: { id: string }[] }).data.map((x) => x.id)).toContain(id);
    const upd = parse(await call("update_incoming_invoice", { incomingInvoiceId: id, docType: "OTHER" }));
    expect((upd as unknown as { docType: string }).docType).toBe("OTHER");
    const bad = await call("receive_incoming_invoice", { contentBase64: b64(image()), fileName: "x.png", docType: "RECHNUNG" });
    expect(bad.isError).toBe(true);
  });

  it("PATCH docType + Kopfdaten mit extractionId schreibt den Vorschlagsvermerk ins ChangeLog", async () => {
    await enableAi();
    const id = await receiveRest(image(), "beleg.png");
    const ex = await json(await extract(id, { mode: "AI" }));
    expect(ex.data!.extraction.source).toBe("AI");
    const res = await detailPatch(
      req(`/api/v1/IncomingInvoice/${id}`, writeToken, {
        method: "PATCH",
        body: { docType: "RECEIPT", manual: { supplierName: "Muster Lieferant GmbH", number: "K-1", issueDate: "2419-03-12", grossCents: 11900, currency: "EUR" }, extractionId: ex.data!.extraction.id },
      }),
      params(id),
    );
    expect(res.status).toBe(200);
    expect((await json(res)).data!.docType).toBe("RECEIPT");
    const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity: "INCOMING_INVOICE", entityId: id }, orderBy: { id: "desc" }, select: { diffJson: true } });
    const diff = JSON.parse(String(row.diffJson)) as { suggestion?: { extractionId: string; source: string } };
    expect(diff.suggestion).toMatchObject({ extractionId: ex.data!.extraction.id, source: "AI" });
    const bad = await detailPatch(req(`/api/v1/IncomingInvoice/${id}`, writeToken, { method: "PATCH", body: { extractionId: "gibts-nicht", docType: "OTHER" } }), params(id));
    expect(bad.status).toBe(422);
    expect((await json(bad)).error?.reason).toBe("EXTRACTION_NOT_FOUND");
  });

  it("accept (REST und MCP) prueft docType wie die Domain", async () => {
    const bad = await acceptPost(req("/api/v1/InboundMail/gibts-nicht/accept", writeToken, { method: "POST", body: { docType: "RECHNUNG" } }), params("gibts-nicht"));
    expect(bad.status).toBe(400);
    const unknown = await acceptPost(req("/api/v1/InboundMail/gibts-nicht/accept", writeToken, { method: "POST", body: { docType: "RECEIPT" } }), params("gibts-nicht"));
    expect(unknown.status).toBe(404);
    const mcpBad = await call("accept_inbound_mail", { inboundMailId: "gibts-nicht", docType: "RECHNUNG" });
    expect(mcpBad.isError).toBe(true);
    const mcpUnknown = await call("accept_inbound_mail", { inboundMailId: "gibts-nicht", docType: "RECEIPT" });
    expect(mcpUnknown.isError).toBe(true);
    expect(mcpUnknown.content[0]!.text).not.toMatch(/Ungültige Eingabe/);
  });
});

describe("Auslesen ueber REST", () => {
  it("LOCAL auf PDF: 200 mit Zeile ohne Rohdaten; GET zeigt Herkunft je Feld", async () => {
    const pdf = await makePdf((doc) => {
      for (const l of ["Beispiel Dienste GmbH", "Rechnungsnummer: RE-2419-0042", "Rechnungsdatum: 12.03.2419", "Gesamtbetrag 1.190,00 EUR", `Seite ${++seq}`]) doc.text(l);
    });
    const id = await receiveRest(pdf, "beleg.pdf");
    const res = await extract(id, { mode: "LOCAL" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data!.extraction).toMatchObject({ source: "PDF_TEXT", trigger: "API" });
    expect(Object.keys(body.data!.extraction)).not.toContain("suggestionJson");
    expect(Object.keys(body.data!.extraction)).not.toContain("rawJson");
    const got = await extraction(id);
    expect(got.data!.extractions.length).toBeGreaterThanOrEqual(1);
    expect(got.data!.merged.fields.number).toMatchObject({ value: "RE-2419-0042", origin: "PDF_TEXT" });
  });

  it("KI aus: 409 NOT_ENABLED; Leser darf nicht auslesen", async () => {
    const id = await receiveRest(image(), "a.png");
    const res = await extract(id, { mode: "AI" });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toMatchObject({ code: "CONFLICT", reason: "NOT_ENABLED" });
    expect((await extract(id, { mode: "AI" }, readToken)).status).toBe(403);
    expect((await extract(id, { mode: "KAPUTT" })).status).toBe(400);
    expect(net.calls).toHaveLength(0);
  });

  it("E-Rechnung + KI: 409 E_INVOICE_AUTHORITATIVE ohne Aufruf", async () => {
    await enableAi();
    const id = await receiveRest(Buffer.from(BASE.replace("<cbc:ID>RE-2026-0001</cbc:ID>", "<cbc:ID>RE-2419-0001</cbc:ID>"), "utf8"), "e.xml");
    const res = await extract(id, { mode: "AI" });
    expect(res.status).toBe(409);
    expect((await json(res)).error?.reason).toBe("E_INVOICE_AUTHORITATIVE");
    expect(net.calls).toHaveLength(0);
  });

  it("KI: IBAN maskiert, Herkunft AI, Idempotency-Key zweimal = eine Zeile und ein Aufruf", async () => {
    await enableAi();
    const id = await receiveRest(image(), "a.png");
    const first = await extract(id, { mode: "AI" }, writeToken, { "idempotency-key": "k-2419-1" });
    expect(first.status).toBe(200);
    const again = await extract(id, { mode: "AI" }, writeToken, { "idempotency-key": "k-2419-1" });
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await json(again)).data!.extraction.id).toBe((await json(first)).data!.extraction.id);
    expect(net.calls).toHaveLength(1);
    expect(await dbInternal.incomingExtraction.count({ where: { orgId, incomingInvoiceId: id, source: "AI" } })).toBe(1);
    const got = await extraction(id);
    const text = JSON.stringify(got);
    expect(text).not.toContain(GOOD_IBAN);
    expect(got.data!.merged.fields.iban).toMatchObject({ value: "DE89 **** 3000", origin: "AI" });
    expect(got.data!.merged.ibanUnconfirmed).toBe(true);
    expect(got.data!.extractions[0].suggestion.iban).toBe("DE89 **** 3000");
    const detail = await json(await detailGet(req(`/api/v1/IncomingInvoice/${id}`, readToken), params(id)));
    expect(detail.data!.manual).toBeNull(); // Auslesen aendert nichts
  });

  it("Tageslimit: 429 LIMIT_REACHED", async () => {
    await enableAi({ dailyLimit: 1 });
    const a = await receiveRest(image(), "a.png");
    const b = await receiveRest(image(), "b.png");
    expect((await extract(a, { mode: "AI" })).status).toBe(200);
    const res = await extract(b, { mode: "AI" });
    expect(res.status).toBe(429);
    expect((await json(res)).error).toMatchObject({ code: "RATE_LIMITED", reason: "LIMIT_REACHED" });
  });
});

describe("Auslesen ueber MCP", () => {
  it("extract/get/status mit denselben Fehlern und Ergebnissen", async () => {
    const id = await receiveRest(image(), "m.png");
    const off = await call("extract_incoming_invoice", { incomingInvoiceId: id, mode: "AI" });
    expect(off.isError).toBe(true);
    expect(off.content[0]!.text).toContain("NOT_ENABLED");
    await enableAi({ dailyLimit: 1 });
    const ok = parse(await call("extract_incoming_invoice", { incomingInvoiceId: id, mode: "AI" })) as unknown as { extraction: { source: string; trigger: string } };
    expect(ok.extraction).toMatchObject({ source: "AI", trigger: "MCP" });
    const row = await dbInternal.incomingExtraction.findFirstOrThrow({ where: { orgId, incomingInvoiceId: id }, select: { createdBy: true } });
    expect(row.createdBy).toBe("mcp");
    const limit = await call("extract_incoming_invoice", { incomingInvoiceId: id, mode: "AI" });
    expect(limit.isError).toBe(true);
    expect(limit.content[0]!.text).toContain("LIMIT_REACHED");
    const got = parse(await call("get_incoming_extraction", { incomingInvoiceId: id })) as unknown as { merged: { fields: { iban: { value: string } } } };
    expect(got.merged.fields.iban.value).toBe("DE89 **** 3000");
    const st = parse(await call("get_extraction_status")) as unknown as { enabled: boolean; usedToday: number; endpointHost: string };
    expect(st).toMatchObject({ enabled: true, usedToday: 1, endpointHost: "api.dienst.example" });
    expect((await call("extract_incoming_invoice", { incomingInvoiceId: id, mode: "KAPUTT" })).isError).toBe(true);
    expect((await call("get_incoming_extraction", { incomingInvoiceId: "gibts-nicht" })).isError).toBe(true);
  });
});

describe("ExtractionSettings (nur Status)", () => {
  it("ohne Schluessel und volle Adresse, kein Schreibweg", async () => {
    await enableAi({ apiKeyEnc: SECRET });
    const res = await settingsGet(req("/api/v1/ExtractionSettings", readToken));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await json(res));
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("endpointUrl");
    expect(text).not.toContain(ENDPOINT);
    expect(text).not.toContain("/v1");
    const data = JSON.parse(text).data as Record<string, unknown>;
    expect(data).toMatchObject({ enabled: true, keySet: true, endpointHost: "api.dienst.example", dailyLimit: 50 });
    const st = parse(await call("get_extraction_status"));
    expect(JSON.stringify(st)).not.toContain(SECRET);
    expect(JSON.stringify(st)).not.toContain(ENDPOINT);
    const mod = (await import("@/app/api/v1/ExtractionSettings/route")) as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
    expect(Object.keys(tools()).filter((n) => /extraction_settings|save_extraction|enable_extraction/.test(n))).toEqual([]);
  });
});
