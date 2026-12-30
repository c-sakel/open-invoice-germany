/**
 * MCP-Rundlauf: was get_invoice liefert, nimmt update_invoice_draft unveraendert zurueck, ohne den Entwurf zu
 * aendern. Dazu Teilgutschrift mit Satz/Kategorie des Originals und der Belegrabatt 0. Testjahr 2397.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", async () => {
  const { dbInternal } = await import("@/lib/db");
  return { getActiveOrg: () => dbInternal.organization.findUniqueOrThrow({ where: { id: orgStore.id! } }) };
});

import type { z } from "zod";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createApiKey } from "@/domain/api-key/create";
import { PATCH as InvoicePatch } from "@/app/api/v1/Invoice/[id]/route";
import { createInvoiceSchema } from "@/schemas";
import { server } from "@/mcp/server";

type Row = Record<string, unknown>;
interface Tool {
  inputSchema: z.ZodObject;
  handler: (args: Row) => Promise<{ content: { text: string }[]; isError?: boolean }>;
}
const tools = (server as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
async function call(name: string, args: Row) {
  const res = await tools[name].handler(tools[name].inputSchema.parse(args) as Row);
  return { text: res.content[0].text, isError: res.isError ?? false };
}
async function ok(name: string, args: Row) {
  const res = await call(name, args);
  expect(res.isError, res.text).toBe(false);
  return res.text;
}

const NOW = new Date("2397-05-10T10:00:00.000Z");
let orgId: string;
let customerId: string;
let productId: string;
let recurringId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Rundlauf GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE123456789", taxNumber: "12/345/67890" },
  });
  orgId = orgStore.id = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  for (const [docType, prefix] of [["INVOICE", "RL97-RE-"], ["CREDIT_NOTE", "RL97-GS-"]] as const) {
    await updateNumberRange(orgId, docType, { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix, seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", NOW);
  }
  customerId = (
    await dbInternal.customer.create({
      data: { orgId, name: "Rabattkunde AG", addressLine1: "A 1", postalCode: "10115", city: "Berlin", vatId: "DE987654321", defaultDiscountPermille: 100 },
    })
  ).id;
  productId = (await dbInternal.product.create({ data: { orgId, name: "Archivartikel", description: "Artikeltext", netPriceCents: 1, isArchived: true } })).id;
  recurringId = (
    await dbInternal.recurringInvoice.create({
      data: { orgId, customerId, title: "Abo", interval: "MONTHLY", startDate: NOW, nextRunDate: NOW, paymentTermsDays: 14, taxScheme: "REGULAR" } as never,
    })
  ).id;
});

const item = { description: "Position", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" };
const draft = (extra: Row = {}, lines: Row[] = [item]) =>
  createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, issueDate: NOW, deliveryDate: NOW, documentDiscountPermille: 0, lines, ...extra }), {});

async function snapshot(id: string) {
  const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });
  return { ...inv, updatedAt: null, lines: inv.lines.map((l) => ({ ...l, id: null })) };
}

describe("get_invoice -> update_invoice_draft", () => {
  const lines = [
    { lineType: "HEADING", description: "Block", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0 },
    { ...item, description: "Sub-Cent", descriptionLong: "Lang", articleNumber: "A-1", quantityMilli: 12345, unit: "HUR", unitNetPriceCents: 0, unitNetPriceMilliCents: 200, taxRate: 7, discountPermille: 125, discountCents: 1 },
    { ...item, description: "Zeitraum", servicePeriodStart: new Date("2397-04-01T00:00:00Z"), servicePeriodEnd: new Date("2397-04-30T00:00:00Z"), ossCategory: "GOODS_DISTANCE" },
    { ...item, description: "Reverse Charge", taxRate: 0, taxCategory: "AE" },
    { lineType: "TEXT", description: "Text", descriptionLong: "Mehr", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0 },
    { lineType: "SUBTOTAL", description: "Zwischensumme", quantityMilli: 0, unit: "C62", unitNetPriceCents: 0, taxRate: 0 },
  ];
  const header = { subject: "B", orderNumber: "O", internalReference: "I", buyerReference: "R", notes: "N", internalNotes: "IN", paymentTerms: "Z", dueDate: new Date("2397-06-01T22:00:00Z"), consumerRetentionHint: true, currency: "USD", fxOverrideRate: "1,25", language: "en" };

  it("unveraendert zurueckgesendet aendert sich nichts", async () => {
    const inv = await draft(header, lines);
    // Artikel- und Abobezug kommen sonst aus Produktwahl bzw. Abo-Lauf.
    await dbInternal.invoiceLine.updateMany({ where: { invoiceId: inv.id, description: "Zeitraum" }, data: { productId, recurringInvoiceId: recurringId } });
    const before = await snapshot(inv.id);
    const shown = JSON.parse(await ok("get_invoice", { invoice: inv.id }));
    await ok("update_invoice_draft", { invoice: inv.id, ...shown.draft, lines: shown.lines });
    expect(await snapshot(inv.id)).toEqual(before);
  });

  it("null und leerer Text leeren Kopffelder, Weggelassenes bleibt", async () => {
    const inv = await draft(header);
    await ok("update_invoice_draft", { invoice: inv.id, subject: null, orderNumber: "", dueDate: null, deliveryDate: "", notes: null });
    expect(await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({
      subject: null, orderNumber: null, dueDate: null, deliveryDate: null, notes: null, internalReference: "I", paymentTerms: "Z", internalNotes: "IN",
    });
  });

  it("fremder Artikel und fremdes Abo werden abgelehnt", async () => {
    const inv = await draft();
    const line = { description: "X", quantity: 1, unitPriceEuro: 1 };
    expect((await call("update_invoice_draft", { invoice: inv.id, lines: [{ ...line, productId: "gibtsnicht" }] })).text).toContain("nicht gefunden");
    expect((await call("update_invoice_draft", { invoice: inv.id, lines: [{ ...line, recurringInvoiceId: recurringId }] })).text).toContain("recurringInvoiceId");
    expect((await call("update_invoice_draft", { invoice: inv.id, lines: [{ ...line, servicePeriodStart: "2397-04-01" }] })).isError).toBe(true);
  });
});

describe("REST PATCH Invoice", () => {
  it("fxOverrideRate als Text", async () => {
    const inv = await draft({ currency: "USD", fxOverrideRate: "1,25" });
    const { token } = await createApiKey(orgId, { name: "Rundlauf", scopes: ["read", "write"] });
    const patch = (body: Row) =>
      InvoicePatch(new Request("http://test/api", { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: inv.id }) });
    const res = await patch({ fxOverrideRate: "1,3" });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).fxOverrideMicros).toBe(1_300_000);
  });
});

describe("credit_invoice: Satz und Kategorie des Originals", () => {
  const finalized = async (...lines: Row[]) => {
    const inv = await draft({}, lines);
    await finalizeInvoice(inv.id, { now: NOW });
    return inv.id;
  };
  const credit = (invoice: string, line: Row = {}) => call("credit_invoice", { invoice, lines: [{ description: "Erstattung", quantity: 1, unitPriceEuro: 10, ...line }] });
  const creditLine = async (invoice: string) => {
    const note = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: invoice }, include: { lines: true } });
    return { taxRate: note.lines[0].taxRate, taxCategory: note.lines[0].taxCategory };
  };

  it.each([
    [7, "S"],
    [19, "S"],
    [0, "AE"],
  ])("Original %s %% (%s) ohne Angabe", async (taxRate, taxCategory) => {
    const id = await finalized({ ...item, taxRate, taxCategory });
    const res = await credit(id);
    expect(res.isError, res.text).toBe(false);
    expect(await creditLine(id)).toEqual({ taxRate, taxCategory });
  });

  it("mehrere Saetze: ohne Angabe Fehler und keine Gutschrift, mit Angabe dieser Satz", async () => {
    const id = await finalized({ ...item, taxRate: 7 }, item);
    const res = await credit(id);
    expect(res.isError).toBe(true);
    expect(res.text).toContain("mehrere Steuersätze");
    expect(await dbInternal.invoice.count({ where: { correctsInvoiceId: id } })).toBe(0);
    expect((await credit(id, { taxRatePercent: 7 })).isError).toBe(false);
    expect(await creditLine(id)).toEqual({ taxRate: 7, taxCategory: "S" });
  });

  it("Positionsrabatt mindert die Gutschrift", async () => {
    const id = await finalized(item);
    expect((await credit(id, { discountPercent: 50 })).text).toContain("-5,95");
  });
});

describe("Belegrabatt 0 schaltet den Kundenrabatt ab", () => {
  const base = { customer: "Rabattkunde AG", lines: [{ description: "X", quantity: 1, unitPriceEuro: 100 }] };
  it.each([
    [{}, 100],
    [{ documentDiscountPercent: 0 }, 0],
    [{ documentDiscountEuro: 0 }, 0],
    [{ documentDiscountPercent: 5 }, 50],
  ])("%j", async (discount, permille) => {
    const id = /ID: (\S+)/.exec(await ok("create_invoice", { ...base, ...discount }))![1];
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id } })).documentDiscountPermille).toBe(permille);
    await ok("create_document", { kind: "ANGEBOT", ...base, ...discount });
    expect((await dbInternal.quote.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" } })).documentDiscountPermille).toBe(permille);
  });
});

describe("Positionen in get_quote, get_delivery_note und list_recurring", () => {
  it("get_quote nennt je Position Id, Preis, Rabatt, Satz, Kategorie, Artikelnummer und Langtext", async () => {
    await ok("create_document", { kind: "ANGEBOT", customer: customerId, documentDiscountPercent: 5, lines: [{ description: "Zaehler", quantity: 2, unitPriceEuro: 0.002, taxRatePercent: 7, discountPercent: 10 }] });
    const q = await dbInternal.quote.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: true } });
    await dbInternal.quoteLine.update({ where: { id: q.lines[0]!.id }, data: { articleNumber: "Z-1", descriptionLong: "Lang" } });
    const shown = JSON.parse(await ok("get_quote", { document: q.id }));
    expect(shown).toMatchObject({ taxScheme: "REGULAR", currency: "EUR", documentDiscountPercent: 5 });
    expect(shown.lines).toEqual([
      expect.objectContaining({ id: q.lines[0]!.id, lineType: "ITEM", description: "Zaehler", descriptionLong: "Lang", articleNumber: "Z-1", quantity: 2, qty: 2, unitPriceEuro: 0.002, taxRatePercent: 7, taxCategory: "S", discountPercent: 10 }),
    ]);
  });

  it("get_delivery_note: unveraendert zurueckgesendet aendert den Entwurf nicht", async () => {
    await ok("create_delivery_note", { customer: customerId, draft: true, lines: [{ description: "Ware", quantity: 1.5, unitPriceEuro: 12.34, taxRatePercent: 7, unit: "KGM" }] });
    const load = () => dbInternal.deliveryNote.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: { orderBy: { position: "asc" }, omit: { id: true } } } });
    const { id } = await load();
    await dbInternal.deliveryNoteLine.updateMany({ where: { deliveryNoteId: id }, data: { articleNumber: "W-1" } });
    const before = (await load()).lines;
    const shown = JSON.parse(await ok("get_delivery_note", { document: id }));
    expect(shown.lines[0]).toMatchObject({ id: expect.any(String), articleNumber: "W-1", quantity: 1.5, unitPriceEuro: 12.34, taxRatePercent: 7 });
    await ok("update_delivery_note", { id, lines: shown.lines });
    expect((await load()).lines).toEqual(before);
  });

  it("Abo: Steuerkategorie wird uebernommen und angezeigt, ein eigener Zeitraum abgelehnt", async () => {
    await dbInternal.product.create({ data: { orgId, name: "Nullsatzartikel", netPriceCents: 1000, taxRate: 0, taxCategory: "Z" } });
    const abo = { customer: customerId, title: "Kategorie-Abo", startDate: "2397-06-01" };
    const line = { description: "Leistung", quantity: 1, unitPriceEuro: 10, taxRatePercent: 0 };
    const period = await call("create_recurring", { ...abo, lines: [{ ...line, servicePeriodStart: "2397-06-01", servicePeriodEnd: "2397-06-30" }] });
    expect(period).toMatchObject({ isError: true, text: expect.stringContaining("Abrechnungszeitraum") });
    await ok("create_recurring", { ...abo, lines: [{ ...line, taxCategory: "AE" }, { description: "", quantity: 1, productName: "Nullsatzartikel" }, { ...line, taxRatePercent: 19 }] });
    const [shown] = JSON.parse(await ok("list_recurring", { recurring: "Kategorie-Abo" }));
    expect(shown.lines.map((l: Row) => [l.taxRate, l.taxCategory])).toEqual([[0, "AE"], [0, "Z"], [19, "S"]]);
    expect(shown.nextPeriods[0]).toMatchObject({ start: "2397-06-01", end: "2397-06-30" });
    // Die gezeigten Positionen lassen sich unveraendert zuruecksenden, die Ids bleiben.
    await ok("update_recurring_invoice", { recurring: shown.id, lines: shown.lines });
    expect(JSON.parse(await ok("list_recurring", { recurring: shown.id }))[0].lines).toEqual(shown.lines);
    expect((await call("update_recurring_invoice", { recurring: shown.id, lines: [{ ...shown.lines[0], servicePeriodStart: "2397-06-01", servicePeriodEnd: "2397-06-30" }] })).isError).toBe(true);
    expect(JSON.parse(await ok("list_recurring", {}))[0].lines).toBeUndefined();
  });
});
