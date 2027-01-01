/** Verfahrensdokumentation mit Datenbank und Archiv: speichern, freigeben, abrufen, Stand, Mandantentrennung, Geheimnisse. */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: org.a }) }));
const org = vi.hoisted(() => ({ a: "", b: "" }));

import { GET as StatusV1 } from "@/app/api/v1/ProcedureDocumentation/route";
import { GET as PdfV1 } from "@/app/api/v1/ProcedureDocumentation/[version]/pdf/route";
import { GET as Preview } from "@/app/api/settings/procedure-doc/preview/route";
import { createApiKey } from "@/domain/api-key/create";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { listProcedureDocFiles } from "@/domain/procedure-doc/files";
import { procedureDocStatus } from "@/domain/procedure-doc/status";
import { approveProcedureDoc, lastDay, listVersions, loadDraft, previewProcedureDoc, saveAnswers } from "@/domain/procedure-doc/store";
import { ProcedureDocFileError, readVersionFile } from "@/domain/procedure-doc/files";
import { sha256Hex } from "@/lib/archive/storage";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { server } from "@/mcp/server";
import { parsePdf } from "../helpers/pdf-theme";

const IBAN = "DE89370400440532013000";
const SECRETS = ["postfach-geheim-wort", "geheimes-postfach@example.org", "Kunde Ganzgeheim", IBAN, "DE89 3704 0044 0532 0130 00"];
const DAY1 = new Date("2026-06-01T10:00:00Z");
const DAY2 = new Date("2026-07-10T10:00:00Z");
const form = (version: number, over: object = {}) => ({ version, name: "Erika Beispiel", validFrom: "2026-06-01", reason: "Erste Fassung", confirmed: true as const, ...over });
let dir: string;
const before = process.env.ARCHIVE_DIR;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "verfahren-"));
  process.env.ARCHIVE_DIR = dir;
  process.env.AUTH_SECRET ??= "test-auth-secret-mindestens-16-zeichen";
  for (const key of ["a", "b"] as const) {
    org[key] = (await dbInternal.organization.create({ data: { legalName: `Verfahren ${key} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Musterstadt" } })).id;
    await ensureOrgMasterdata(dbInternal, org[key]);
  }
  await dbInternal.customer.create({ data: { orgId: org.a, name: "Kunde Ganzgeheim", addressLine1: "Weg 2", postalCode: "12345", city: "Musterstadt" } });
  await dbInternal.ledgerAccount.create({ data: { orgId: org.a, number: 1299, name: "Testbank", kind: "MONEY", iban: IBAN } });
  await dbInternal.inboundMailboxSettings.create({ data: { orgId: org.a, host: "imap.example.org", username: "geheimes-postfach@example.org", passwordEnc: "postfach-geheim-wort", enabled: true } });
});
afterAll(async () => {
  if (before === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = before;
  await rm(dir, { recursive: true, force: true });
});

describe("Verfahrensdokumentation", () => {
  it("beginnt leer und gibt ohne beantwortete Fragen nichts frei", async () => {
    expect(await procedureDocStatus(org.a, DAY1)).toMatchObject({ state: "none", version: null, approvedAt: null, changes: [] });
    await expect(approveProcedureDoc(org.a, form(1), "u1", DAY1)).rejects.toThrow("Beantworte zuerst die Fragen");
    expect(await listProcedureDocFiles(org.a)).toEqual([]);
  });

  it("speichert schrittweise, behält andere Antworten und lehnt Unbekanntes ab", async () => {
    await saveAnswers(org.a, { business: "Elektro", scan: "ALL" }, "u1");
    await saveAnswers(org.a, { scan: "NO", staff: null }, "u1");
    expect((await loadDraft(org.a))!.answers).toEqual({ business: "Elektro", scan: "NO", staff: null });
    await expect(saveAnswers(org.a, { scan: "QUATSCH" }, "u1")).rejects.toThrow();
    expect((await procedureDocStatus(org.a, DAY1)).state).toBe("draft");
    expect(await loadDraft(org.b)).toBeNull();
  });

  it("legt die Fassung einmalig ab, mit Prüfsumme und Eintrag in der gültigen Kette", async () => {
    const r = await approveProcedureDoc(org.a, form(1), "u1", DAY1);
    const bytes = await readVersionFile(org.a, 1);
    expect(sha256Hex(bytes)).toBe(r.sha256);
    const log = await dbInternal.changeLog.findMany({ where: { orgId: org.a, entity: "PROCEDURE_DOC" } });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "APPROVE", actor: "u1" });
    expect(log[0]!.diffJson).toContain(r.sha256);
    expect((await verifyOrgChain(org.a, "TEST" as never)).valid).toBe(true);
    expect(await procedureDocStatus(org.a, DAY1)).toMatchObject({ state: "approved", version: 1, changes: [] });
  });

  it("legt bei doppeltem Klick keine zweite Fassung an", async () => {
    await expect(approveProcedureDoc(org.a, form(1), "u1", DAY1)).rejects.toThrow("gerade schon freigegeben");
    expect(await listVersions(org.a)).toHaveLength(1);
  });

  it("prüft „Gültig ab“ gegen heute und die letzte Fassung", async () => {
    await expect(approveProcedureDoc(org.a, form(2, { validFrom: "2026-07-11" }), "u1", DAY2)).rejects.toThrow("Zukunft");
    await expect(approveProcedureDoc(org.a, form(2, { validFrom: "2026-05-31" }), "u1", DAY2)).rejects.toThrow("01.06.2026");
  });

  it("meldet Änderungen und hält sie in der nächsten Fassung fest; die alte bleibt unverändert", async () => {
    const first = await readVersionFile(org.a, 1);
    await dbInternal.organization.update({ where: { id: org.a }, data: { addressLine1: "Neuer Weg 7" } });
    await saveAnswers(org.a, { scan: "ALL" }, "u1");
    const s = await procedureDocStatus(org.a, DAY2);
    expect(s.state).toBe("outdated");
    expect(s.changes.some((c) => c.startsWith("Anschrift: vorher Weg 1") && c.includes("Neuer Weg 7"))).toBe(true);
    await approveProcedureDoc(org.a, form(2, { validFrom: "2026-07-01", reason: "Umzug" }), "u1", DAY2);
    const [v2, v1] = await listVersions(org.a);
    expect(v2).toMatchObject({ version: 2, validUntil: null, changes: s.changes });
    expect(berlinDateKey(v1!.validUntil!)).toBe("2026-06-30");
    expect((await readVersionFile(org.a, 1)).equals(first)).toBe(true);
    const { text } = await parsePdf(await readVersionFile(org.a, 2));
    expect(text).toContain("30.06.2026");
    expect(text).toContain("Umzug");
    expect((await procedureDocStatus(org.a, DAY2)).state).toBe("approved");
  });

  it("nennt weder Zugangsdaten, Postfachadresse, volle IBAN noch Kunden", async () => {
    const { text } = await parsePdf(await readVersionFile(org.a, 2));
    const html = (await previewProcedureDoc(org.a, "html", DAY2)).toString("utf8");
    const row = await dbInternal.procedureDocVersion.findFirstOrThrow({ where: { orgId: org.a, version: 2 } });
    expect(html).toContain("Testbank");
    for (const s of SECRETS) for (const [where, t] of [["PDF", text], ["Word", html], ["Momentaufnahme", row.factsJson], ["Änderungen", row.changesJson]] as const) expect(t.includes(s), `${s} in ${where}`).toBe(false);
  });

  it("liefert die Dateien für die Prüfung, älteste zuerst, nur der eigenen Firma", async () => {
    const files = await listProcedureDocFiles(org.a);
    expect(files.map((f) => [f.version, f.fileName])).toEqual([[1, "verfahrensdokumentation-fassung-1.pdf"], [2, "verfahrensdokumentation-fassung-2.pdf"]]);
    expect((await files[1]!.read()).subarray(0, 5).toString()).toBe("%PDF-");
    expect(await listProcedureDocFiles(org.b)).toEqual([]);
    await expect(readVersionFile(org.b, 1)).rejects.toThrow("gibt es nicht");
  });

  it("liefert Stand und Datei über API und MCP, die Datei nur mit admin", async () => {
    const token = async (orgId: string, scopes: ("read" | "admin")[]) => (await createApiKey(orgId, { name: "T", scopes })).token;
    const req = (t: string) => new Request("http://x/api/v1/ProcedureDocumentation", { headers: { authorization: `Bearer ${t}` } });
    const read = await token(org.a, ["read"]);
    const admin = await token(org.a, ["read", "admin"]);
    const none = { params: Promise.resolve({}) } as never;
    const v = (version: string) => ({ params: Promise.resolve({ version }) }) as never;
    const body = await (await StatusV1(req(read), none)).json();
    expect(body.data.versions.map((x: { version: number; validUntil: string | null }) => [x.version, x.validUntil])).toEqual([[2, null], [1, "2026-06-30"]]);
    expect(JSON.stringify(body)).not.toContain("verfahrensdokumentation/");
    expect((await PdfV1(req(read), v("1"))).status).toBe(403);
    const pdf = await PdfV1(req(admin), v("1"));
    expect([pdf.status, pdf.headers.get("content-type"), pdf.headers.get("cache-control")]).toEqual([200, "application/pdf", "private, no-store"]);
    expect((await PdfV1(req(admin), v("9"))).status).toBe(404);
    expect((await PdfV1(req(admin), v("../1"))).status).toBe(400);
    expect((await PdfV1(req(await token(org.b, ["read", "admin"])), v("1"))).status).toBe(404);
    const tools = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
    expect(tools.get_procedure_documentation).toBeDefined();
  });

  it("speichert bei der Vorschau nichts", async () => {
    const count = () => dbInternal.procedureDocVersion.count({ where: { orgId: org.a } });
    const n = await count();
    const res = await Preview(new Request("http://x/p?format=html"));
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect((await Preview(new Request("http://x/p?format=exe"))).status).toBe(400);
    expect(await count()).toBe(n);
  });

  it("gibt eine veränderte oder fehlende Datei nicht aus", async () => {
    const row = await dbInternal.procedureDocVersion.findFirstOrThrow({ where: { orgId: org.a, version: 1 } });
    const file = path.join(dir, row.path);
    await chmod(file, 0o600);
    await writeFile(file, "anders");
    await expect(readVersionFile(org.a, 1)).rejects.toBeInstanceOf(ProcedureDocFileError);
    await rm(file);
    await expect(readVersionFile(org.a, 1)).rejects.toThrow("fehlt im Archiv");
  });

  it("lässt eine Fassung frühestens am eigenen ersten Tag enden", () => {
    const d = new Date("2026-06-01T00:00:00+02:00");
    expect(berlinDateKey(lastDay(d, d))).toBe("2026-06-01");
    expect(berlinDateKey(lastDay(d, new Date("2026-10-26T00:00:00+01:00")))).toBe("2026-10-25");
  });
});
