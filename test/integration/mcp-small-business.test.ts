/**
 * Kleinunternehmer (§ 19 UStG) ueber MCP: Schema aus den Stammdaten, Endpreise ohne Aufschlag, kein USt-Ausweis,
 * Pflichtangaben auch nach der Umwandlung eines Angebots. Muster: mcp-documents.test.ts (getActiveOrg gemockt).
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
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { server } from "@/mcp/server";

type ToolResult = { content: { text: string }[]; isError?: boolean };
async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<ToolResult> }> })._registeredTools;
  const res = await tools[name]!.handler(args);
  const text = res.content.map((c) => c.text).join("\n");
  expect(res.isError, text).toBeFalsy();
  return text;
}

let orgId: string;
let customerId: string;
const customer = "KU-MCP Kunde";
const productLine = [{ description: "Regal", quantity: 1, productName: "KU-MCP Regal" }];

beforeAll(async () => {
  // Haekchen gesetzt, Standardschema noch auf Regelbesteuerung: so sahen Bestandsdaten bisher aus.
  const org = await dbInternal.organization.create({
    data: { legalName: "KU-MCP Test", addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", taxNumber: "33/123/45678", smallBusiness: true, defaultTaxScheme: "REGULAR" },
  });
  orgId = org.id;
  orgStore.org = org;
  await ensureOrgMasterdata(dbInternal, orgId);
  await updateNumberRange(orgId, "INVOICE", { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: "KUMCP-RE-", seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test");
  customerId = (await dbInternal.customer.create({ data: { orgId, name: customer, addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
});

describe("Kleinunternehmer ueber MCP", () => {
  it("upsert_product: der Preis eines Kleinunternehmers ist der Endpreis, Aendern laesst das Kennzeichen stehen", async () => {
    await callTool("upsert_product", { name: "KU-MCP Regal", netPriceEuro: 100, taxRatePercent: 19 });
    await callTool("upsert_product", { name: "KU-MCP Regal", netPriceEuro: 142.8, taxRatePercent: 19 });
    expect(await dbInternal.product.findFirstOrThrow({ where: { orgId } })).toMatchObject({ netPriceCents: 14280, priceIncludesTax: true, taxRate: 19 });
  });

  it("create_invoice: Endpreis 142,80 steht unveraendert auf der Rechnung", async () => {
    await callTool("create_invoice", { customer, lines: productLine });
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId }, include: { lines: true } });
    expect(inv).toMatchObject({ taxScheme: "KLEINUNTERNEHMER", netTotalCents: 14280, taxTotalCents: 0, grossTotalCents: 14280 });
    expect(inv.lines[0]).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0, taxCategory: "E" });
  });

  it("eigener Preis wird unveraendert uebernommen", async () => {
    await callTool("create_document", { kind: "ANGEBOT", customer, lines: [{ description: "Pauschale", quantity: 1, unitPriceEuro: 50 }] });
    const q = await dbInternal.quote.findFirstOrThrow({ where: { orgId } });
    expect(q).toMatchObject({ taxScheme: "KLEINUNTERNEHMER", grossTotalCents: 5000, taxTotalCents: 0 });
  });

  it("Angebot mit Produkt: Endpreis und Hinweis, umgewandelte Rechnung laesst sich festschreiben", async () => {
    await callTool("create_document", { kind: "ANGEBOT", customer, lines: productLine, notes: "Danke" });
    const q = await dbInternal.quote.findFirstOrThrow({ where: { orgId, grossTotalCents: 14280 } });
    expect(q.notes).toMatch(/§ 19.*Danke/);
    await callTool("convert_document_to_invoice", { document: q.number ?? q.id });
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId, customerId }, orderBy: { createdAt: "desc" } });
    expect(inv).toMatchObject({ taxScheme: "KLEINUNTERNEHMER", grossTotalCents: 14280, taxTotalCents: 0 });
    await dbInternal.invoice.update({ where: { id: inv.id }, data: { deliveryDate: new Date() } });
    const done = await finalizeInvoice(inv.id);
    expect(done.number).toContain("KUMCP-RE-");
  });

  it("Lieferschein und Abo folgen derselben Regel", async () => {
    await callTool("create_delivery_note", { customer, lines: productLine });
    expect(await dbInternal.deliveryNoteLine.findFirstOrThrow({ where: { deliveryNote: { orgId } } })).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0 });
    await callTool("create_recurring", { customer, title: "KU-Abo", startDate: "2071-01-01", interval: "MONTHLY", intervalCount: 1, paymentTermsDays: 14, lines: productLine });
    const rec = await dbInternal.recurringInvoice.findFirstOrThrow({ where: { orgId }, include: { lines: true } });
    expect(rec.taxScheme).toBe("KLEINUNTERNEHMER");
    expect(rec.lines[0]).toMatchObject({ unitNetPriceCents: 14280, taxRate: 0, taxCategory: "E" });
  });

  it("CSV-Import: der Preis ist der Endpreis, ausser die Spalte sagt nein", async () => {
    const text = "Bezeichnung;Nettopreis;Steuersatz (%);Preis ist Endpreis\r\nKU-Tisch;99,90;19;\r\nKU-Netto;10,00;19;nein";
    const { runCsvImport } = await import("@/domain/import/run");
    const dry = await runCsvImport(orgId, "products", { text, dryRun: true }, { actor: "test", source: "API" });
    expect(dry.preview.errors).toEqual([]);
    await runCsvImport(orgId, "products", { text, dryRun: false, expectedHash: dry.preview.fileHash }, { actor: "test", source: "API" });
    const rows = await dbInternal.product.findMany({ where: { orgId, name: { in: ["KU-Tisch", "KU-Netto"] } }, orderBy: { name: "desc" }, select: { netPriceCents: true, priceIncludesTax: true } });
    expect(rows).toEqual([{ netPriceCents: 9990, priceIncludesTax: true }, { netPriceCents: 1000, priceIncludesTax: false }]);
  });

  it("ausdruecklich Regelbesteuerung: USt aus dem Endpreis herausgerechnet", async () => {
    await callTool("create_document", { kind: "ANGEBOT", customer, lines: productLine, taxScheme: "REGULAR" });
    const q = await dbInternal.quote.findFirstOrThrow({ where: { orgId, taxScheme: "REGULAR" } });
    expect(q).toMatchObject({ netTotalCents: 12000, taxTotalCents: 2280, grossTotalCents: 14280 });
  });
});
