/**
 * Kundenkarte (Notizen, Erinnerung, Dateien) und Zeiten (Uhr, Abrechnung, jede Zeit nur einmal, Entwurf verwerfen, Storno),
 * jeweils mit Mandantentrennung. Eigenes Jahr 2293 (Invoice.number global eindeutig).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";
import { addAttachment, listAttachments, removeAttachment } from "@/domain/attachment/manage";
import { findAttachmentApi, listAttachmentsApi } from "@/domain/attachment/list";
import { checkCustomerReminders, deleteCustomerNote, listCustomerNotes, saveCustomerNote } from "@/domain/customer/notes";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { runNotificationsJob } from "@/domain/notifications/job";
import { loadNotificationSettings, saveNotificationSettings } from "@/domain/notifications/settings";
import { RelationError } from "@/domain/relations";
import { billOpenTimes, discardTimeDraft, releaseCancelledTimes } from "@/domain/time/bill";
import { deleteTimeEntry, discardTimer, getTimeEntry, lastRates, openTimes, runningTimer, saveTimeEntry, startTimer, stopTimer } from "@/domain/time/entries";

const NOW = new Date("2293-05-10T10:00:00.000Z");
const opts = { now: NOW };
let orgId: string;
let otherOrg: string;
let customerId: string;
let foreignCustomer: string;

async function mkOrg(name: string, extra: Record<string, unknown> = {}) {
  const org = await dbInternal.organization.create({
    data: { legalName: name, addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678", ...extra },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  return org.id;
}
const mkCustomer = async (org: string, name = "Muster Kunde AG") =>
  (await dbInternal.customer.create({ data: { orgId: org, name, email: "kunde@example.org", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
const time = (over: Record<string, unknown> = {}) => ({ customerId, day: "2293-05-04", minutes: 90, activity: "Beratung", rateCents: 9000, ...over });

beforeAll(async () => {
  orgId = await mkOrg("Zeiten Test GmbH");
  otherOrg = await mkOrg("Zeiten Fremd GmbH");
  customerId = await mkCustomer(orgId);
  foreignCustomer = await mkCustomer(otherOrg, "Fremder Kunde");
});

describe("Notizen", () => {
  it("anlegen, ändern, löschen; fremde Firma kommt nicht heran", async () => {
    const n = await saveCustomerNote(orgId, customerId, { day: "2293-05-01", text: "  Mag Anrufe vormittags  " }, "test");
    expect(n.text).toBe("Mag Anrufe vormittags");
    await saveCustomerNote(orgId, customerId, { day: "2293-05-02", text: "Neu", remindOn: "2293-05-09" }, "test", n.id);
    expect(await listCustomerNotes(orgId, customerId)).toMatchObject([{ id: n.id, day: "2293-05-02", text: "Neu", remindOn: "2293-05-09" }]);
    await expect(saveCustomerNote(otherOrg, customerId, { day: "2293-05-01", text: "x" }, "test")).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveCustomerNote(otherOrg, foreignCustomer, { day: "2293-05-01", text: "x" }, "test", n.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteCustomerNote(otherOrg, customerId, n.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteCustomerNote(orgId, customerId, n.id);
    expect(await listCustomerNotes(orgId, customerId)).toEqual([]);
  });

  it("Erinnerung meldet sich einmal am Tag, ohne Notiztext, auch wenn gespeicherte Einstellungen den Typ nicht kennen", async () => {
    await saveNotificationSettings(orgId, { enabledTypes: ["INVOICE_OVERDUE"], emailDigest: false });
    expect((await loadNotificationSettings(orgId)).enabledTypes).toContain("CUSTOMER_REMINDER");
    const n = await saveCustomerNote(orgId, customerId, { day: "2293-05-01", text: "Vertraulicher Inhalt", remindOn: "2293-05-10" }, "test");
    expect(await checkCustomerReminders(orgId, new Date("2293-05-09T10:00:00.000Z"))).toBe(0);
    const res = await runNotificationsJob(NOW, { orgId });
    expect(res.errors).toEqual([]);
    expect(res.byType.CUSTOMER_REMINDER).toBe(1);
    expect(await checkCustomerReminders(orgId, new Date("2293-05-11T10:00:00.000Z"))).toBe(0);
    const row = await dbInternal.notification.findFirstOrThrow({ where: { orgId, type: "CUSTOMER_REMINDER" } });
    expect(row).toMatchObject({ title: "Erinnerung zu Muster Kunde AG", link: `/kunden/${customerId}#notizen`, body: null });
    // Neuer Tag = neue Erinnerung.
    await saveCustomerNote(orgId, customerId, { day: "2293-05-01", text: "Vertraulicher Inhalt", remindOn: "2293-05-12" }, "test", n.id);
    expect(await checkCustomerReminders(orgId, new Date("2293-05-12T10:00:00.000Z"))).toBe(1);
  });
});

describe("Dateien am Kunden", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("test")]);
  it("vorhandene Ablage mit ihren Prüfungen; REST-Liste zeigt sie nicht", async () => {
    const a = await addAttachment(orgId, "CUSTOMER", customerId, { filename: "vertrag.png", mime: "image/png", buffer: png }, "test");
    expect((await listAttachments(orgId, "CUSTOMER", customerId)).map((x) => x.id)).toEqual([a.id]);
    await expect(addAttachment(orgId, "CUSTOMER", customerId, { filename: "boese.exe", mime: "application/x-msdownload", buffer: png }, "test")).rejects.toThrow();
    await expect(addAttachment(orgId, "CUSTOMER", customerId, { filename: "falsch.pdf", mime: "application/pdf", buffer: png }, "test")).rejects.toThrow();
    await expect(addAttachment(otherOrg, "CUSTOMER", customerId, { filename: "x.png", mime: "image/png", buffer: png }, "test")).rejects.toBeInstanceOf(RelationError);
    await expect(listAttachments(otherOrg, "CUSTOMER", customerId)).rejects.toBeInstanceOf(RelationError);
    expect((await listAttachmentsApi(orgId, {})).rows).toEqual([]);
    expect(await findAttachmentApi(orgId, a.id)).toBeNull();
    await removeAttachment(orgId, "CUSTOMER", customerId, a.id, "test");
    expect(await listAttachments(orgId, "CUSTOMER", customerId)).toEqual([]);
  });
});

describe("Uhr", () => {
  it("eine Uhr je Anmeldung, Stopp trägt genau einmal ein", async () => {
    const start = new Date("2293-04-01T21:50:00.000Z");
    await startTimer(orgId, { customerId, activity: "Nachtschicht", rateCents: 8000 }, "anna@example.com", start);
    await expect(startTimer(orgId, { customerId, activity: "Zweite", rateCents: 8000 }, "anna@example.com", start)).rejects.toBeInstanceOf(ValidationError);
    await startTimer(orgId, { customerId, activity: "Andere Person", rateCents: 0 }, "ben@example.com", start);
    await expect(startTimer(orgId, { customerId: foreignCustomer, activity: "Fremd", rateCents: 1 }, "test", start)).rejects.toBeInstanceOf(NotFoundError);
    expect(await runningTimer(otherOrg, "anna@example.com")).toBeNull();
    const end = new Date(start.getTime() + 95 * 60_000 - 30_000);
    const stopped = await Promise.allSettled([stopTimer(orgId, "anna@example.com", end), stopTimer(orgId, "anna@example.com", end)]);
    expect(stopped.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const rows = (await openTimes(orgId)).filter((r) => r.activity === "Nachtschicht");
    expect(rows).toMatchObject([{ day: "2293-04-01", minutes: 95 }]);
    await deleteTimeEntry(orgId, rows[0]!.id);
    const b = await stopTimer(orgId, "ben@example.com", end);
    expect((await getTimeEntry(orgId, b.id))?.state).toBe("NOT_BILLABLE");
  });
  it("vergessene Uhr: über 24 Stunden wird nichts eingetragen, verwerfen geht", async () => {
    const start = new Date("2293-04-02T08:00:00.000Z");
    await startTimer(orgId, { customerId, activity: "Vergessen", rateCents: 8000 }, "test", start);
    await expect(stopTimer(orgId, "test", new Date("2293-04-03T08:01:00.000Z"))).rejects.toThrow(/24 Stunden/);
    expect(await runningTimer(orgId, "test")).toMatchObject({ activity: "Vergessen" });
    await discardTimer(orgId, "test");
    expect(await runningTimer(orgId, "test")).toBeNull();
  });
});

describe("Offene Zeiten abrechnen", () => {
  it("Entwurf mit einer Position je Zeit, Beträge wie in der Liste, jede Zeit nur einmal", async () => {
    const cust = await mkCustomer(orgId, "Abrechnung AG");
    const a = await saveTimeEntry(orgId, time({ customerId: cust }), "test");
    const b = await saveTimeEntry(orgId, time({ customerId: cust, day: "2293-05-02", minutes: 20, activity: "Telefonat" }), "test");
    const free = await saveTimeEntry(orgId, time({ customerId: cust, billable: false, rateCents: 0, activity: "Kulanz" }), "test");
    const list = await openTimes(orgId, cust);
    expect(list.map((r) => r.amountCents)).toEqual([2997, 13500]);

    const res = await Promise.allSettled([billOpenTimes(orgId, cust, "test", opts), billOpenTimes(orgId, cust, "test", opts)]);
    const ok = res.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const { invoiceId, count } = ok[0]!.value;
    expect(count).toBe(2);
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: { orderBy: { position: "asc" } } } });
    expect(inv).toMatchObject({ status: "DRAFT", number: null, customerId: cust, netTotalCents: 16497, taxScheme: "REGULAR" });
    expect(inv.lines.map((l) => [l.description, l.quantityMilli, l.unit, l.unitNetPriceCents, l.lineNetCents, l.taxRate])).toEqual([
      ["02.05.2293: Telefonat", 333, "HUR", 9000, 2997, 19],
      ["04.05.2293: Beratung", 1500, "HUR", 9000, 13500, 19],
    ]);
    expect(inv.deliveryStart?.toISOString().slice(0, 10)).toBe("2293-05-02");
    expect(inv.deliveryEnd?.toISOString().slice(0, 10)).toBe("2293-05-04");
    expect(await openTimes(orgId, cust)).toEqual([]);
    await expect(saveTimeEntry(orgId, time({ customerId: cust, minutes: 5 }), "test", a)).rejects.toBeInstanceOf(ValidationError);
    await expect(deleteTimeEntry(orgId, b)).rejects.toBeInstanceOf(ValidationError);
    expect((await getTimeEntry(orgId, free))?.state).toBe("NOT_BILLABLE");

    // Entwurf verwerfen: Zeiten wieder frei, Loeschung steht im Aenderungsprotokoll.
    await expect(discardTimeDraft(otherOrg, invoiceId, "test", opts)).rejects.toBeInstanceOf(NotFoundError);
    expect(await discardTimeDraft(orgId, invoiceId, "test", opts)).toBe(2);
    expect((await openTimes(orgId, cust)).map((r) => r.id)).toEqual([b, a]);
    expect(await dbInternal.invoice.count({ where: { id: invoiceId } })).toBe(0);
    expect(await dbInternal.changeLog.count({ where: { orgId, entityId: invoiceId, action: "DELETE_PRE_FINALIZE" } })).toBe(1);
  });

  it("festgeschriebene Rechnung kann nicht verworfen werden; nach Storno wieder freigeben und neu berechnen", async () => {
    const cust = await mkCustomer(orgId, "Storno AG");
    const id = await saveTimeEntry(orgId, time({ customerId: cust }), "test");
    const { invoiceId } = await billOpenTimes(orgId, cust, "test", opts);
    await finalizeInvoice(invoiceId, opts);
    expect(await getTimeEntry(orgId, id)).toMatchObject({ state: "BILLED" });
    await expect(discardTimeDraft(orgId, invoiceId, "test", opts)).rejects.toThrow(/stornieren/);
    await expect(releaseCancelledTimes(orgId, invoiceId)).rejects.toBeInstanceOf(ValidationError);
    await cancelInvoice(invoiceId, { orgId, reason: "Falsch berechnet", ...opts });
    expect((await getTimeEntry(orgId, id))?.state).toBe("CANCELLED");
    await expect(releaseCancelledTimes(otherOrg, invoiceId)).rejects.toBeInstanceOf(ValidationError);
    expect(await releaseCancelledTimes(orgId, invoiceId)).toBe(1);
    expect((await billOpenTimes(orgId, cust, "test", opts)).count).toBe(1);
  });

  it("Entwurf mit Anhang wird nicht still mitgelöscht", async () => {
    const cust = await mkCustomer(orgId, "Anhang AG");
    await saveTimeEntry(orgId, time({ customerId: cust }), "test");
    const { invoiceId } = await billOpenTimes(orgId, cust, "test", opts);
    await dbInternal.documentAttachment.create({ data: { orgId, docType: "INVOICE", docId: invoiceId, filename: "a.pdf", mime: "application/pdf", sizeBytes: 1, sha256: "x", storagePath: "x", uploadedBy: "test" } });
    await expect(discardTimeDraft(orgId, invoiceId, "test", opts)).rejects.toThrow(/Anhänge/);
    expect(await prisma.invoice.count({ where: { id: invoiceId } })).toBe(1);
  });

  it("Kleinunternehmer: ohne Steuer; nichts offen und fremder Kunde werden abgelehnt; Stundensatz als Vorschlag", async () => {
    const org = await mkOrg("Klein Test", { smallBusiness: true });
    const cust = await mkCustomer(org, "Kunde Klein");
    await saveTimeEntry(org, time({ customerId: cust, rateCents: 5000 }), "test");
    const { invoiceId } = await billOpenTimes(org, cust, "test", opts);
    expect(await dbInternal.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ taxScheme: "KLEINUNTERNEHMER", netTotalCents: 7500, taxTotalCents: 0, grossTotalCents: 7500 });
    await expect(billOpenTimes(org, cust, "test", opts)).rejects.toThrow(/keine offenen Zeiten/);
    await expect(billOpenTimes(org, customerId, "test", opts)).rejects.toBeInstanceOf(ValidationError);
    await expect(saveTimeEntry(org, time(), "test")).rejects.toBeInstanceOf(NotFoundError);
    expect(await lastRates(org)).toEqual({ "": 5000, [cust]: 5000 });
  });
});
