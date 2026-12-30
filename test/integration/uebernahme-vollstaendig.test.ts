/**
 * Uebernahme zwischen Belegen und aus dem Artikelstamm: Angaben der Quelle duerfen beim Umwandeln, Duplizieren,
 * Teilabrechnen und beim Anlegen ueber MCP nicht verloren gehen. Die Quelle nutzt bewusst NICHT die Standardwerte
 * des Kunden (Adresse, Ansprechpartner, Sprache), sonst fiele ein Verlust nicht auf.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const orgStore: { org: { id: string; smallBusiness: boolean; defaultTaxScheme: string } | null } = vi.hoisted(() => ({ org: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.org) throw new Error("Test-Org noch nicht gesetzt.");
    return orgStore.org;
  },
}));

import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createAddress } from "@/domain/customer/addresses";
import { createContact } from "@/domain/customer/contacts";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument } from "@/domain/document/convert";
import { duplicateDocument } from "@/domain/document/duplicate";
import { buildTakeOverPrefill } from "@/domain/document/take-over";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { loadSourcePayload } from "@/domain/template/source";
import { createInvoiceSchema } from "@/schemas";
import { server } from "@/mcp/server";

type ToolResult = { content: { text: string }[]; isError?: boolean };
async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<ToolResult> }> })._registeredTools;
  const res = await tools[name]!.handler(args);
  const text = res.content.map((c) => c.text).join("\n");
  expect(res.isError, text).toBeFalsy();
  return text;
}

const NOW = new Date("2123-03-01T10:00:00.000Z");
const CUSTOMER = "Uebernahme Kunde";
let orgId: string;
let customerId: string;
let billing: string;
let shipping: string;
let defaultShipping: string;
let contact: string;

const line = { lineType: "ITEM" as const, description: "Tisch", descriptionLong: "Eiche massiv", articleNumber: "T-1", quantityMilli: 2000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ossCategory: "ELECTRONIC_SERVICE" as const };

const quote = () =>
  createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", language: "en", subject: "Betreff A", customerReference: "PO-4711", contactPersonId: contact, billingAddressId: billing, lines: [line] }, { now: NOW });
const invoice = (over: Record<string, unknown> = {}) =>
  createDraftInvoice(
    orgId,
    createInvoiceSchema.parse({ customerId, type: "INVOICE", taxScheme: "REGULAR", issueDate: NOW, deliveryDate: NOW, language: "en", subject: "Betreff A", orderNumber: "PO-4711", internalReference: "KST 7", contactPersonId: contact, billingAddressId: billing, shippingAddressId: shipping, consumerRetentionHint: true, lines: [line], ...over }),
    { now: NOW },
  );
const loadInvoice = (id: string) => dbInternal.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });
const latestInvoice = () => dbInternal.invoice.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: true } });

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Uebernahme Test GmbH", addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", vatId: "DE999888777" } });
  orgId = org.id;
  orgStore.org = org;
  await ensureOrgMasterdata(dbInternal, orgId);
  await updateNumberRange(orgId, "INVOICE", { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: "UEB-", seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", NOW);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: CUSTOMER, addressLine1: "Stammweg 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS", language: "de" } })).id;
  const adr = (type: "BILLING" | "SHIPPING", label: string, isDefault: boolean) => createAddress(orgId, customerId, { type, label, addressLine1: `${label} 1`, postalCode: "20095", city: "Hamburg", countryCode: "DE", isDefault });
  await adr("BILLING", "Standardrechnung", true);
  defaultShipping = (await adr("SHIPPING", "Standardlager", true)).id;
  billing = (await adr("BILLING", "Zweitrechnung", false)).id;
  shipping = (await adr("SHIPPING", "Baustelle", false)).id;
  await createContact(orgId, customerId, { firstName: "Stan", lastName: "Dard", isDefault: true });
  contact = (await createContact(orgId, customerId, { firstName: "Zoe", lastName: "Zweit", isDefault: false })).id;
  await dbInternal.product.create({ data: { orgId, name: "Buch", description: "Gebunden", articleNumber: "B-7", unit: "HUR", netPriceCents: 2000, taxRate: 7 } });
});

describe("Angebot -> Rechnung", () => {
  it("uebernimmt Adresse, Ansprechpartner, Betreff und Bestellnummer", async () => {
    const { id } = await convertDocument(orgId, { fromType: "QUOTE", fromId: (await quote()).id, toKind: "INVOICE" }, { now: NOW });
    expect(await loadInvoice(id)).toMatchObject({ billingAddressId: billing, shippingAddressId: defaultShipping, contactPersonId: contact, subject: "Betreff A", orderNumber: "PO-4711", language: "en" });
  });
  it("festgeschriebene Rechnung nennt die Rechnungsadresse des Angebots", async () => {
    const { id } = await convertDocument(orgId, { fromType: "QUOTE", fromId: (await quote()).id, toKind: "INVOICE" }, { now: NOW });
    await dbInternal.invoice.update({ where: { id }, data: { deliveryDate: NOW } });
    const fin = await finalizeInvoice(id, { now: NOW });
    expect((JSON.parse(fin.buyerSnapshotJson!) as { addressLine1: string }).addressLine1).toBe("Zweitrechnung 1");
  });
});

describe("Teil-, Abschlags- und Schlussrechnung", () => {
  const HEAD = { language: "en", subject: "Betreff A", orderNumber: "PO-4711" };
  it("Teilrechnung nach Positionen und Mengen: Langtext, Artikelnummer, Kopfangaben", async () => {
    const a = await quote();
    const byPosition = await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: a.id, mode: "POSITIONS", lineIds: [a.lines[0]!.id] }, { now: NOW });
    const b = await quote();
    const byQuantity = await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: b.id, mode: "QUANTITIES", quantities: [{ sourceLineId: b.lines[0]!.id, quantityMilli: 1000 }] }, { now: NOW });
    for (const p of [byPosition, byQuantity]) {
      expect(p.lines[0]).toMatchObject({ descriptionLong: "Eiche massiv", articleNumber: "T-1" });
      expect(p).toMatchObject(HEAD);
    }
  });
  it("Teilrechnung aus dem Lieferschein: Langtext der Quellposition", async () => {
    const { id } = await convertDocument(orgId, { fromType: "QUOTE", fromId: (await quote()).id, toKind: "DELIVERY_NOTE" }, { now: NOW });
    const note = await dbInternal.deliveryNote.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    const p = await createPartialInvoice(orgId, { sourceType: "DELIVERY_NOTE", sourceId: id, mode: "POSITIONS", lineIds: [note.lines[0]!.id] }, { now: NOW });
    expect(p.lines[0]).toMatchObject({ descriptionLong: "Eiche massiv", articleNumber: "T-1" });
    expect(p).toMatchObject(HEAD);
  });
  it("Abschlags- und Schlussrechnung: Sprache, Betreff, Bestellnummer", async () => {
    const q = await quote();
    const d = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 300 }, { now: NOW });
    expect(d).toMatchObject(HEAD);
    await finalizeInvoice(d.id, { now: NOW });
    expect(await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, { now: NOW })).toMatchObject(HEAD);
  });
});

describe("Lieferschein aus Rechnung/Angebot", () => {
  const note = async (fromType: "INVOICE" | "QUOTE", fromId: string) => dbInternal.deliveryNote.findUniqueOrThrow({ where: { id: (await convertDocument(orgId, { fromType, fromId, toKind: "DELIVERY_NOTE" }, { now: NOW })).id } });
  it("Rechnung: Lieferadresse und Ansprechpartner", async () => expect(await note("INVOICE", (await invoice()).id)).toMatchObject({ shippingAddressId: shipping, contactPersonId: contact }));
  it("Angebot: Ansprechpartner", async () => expect(await note("QUOTE", (await quote()).id)).toMatchObject({ contactPersonId: contact }));
  it("Rechnung mit Lieferung an die Rechnungsadresse: bricht nicht ab, Vorgabe des Kunden gilt", async () =>
    expect(await note("INVOICE", (await invoice({ shippingAddressId: billing })).id)).toMatchObject({ shippingAddressId: defaultShipping }));
});

describe("Duplizieren", () => {
  const dup = async (over: Record<string, unknown> = {}) => loadInvoice((await duplicateDocument(orgId, "INVOICE", (await invoice(over)).id, "test", NOW)).id);
  it("Rechnung: alle Kopfangaben", async () =>
    expect(await dup()).toMatchObject({ language: "en", subject: "Betreff A", orderNumber: "PO-4711", internalReference: "KST 7", contactPersonId: contact, billingAddressId: billing, shippingAddressId: shipping, consumerRetentionHint: true }));
  it("Rechnung: bewusst leere Auswahl bleibt leer", async () => expect(await dup({ contactPersonId: null, shippingAddressId: null })).toMatchObject({ contactPersonId: null, shippingAddressId: null }));
  it("Lieferschein: Adresse, Ansprechpartner, Anzeige", async () => {
    const src = await createDeliveryNote(orgId, { customerId, draft: true, shippingAddressId: shipping, contactPersonId: contact, showDeliveryAddress: false, lines: [{ description: "Tisch", quantityMilli: 1000, unit: "C62" }] }, { now: NOW });
    const copy = await dbInternal.deliveryNote.findUniqueOrThrow({ where: { id: (await duplicateDocument(orgId, "DELIVERY_NOTE", src.id, "test", NOW)).id } });
    expect(copy).toMatchObject({ shippingAddressId: shipping, contactPersonId: contact, showDeliveryAddress: false });
  });
});

describe("Vorbelegung und Belegvorlage", () => {
  it("Vorbelegung aus der letzten Rechnung: OSS-Kategorie, Zuschlag, Skonto", async () => {
    const src = await invoice({ skonto1Permille: 20, skonto1Days: 10, documentChargePermille: 50, documentChargeReason: "Eil" });
    const prefill = await buildTakeOverPrefill(orgId, src.id, { lines: true, texts: true, terms: true, prices: true });
    expect(prefill).toMatchObject({ skonto: { permille1: 20, days1: 10 }, documentCharge: { permille: 50, reason: "Eil" } });
    expect(prefill.lines![0]).toMatchObject({ ossCategory: "ELECTRONIC_SERVICE" });
  });
  it("Belegvorlage: OSS-Kategorie und Sprache", async () => {
    const { payload } = await loadSourcePayload(orgId, "INVOICE", (await invoice()).id);
    expect(payload).toMatchObject({ language: "en", consumerRetentionHint: true });
    expect(payload.lines[0]).toMatchObject({ ossCategory: "ELECTRONIC_SERVICE" });
  });
});

describe("Artikel ueber MCP", () => {
  const item = { description: "", quantity: 1, productName: "Buch" };
  const own = { ...item, unitPriceEuro: 15 };
  const FULL = { description: "Buch", descriptionLong: "Gebunden", articleNumber: "B-7", unit: "HUR", taxRate: 7 };
  const latestQuote = () => dbInternal.quote.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: true } });
  it("create_invoice", async () => {
    await callTool("create_invoice", { customer: CUSTOMER, lines: [item] });
    expect((await latestInvoice()).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 2000 });
    await callTool("create_invoice", { customer: CUSTOMER, lines: [own] });
    expect((await latestInvoice()).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 1500 });
  });
  it("create_document", async () => {
    await callTool("create_document", { kind: "ANGEBOT", customer: CUSTOMER, lines: [item] });
    expect((await latestQuote()).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 2000 });
    await callTool("create_document", { kind: "ANGEBOT", customer: CUSTOMER, lines: [own] });
    expect((await latestQuote()).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 1500 });
  });
  it("update_invoice_draft", async () => {
    const inv = await invoice();
    await callTool("update_invoice_draft", { invoice: inv.id, lines: [{ lineType: "ITEM", ...item }] });
    expect((await loadInvoice(inv.id)).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 2000 });
    await callTool("update_invoice_draft", { invoice: inv.id, lines: [{ lineType: "ITEM", ...own }] });
    expect((await loadInvoice(inv.id)).lines[0]).toMatchObject({ ...FULL, unitNetPriceCents: 1500 });
  });
  it("eigene Angaben gewinnen einzeln", async () => {
    await callTool("create_invoice", { customer: CUSTOMER, lines: [{ ...own, taxRatePercent: 19, unit: "C62", descriptionLong: "" }] });
    expect((await latestInvoice()).lines[0]).toMatchObject({ taxRate: 19, unit: "C62", articleNumber: "B-7" });
  });
});
