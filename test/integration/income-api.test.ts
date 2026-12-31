/**
 * Einnahmen: Hochladen (Sitzung und REST), Dublettenschutz, Vorschau, REST-Ablauf, Server-Aktion der Maske und
 * Mandantentrennung. ARCHIVE_DIR im Tempverzeichnis, kein Netz.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
const activeOrg = async () => {
  if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
  return { id: orgStore.id };
};
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => activeOrg() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "tester" }));

import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { archiveRoot } from "@/lib/archive/storage";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { discardIncomeAction, saveIncomeAction } from "@/app/actions/income";
import { POST as sessionUpload } from "@/app/api/incomes/route";
import { GET as sessionFile } from "@/app/api/incomes/[id]/file/route";
import { GET as sessionPreview } from "@/app/api/incomes/[id]/preview/route";
import { GET as list, POST as create } from "@/app/api/v1/Income/route";
import { POST as upload } from "@/app/api/v1/Income/upload/route";
import { GET as detail, PUT as replace } from "@/app/api/v1/Income/[id]/route";
import { GET as file } from "@/app/api/v1/Income/[id]/file/route";
import { POST as confirm } from "@/app/api/v1/Income/[id]/confirm/route";
import { POST as reopen } from "@/app/api/v1/Income/[id]/reopen/route";
import { POST as discard } from "@/app/api/v1/Income/[id]/discard/route";
import { POST as pay } from "@/app/api/v1/Income/[id]/payment/route";
import { POST as takeBack } from "@/app/api/v1/Income/[id]/payment/[paymentId]/reverse/route";
import { incomeDetailSchema, incomeListItemSchema } from "@/api/serializers/income";
import { makePdf } from "../helpers/belege-pdf";

let tmp = "";
let prevDir: string | undefined;
let a: { orgId: string; customerId: string; write: string; read: string };
let b: { orgId: string; customerId: string; write: string; read: string };
let n = 0;

async function mkOrg(name: string) {
  const orgId = (await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Lindenstr. 5", postalCode: "21337", city: "Musterstadt", vatId: "DE123456789" }, select: { id: true } })).id;
  const customerId = (await dbInternal.customer.create({ data: { orgId, name: "Beispiel AG", vatId: "DE987654321", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg" } as never, select: { id: true } })).id;
  const key = async (scopes: ("read" | "write")[]) => (await createApiKey(orgId, { name: scopes.join(), scopes, expiresAt: null })).token;
  return { orgId, customerId, write: await key(["read", "write"]), read: await key(["read"]) };
}

const pdf = async (no: string) => Buffer.from(await makePdf((d) => {
  for (const l of ["Muster Handwerk GmbH, Lindenstr. 5, 21337 Musterstadt", "Beispiel AG", "Marktplatz 2", "20095 Hamburg", "Rechnung", `Rechnungsnummer: ${no}`, "Rechnungsdatum: 10.11.2025", "Zahlbar bis: 24.11.2025", "Nettobetrag: 100,00 EUR", "Umsatzsteuer 19 %: 19,00 EUR", "Rechnungsbetrag: 119,00 EUR"]) d.text(l);
}));
/** Eigene E-Rechnung eines anderen Programms: Verkaeufer ist die eigene Firma, Kaeufer der Kunde. */
const xml = async () => Buffer.from((await fs.readFile(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8")).replace(/\b2186-/g, "2025-"));

type Handler<P> = (req: Request, ctx: { params: Promise<P> }) => Promise<Response>;
async function call<P extends object>(h: Handler<P>, token: string, method: string, params: P, body?: unknown, query = "") {
  n += 1;
  const res = await h(
    new Request(`http://x/api/v1/Income${query}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": `ein-${n}-schluessel` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
    { params: Promise.resolve(params) },
  );
  return { status: res.status, body: (await res.json()) as { data: Record<string, unknown>; total?: number; error?: { code: string; reason?: string; details?: Record<string, unknown> } } };
}
async function send(bytes: Buffer, name: string) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], name));
  const raw = new Request("http://localhost/api/incomes", { method: "POST", body: form });
  const buf = Buffer.from(await raw.arrayBuffer());
  const res = await sessionUpload(new Request("http://localhost/api/incomes", { method: "POST", body: buf, headers: { "content-type": raw.headers.get("content-type")!, "content-length": String(buf.length), origin: "http://localhost", host: "localhost" } }));
  return { status: res.status, body: (await res.json()) as { result?: { id: string; number: string | null; grossCents: number }; code?: string; incomeId?: string } };
}

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "income-api-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmp;
  a = await mkOrg("Muster Handwerk GmbH");
  b = await mkOrg("Muster Fremd GmbH");
});
beforeEach(() => {
  orgStore.id = a.orgId;
  resetRateLimits();
});
afterAll(async () => {
  if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevDir;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("Hochladen", () => {
  it("liest ein PDF aus, ordnet den Kunden zu, legt die Datei unverändert ab und weist dieselbe Datei ab", async () => {
    const bytes = await pdf("ALT-UP-1");
    const up = await send(bytes, "alt.pdf");
    expect(up.status).toBe(201);
    const id = up.body.result!.id;
    const row = await dbInternal.externalIncome.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(row).toMatchObject({ orgId: a.orgId, status: "DRAFT", number: "ALT-UP-1", customerId: a.customerId, buyerName: "Beispiel AG", taxScheme: "REGULAR", netCents: 10_000, taxCents: 1_900, grossCents: 11_900 });
    expect((await fs.readFile(path.join(archiveRoot(), row.originalPath!))).equals(bytes)).toBe(true);
    const again = await send(bytes, "anders.pdf");
    expect(again).toMatchObject({ status: 409, body: { code: "DUPLICATE_FILE", incomeId: id } });
    // Verworfen und erneut hochgeladen: wieder derselbe Entwurf.
    expect((await discardIncomeAction(id, true)).ok).toBe(true);
    expect((await send(bytes, "alt.pdf")).body.result!.id).toBe(id);

    const preview = await sessionPreview(new Request("http://x"), { params: Promise.resolve({ id }) });
    expect(preview.headers.get("content-type")).toBe("application/pdf");
    expect((await sessionFile(new Request("http://x"), { params: Promise.resolve({ id }) })).headers.get("content-disposition")).toContain("attachment");
    orgStore.id = b.orgId;
    expect((await sessionPreview(new Request("http://x"), { params: Promise.resolve({ id }) })).status).toBe(404);
    expect((await sessionFile(new Request("http://x"), { params: Promise.resolve({ id }) })).status).toBe(404);
    // Dieselbe Datei darf eine andere Firma sehr wohl haben.
    expect((await send(bytes, "alt.pdf")).status).toBe(201);
  });

  it("nimmt bei der E-Rechnung den Käufer als Kunden; ist die eigene Firma der Käufer, wird gewarnt", async () => {
    const up = await call(upload, a.write, "POST", {}, { fileName: "alt.xml", contentBase64: (await xml()).toString("base64") });
    expect(up.status).toBe(201);
    expect(incomeDetailSchema.parse(up.body.data)).toMatchObject({ customerId: a.customerId, taxScheme: "REGULAR", state: "DRAFT", hints: [] });
    const swapped = (await xml()).toString("utf8").replace(/DE123456789/g, "DE_X").replace(/DE987654321/g, "DE123456789").replace(/DE_X/g, "DE987654321").replace(/Muster Handwerk GmbH/g, "TAUSCH").replace(/Beispiel AG/g, "Muster Handwerk GmbH").replace(/TAUSCH/g, "Beispiel AG");
    const wrong = await call(upload, a.write, "POST", {}, { fileName: "eingang.xml", contentBase64: Buffer.from(swapped).toString("base64") });
    expect((wrong.body.data as { hints: string[] }).hints).toContain("OWN_IS_BUYER");
  });

  it("weist fremde Herkunft, leere und unbekannte Dateien ab", async () => {
    const cross = await sessionUpload(new Request("http://localhost/api/incomes", { method: "POST", headers: { origin: "https://boese.example" } }));
    expect(cross.status).toBe(403);
    expect((await send(Buffer.from("kein beleg"), "x.txt")).status).toBe(422);
  });

  it("veränderte Datei wird nie ausgegeben und fällt in der Prüfung des Protokolls auf", async () => {
    const up = await call(upload, b.write, "POST", {}, { fileName: "m.pdf", contentBase64: (await pdf("ALT-TAMPER")).toString("base64") });
    const id = String(up.body.data.id);
    const row = await dbInternal.externalIncome.findUniqueOrThrow({ where: { id }, select: { originalPath: true } });
    const target = path.join(archiveRoot(), row.originalPath!);
    expect((await verifyOrgChain(b.orgId, "EXPORT")).valid).toBe(true);
    await fs.chmod(target, 0o600);
    await fs.writeFile(target, "veraendert");
    expect((await call(file, b.write, "GET", { id })).status).toBe(500);
  });
});

describe("REST", () => {
  const base = () => ({ kind: "INVOICE", number: `API-${++n}`, issueDate: "2025-11-10", dueDate: "2025-11-24", customerId: a.customerId, taxScheme: "REGULAR", lines: [{ taxRate: 19, netCents: 10_000, taxCents: 1_900 }] });

  it("Ablauf: anlegen, ändern, buchen, bezahlen, zurücknehmen, aufheben, verwerfen", async () => {
    const id = String((await call(create, a.write, "POST", {}, { ...base(), number: null })).body.data.id);
    expect((await call(confirm, a.write, "POST", { id }, {})).body.error).toMatchObject({ code: "UNPROCESSABLE", reason: "FIELD_MISSING", details: { field: "number" } });
    expect((await call(replace, a.write, "PUT", { id }, base())).status).toBe(200);
    const booked = await call(confirm, a.write, "POST", { id }, {});
    expect(incomeDetailSchema.parse(booked.body.data)).toMatchObject({ state: "OVERDUE", openCents: 11_900, posting: null });
    expect((await call(replace, a.write, "PUT", { id }, base())).body.error).toMatchObject({ code: "CONFLICT", reason: "STATUS_LOCKED" });
    expect((await call(pay, a.write, "POST", { id }, { amountCents: 20_000, paidAt: "2025-11-20" })).body.error?.reason).toBe("OVERPAYMENT");
    const paid = await call(pay, a.write, "POST", { id }, { amountCents: 11_900, paidAt: "2025-11-20" });
    expect(paid.body.data).toMatchObject({ state: "PAID", openCents: 0 });
    expect((await call(reopen, a.write, "POST", { id }, { reason: "Falsch erfasst im Test" })).body.error?.reason).toBe("PAYMENTS_EXIST");
    const paymentId = (paid.body.data.payments as { id: string }[])[0]!.id;
    expect((await call(takeBack, a.write, "POST", { id, paymentId }, { reason: "Falsch erfasst im Test" })).body.data.openCents).toBe(11_900);
    expect((await call(reopen, a.write, "POST", { id }, { reason: "Falsch erfasst im Test" })).body.data.state).toBe("DRAFT");
    expect((await call(discard, a.write, "POST", { id }, { discarded: true })).body.data.state).toBe("DISCARDED");
  });

  it("eigene Rechnung ist nie buchbar, mögliche Dublette nur mit Bestätigung", async () => {
    await dbInternal.invoice.create({ data: { orgId: a.orgId, customerId: a.customerId, number: "RE-2025-9001", status: "FINALIZED", issueDate: new Date("2025-11-10T00:00:00Z"), netTotalCents: 10_000, taxTotalCents: 1_900, grossTotalCents: 11_900 } as never });
    const own = String((await call(create, a.write, "POST", {}, { ...base(), number: "re 2025 9001" })).body.data.id);
    const shown = await call(detail, a.read, "GET", { id: own });
    expect((shown.body.data.conflicts as { level: string; source: string }[])[0]).toMatchObject({ level: "BLOCK", source: "OWN_INVOICE" });
    expect((await call(confirm, a.write, "POST", { id: own }, { acknowledgeDuplicate: true })).body.error?.reason).toBe("DUPLICATE_OWN_INVOICE");
    // Sonstige Einnahme mit gleichem Betrag vom selben Kunden: wahrscheinlich die Zahlung dieser Rechnung.
    const other = await call(create, a.write, "POST", {}, { kind: "MARKETPLACE", issueDate: "2025-11-20", buyerName: "Beispiel AG", taxScheme: "REGULAR", lines: [{ taxRate: 19, netCents: 10_000, taxCents: 1_900 }] });
    const id = String(other.body.data.id);
    expect((await call(confirm, a.write, "POST", { id }, {})).body.error?.reason).toBe("DUPLICATE_UNCONFIRMED");
    expect((await call(confirm, a.write, "POST", { id }, { acknowledgeDuplicate: true })).status).toBe(200);
  });

  it("Liste mit Filter und Suche; Leserechte und fremde Firma", async () => {
    const id = String((await call(create, a.write, "POST", {}, { ...base(), number: "SUCH-MICH" })).body.data.id);
    const found = await call(list, a.read, "GET", {}, undefined, "?q=such-mich&status=draft");
    expect(found.body.total).toBe(1);
    expect(incomeListItemSchema.parse((found.body.data as unknown as unknown[])[0])).toMatchObject({ id, state: "DRAFT" });
    expect((await call(list, a.read, "GET", {}, undefined, "?status=quatsch")).status).toBe(400);
    expect((await call(create, a.read, "POST", {}, base())).status).toBe(403);
    expect((await call(detail, b.write, "GET", { id })).status).toBe(404);
    expect((await call(replace, b.write, "PUT", { id }, { ...base(), customerId: null })).status).toBe(404);
    expect((await call(confirm, b.write, "POST", { id }, {})).status).toBe(404);
    expect((await call(create, b.write, "POST", {}, base())).body.error?.reason).toBe("CUSTOMER_NOT_FOUND");
  });
});

describe("Maske", () => {
  const input = (number: string) => ({ kind: "INVOICE" as const, number, issueDate: "2025-10-10", customerId: a.customerId, taxScheme: "REGULAR" as const, lines: [{ taxRate: 19, netCents: 5_000, taxCents: 950 }] });

  it("speichert, bucht mit Zahlung, nennt den nächsten Entwurf und meldet Dubletten", async () => {
    await dbInternal.externalIncome.updateMany({ where: { orgId: a.orgId, status: "DRAFT" }, data: { status: "DISCARDED" } });
    const draft = await saveIncomeAction(null, input("MASKE-1"), { book: false });
    const next = await saveIncomeAction(null, input("MASKE-2"), { book: false });
    const booked = await saveIncomeAction(draft.id!, input("MASKE-1"), { book: true, paidAt: "2025-10-20" });
    expect(booked).toMatchObject({ ok: true, id: draft.id, nextId: next.id });
    expect(await dbInternal.externalIncomePayment.findMany({ where: { incomeId: draft.id }, select: { amountCents: true } })).toEqual([{ amountCents: 5_950 }]);
    const dup = await saveIncomeAction(null, input("maske 1"), { book: true });
    expect(dup).toMatchObject({ ok: false, path: "number" });
    expect(dup.conflicts?.[0]?.id).toBe(draft.id);
    // Der Entwurf bleibt erhalten, die Bestaetigung bucht ihn.
    expect((await saveIncomeAction(dup.id!, input("maske 1"), { book: true, acknowledgeDuplicate: true })).ok).toBe(true);
    const future = await saveIncomeAction(next.id!, input("MASKE-2"), { book: true, paidAt: "2999-01-01" });
    expect(future).toMatchObject({ ok: true, paymentFailed: true });
  });
});
