/**
 * Sammelversand der Rechnungsliste: Vorschau mit Gruenden, Ergebnis je Rechnung, nie doppelt (auch gleichzeitig),
 * Sammel-PDF als ZIP. Eigene Organisation, Jahr 2301, Memory-Provider, kein Netz.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { invoicePdfZip } from "@/domain/invoice/pdf-zip";
import { previewBulkSend, sendInvoicesBulk, type BulkSendPreviewItem } from "@/domain/email/bulk-send";
import { MailNotConfiguredError, saveMailSettings } from "@/domain/email/settings";
import { createMemoryProvider } from "@/lib/mail/memory";
import { MailSendError, type MailProvider } from "@/lib/mail/provider";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { createInvoiceSchema } from "@/schemas";

const NOW = new Date("2301-05-01T10:00:00.000Z");
const ACTOR = "user:sammel";
let orgId: string;
let otherOrg: string;
let n = 0;

async function mkOrg(name: string, tag: string) {
  const org = await dbInternal.organization.create({
    data: { legalName: name, addressLine1: "Teststr. 1", postalCode: "10115", city: "Berlin", vatId: "DE123456789", taxNumber: "33/123/45678" },
    select: { id: true },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  const range = { currentValue: 0, prefix: `BS${tag}-`, pattern: "{PREFIX}{SEQ}", seqPadding: 4, isActive: true };
  await dbInternal.numberRange.upsert({
    where: { orgId_docType_year: { orgId: org.id, docType: "INVOICE", year: 0 } },
    create: { orgId: org.id, docType: "INVOICE", year: 0, ...range },
    update: range,
  });
  await dbInternal.numberRange.updateMany({ where: { orgId: org.id, docType: "INVOICE", year: { not: 0 } }, data: { isActive: false } });
  return org.id;
}

async function invoice(org: string, email: string | null, opts: { draft?: boolean; channel?: string } = {}) {
  n += 1;
  const c = await dbInternal.customer.create({
    data: { orgId: org, name: `Kunde ${n}`, addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS", ...(email ? { email } : {}), ...(opts.channel ? { deliveryChannel: opts.channel } : {}) },
    select: { id: true },
  });
  const d = await createDraftInvoice(
    org,
    createInvoiceSchema.parse({
      customerId: c.id,
      type: "INVOICE",
      taxScheme: "REGULAR",
      currency: "EUR",
      deliveryDate: NOW,
      paymentTerms: "Zahlbar innerhalb von 14 Tagen.",
      lines: [{ description: "Leistung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    }),
    { now: NOW },
  );
  return opts.draft ? d.id : (await finalizeInvoice(d.id, { now: NOW })).id;
}

const pick = (items: BulkSendPreviewItem[], id: string) => items.find((i) => i.id === id)!;
const toSend = (items: BulkSendPreviewItem[]) => items.map((i) => ({ id: i.id, to: i.to ?? "niemand@example.org", logCount: i.logCount }));

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  orgId = await mkOrg("Sammelversand GmbH", "A");
  otherOrg = await mkOrg("Fremd GmbH", "B");
});
afterAll(() => vi.useRealTimers());

describe("Sammelversand", () => {
  it("ohne Mail-Einstellungen: klarer Fehler statt halber Lauf", async () => {
    const id = await invoice(orgId, "a@example.org");
    await expect(previewBulkSend(orgId, { ids: [id] })).rejects.toBeInstanceOf(MailNotConfiguredError);
    await expect(sendInvoicesBulk(orgId, { items: [{ id, to: "a@example.org", logCount: 0 }] }, { actor: ACTOR })).rejects.toBeInstanceOf(MailNotConfiguredError);
    await saveMailSettings(orgId, { host: "localhost", port: 2525, security: "NONE", fromName: "Sammelversand GmbH", fromEmail: "rechnung@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false });
  });

  it("Vorschau nennt Adresse, Hinderungsgrund und waehlt Auffaelliges ab", async () => {
    const good = await invoice(orgId, "gut@example.org");
    const draft = await invoice(orgId, "entwurf@example.org", { draft: true });
    const none = await invoice(orgId, null);
    const cancelled = await invoice(orgId, "storno@example.org");
    const post = await invoice(orgId, "post@example.org", { channel: "POST" });
    const foreign = await invoice(otherOrg, "fremd@example.org");
    await cancelInvoice(cancelled, { orgId, reason: "Test", actor: ACTOR, now: NOW });
    const p = await previewBulkSend(orgId, { ids: [good, draft, none, cancelled, post, foreign, "erfunden"] });
    expect(p.missing).toEqual([foreign, "erfunden"]);
    expect(pick(p.items, good)).toMatchObject({ to: "gut@example.org", sendable: true, preselected: true, note: null, logCount: 0 });
    expect(pick(p.items, draft)).toMatchObject({ sendable: false, preselected: false, note: expect.stringContaining("Entwurf") });
    expect(pick(p.items, none)).toMatchObject({ to: null, sendable: false, note: expect.stringContaining("Keine E-Mail-Adresse") });
    expect(pick(p.items, cancelled)).toMatchObject({ sendable: false, note: expect.stringContaining("Storniert") });
    expect(pick(p.items, post)).toMatchObject({ sendable: true, preselected: false });
  });

  it("sendet je Rechnung ueber den normalen Weg; ein Fehler haelt die anderen nicht auf", async () => {
    const a = await invoice(orgId, "a1@example.org");
    const b = await invoice(orgId, "b1@example.org");
    const c = await invoice(orgId, "c1@example.org");
    const draft = await invoice(orgId, "d1@example.org", { draft: true });
    const sent: string[] = [];
    const provider: MailProvider = {
      async send(mail) {
        if (mail.to[0] === "b1@example.org") throw new MailSendError("Postfach unbekannt", "NOT_SENT");
        sent.push(mail.to[0]!);
        return { providerId: `m${sent.length}` };
      },
    };
    const p = await previewBulkSend(orgId, { ids: [a, b, draft, c] });
    const { items } = await sendInvoicesBulk(orgId, { items: [...toSend(p.items), { id: "erfunden", to: "x@example.org", logCount: 0 }] }, { actor: ACTOR, provider });
    expect(items.map((i) => i.code)).toEqual(["SENT", "FAILED", "DRAFT", "SENT", "NOT_FOUND"]);
    expect(sent).toEqual(["a1@example.org", "c1@example.org"]);
    const log = await dbInternal.emailLog.findFirstOrThrow({ where: { orgId, docId: a } });
    expect(log).toMatchObject({ status: "SENT", docType: "INVOICE", sentByUserId: ACTOR });
    expect(log.templateId).toBeTruthy();
    expect(JSON.parse(log.attachmentsJson)).toHaveLength(1);
    expect(await dbInternal.activityLog.count({ where: { orgId, entityId: a, type: "SENT" } })).toBe(1);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: draft } })).status).toBe("DRAFT");
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);

    const again = await previewBulkSend(orgId, { ids: [a, b] });
    expect(pick(again.items, a)).toMatchObject({ sendable: true, preselected: false, logCount: 1, note: expect.stringContaining("Schon versendet am ") });
    // Sicher nicht angenommen: darf gleich wieder mit.
    expect(pick(again.items, b)).toMatchObject({ preselected: true, logCount: 1, note: expect.stringContaining("gescheitert") });
  });

  it("nie doppelt: derselbe Auftrag zweimal, gleichzeitig und danach", async () => {
    const a = await invoice(orgId, "einmal@example.org");
    const b = await invoice(orgId, "einmal2@example.org");
    const provider = createMemoryProvider();
    const order = { items: toSend((await previewBulkSend(orgId, { ids: [a, b] })).items) };
    const runs = await Promise.all([1, 2, 3].map(() => sendInvoicesBulk(orgId, order, { actor: ACTOR, provider })));
    expect(provider.sent).toHaveLength(2);
    expect(runs.flatMap((r) => r.items).filter((i) => i.ok)).toHaveLength(2);
    const later = await sendInvoicesBulk(orgId, order, { actor: ACTOR, provider });
    expect(later.items.map((i) => i.code)).toEqual(["CHANGED", "CHANGED"]);
    expect(provider.sent).toHaveLength(2);
    expect(await dbInternal.emailLog.count({ where: { orgId, docId: { in: [a, b] } } })).toBe(2);
    // Bewusst noch einmal: neue Vorschau, neuer Stand.
    const fresh = { items: toSend((await previewBulkSend(orgId, { ids: [a] })).items) };
    expect((await sendInvoicesBulk(orgId, fresh, { actor: ACTOR, provider })).items[0]!.code).toBe("SENT");
  });

  it("geaenderte Adresse: nicht an die neue senden, ohne dass jemand sie gesehen hat", async () => {
    const a = await invoice(orgId, "alt@example.org");
    const provider = createMemoryProvider();
    const order = { items: toSend((await previewBulkSend(orgId, { ids: [a] })).items) };
    await dbInternal.customer.updateMany({ where: { orgId, email: "alt@example.org" }, data: { email: "neu@example.org" } });
    expect((await sendInvoicesBulk(orgId, order, { actor: ACTOR, provider })).items[0]).toMatchObject({ ok: false, code: "CHANGED" });
    expect(provider.sent).toHaveLength(0);
  });

  it("hoechstens 50 je Lauf", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `x${i}`);
    await expect(previewBulkSend(orgId, { ids })).rejects.toThrow();
    await expect(sendInvoicesBulk(orgId, { items: ids.map((id) => ({ id, to: "x@example.org", logCount: 0 })) }, { actor: ACTOR })).rejects.toThrow();
  });
});

describe("PDF als ZIP", () => {
  it("enthaelt jede eigene Rechnung einmal, fremde nie", async () => {
    const a = await invoice(orgId, "z@example.org");
    const draft = await invoice(orgId, null, { draft: true });
    const foreign = await invoice(otherOrg, null);
    const number = (await dbInternal.invoice.findUniqueOrThrow({ where: { id: a } })).number!;
    vi.useRealTimers(); // ZIP kennt nur Jahre bis 2107
    const zip = await invoicePdfZip(orgId, [a, a, draft, foreign]);
    expect(zip.count).toBe(2);
    const text = Buffer.from(zip.bytes).toString("latin1");
    expect(text.startsWith("PK")).toBe(true);
    expect(text).toContain(`${number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`);
    expect(text).toContain("entwurf-");
    await expect(invoicePdfZip(orgId, [foreign])).rejects.toThrow("nicht gefunden");
  });
});
