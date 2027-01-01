/** Scopes an Stellen mit Aussenwirkung (Bankverbindung, automatischer Versand) und Antworten mit Geheimnis. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createApiKey } from "@/domain/api-key/create";
import { createBusinessDocument } from "@/domain/document/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { POST as methodCreate } from "@/app/api/v1/PaymentMethod/route";
import { PATCH as methodPatch } from "@/app/api/v1/PaymentMethod/[id]/route";
import { POST as recurringCreate } from "@/app/api/v1/Recurring/route";
import { PATCH as recurringPatch } from "@/app/api/v1/Recurring/[id]/route";
import { POST as recurringState } from "@/app/api/v1/Recurring/[id]/state/route";
import { POST as recurringRun } from "@/app/api/v1/Recurring/[id]/run/route";
import { POST as keyCreate } from "@/app/api/v1/ApiKey/route";
import { POST as webhookCreate } from "@/app/api/v1/Webhook/route";
import { POST as shareLinkCreate } from "@/app/api/v1/Quote/[id]/share-link/route";

const line = { description: "Hosting", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19 as const, taxCategory: "S" as const, discountPermille: 0 };
let orgId: string;
let customerId: string;
let write: string;
let send: string;
let admin: string;

const req = (path: string, token: string, method: string, body?: unknown, extra: Record<string, string> = {}) =>
  new Request(`http://x/api/v1/${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Scopes GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE777888999" } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin", type: "BUSINESS" } })).id;
  write = (await createApiKey(orgId, { name: "Schreiber", scopes: ["read", "write"] })).token;
  send = (await createApiKey(orgId, { name: "Sender", scopes: ["read", "write", "send"] })).token;
  admin = (await createApiKey(orgId, { name: "Verwalter", scopes: ["read", "write", "admin"] })).token;
});
beforeEach(() => resetRateLimits());

describe("Zahlungsmethode", () => {
  it("write reicht nicht, admin aendert die Bankverbindung mit Eintrag im Aenderungsprotokoll", async () => {
    const m = await dbInternal.paymentMethod.findFirstOrThrow({ where: { orgId, code: "TRANSFER" } });
    const body = { bankIban: "DE89370400440532013000", bankName: "Musterbank" };
    expect((await methodPatch(req(`PaymentMethod/${m.id}`, write, "PATCH", body), ctx(m.id))).status).toBe(403);
    expect((await methodCreate(req("PaymentMethod", write, "POST", { code: "X1", name: "X", untdidCode: "58", ...body }))).status).toBe(403);
    expect((await dbInternal.paymentMethod.findUniqueOrThrow({ where: { id: m.id } })).bankIban).toBe(m.bankIban);

    expect((await methodPatch(req(`PaymentMethod/${m.id}`, admin, "PATCH", body), ctx(m.id))).status).toBe(200);
    const log = await dbInternal.changeLog.findMany({ where: { orgId, action: "BANK_DETAILS" } });
    expect(log).toHaveLength(1);
    expect(log[0]!.actor).toBe("api:verwalter");
    expect(JSON.parse(log[0]!.diffJson)).toMatchObject({ target: "PAYMENT_METHOD", changes: { bankIban: { to: "DE89370400440532013000" } } });
    // Ohne Aenderung an der Bankverbindung kein Eintrag.
    expect((await methodPatch(req(`PaymentMethod/${m.id}`, admin, "PATCH", { description: "Text" }), ctx(m.id))).status).toBe(200);
    expect(await dbInternal.changeLog.count({ where: { orgId, action: "BANK_DETAILS" } })).toBe(1);
  });
});

describe("Abo mit automatischem Versand", () => {
  const abo = (extra: object) => ({ customerId, title: "Abo", interval: "MONTHLY", startDate: "2264-01-10T10:00:00.000Z", lines: [line], ...extra });
  const idOf = async (res: Response) => ((await res.json()) as { data: { id: string } }).data.id;

  it("einrichten, einschalten, fortsetzen, andere Vorlage und Lauf brauchen send", async () => {
    expect((await recurringCreate(req("Recurring", write, "POST", abo({ autoSend: true })))).status).toBe(403);
    const plain = await recurringCreate(req("Recurring", write, "POST", abo({ autoSend: false })));
    expect(plain.status).toBe(201);
    const plainId = await idOf(plain);
    expect((await recurringPatch(req(`Recurring/${plainId}`, write, "PATCH", { autoSend: true }), ctx(plainId))).status).toBe(403);
    expect((await dbInternal.recurringInvoice.findUniqueOrThrow({ where: { id: plainId } })).autoSend).toBe(false);

    const sending = await recurringCreate(req("Recurring", send, "POST", abo({ autoSend: true })));
    expect(sending.status).toBe(201);
    const id = await idOf(sending);
    expect((await recurringPatch(req(`Recurring/${id}`, write, "PATCH", { title: "Neuer Titel" }), ctx(id))).status).toBe(200);
    const before = await dbInternal.recurringInvoice.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    for (const change of [{ emailTemplateId: "andere" }, { startDate: "2020-01-10T10:00:00.000Z" }, { interval: "WEEKLY" }, { intervalCount: 2 }, { anchorDay: 1 }, { billingTiming: "ARREARS" }, { maxRuns: 3 }, { endDate: null }, { notes: "Text" }, { lines: [line] }, { title: "Mit Termin", startDate: "2020-01-10T10:00:00.000Z" }]) {
      expect((await recurringPatch(req(`Recurring/${id}`, write, "PATCH", change), ctx(id))).status, JSON.stringify(change)).toBe(403);
    }
    expect(await dbInternal.recurringInvoice.findUniqueOrThrow({ where: { id }, include: { lines: true } })).toEqual(before);
    expect((await recurringPatch(req(`Recurring/${id}`, send, "PATCH", { intervalCount: 2 }), ctx(id))).status).toBe(200);
    expect((await recurringPatch(req(`Recurring/${plainId}`, write, "PATCH", { intervalCount: 2, notes: "Text" }), ctx(plainId))).status).toBe(200);
    expect((await recurringRun(req(`Recurring/${id}/run`, write, "POST"), ctx(id))).status).toBe(403);
    expect(await dbInternal.invoice.count({ where: { orgId } })).toBe(0);
    expect((await recurringState(req(`Recurring/${id}/state`, write, "POST", { state: "PAUSED" }), ctx(id))).status).toBe(200);
    expect((await recurringState(req(`Recurring/${id}/state`, write, "POST", { state: "ACTIVE" }), ctx(id))).status).toBe(403);
    expect((await recurringState(req(`Recurring/${id}/state`, send, "POST", { state: "ACTIVE" }), ctx(id))).status).toBe(200);
    expect((await recurringPatch(req(`Recurring/${id}`, write, "PATCH", { autoSend: false }), ctx(id))).status).toBe(200);
  });

  it("die Voreinstellung der Organisation zaehlt mit", async () => {
    const { saveDocumentSettings } = await import("@/domain/document/settings");
    await saveDocumentSettings(orgId, { recurringAutoSendDefault: true });
    expect((await recurringCreate(req("Recurring", write, "POST", abo({})))).status).toBe(403);
    await saveDocumentSettings(orgId, { recurringAutoSendDefault: false });
    expect((await recurringCreate(req("Recurring", write, "POST", abo({})))).status).toBe(201);
  });
});

describe("Antworten mit Geheimnis", () => {
  it("werden mit Idempotency-Key nicht gespeichert", async () => {
    const quote = await createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR", lines: [line] }, { now: new Date() });
    const idem = (k: string) => ({ "idempotency-key": k });
    expect((await keyCreate(req("ApiKey", admin, "POST", { name: "Neu", scopes: ["read"] }, idem("k1")))).status).toBe(201);
    expect((await webhookCreate(req("Webhook", admin, "POST", { url: "https://93.184.216.34/hook", events: ["invoice.finalized"] }, idem("k2")))).status).toBe(201);
    expect((await shareLinkCreate(req(`Quote/${quote.id}/share-link`, write, "POST", {}, idem("k3")), ctx(quote.id))).status).toBe(201);
    expect(await dbInternal.apiIdempotency.count({ where: { orgId, key: { in: ["k1", "k2", "k3"] } } })).toBe(0);
  });
});
