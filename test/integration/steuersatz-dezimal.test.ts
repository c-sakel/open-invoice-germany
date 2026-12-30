/**
 * Steuersaetze mit Nachkommastellen (Finnland 25,5 %) durch alle Belegwege: REST, Editor, MCP, Festschreiben mit PDF
 * und XRechnung, Storno, Teilgutschrift, Teil-/Abschlags-/Schlussrechnung, Bruttopreis, Abo, Lieferschein, Produkt,
 * Import/Export, Einstellungen, Pruefer-Export, DATEV-Schluessel und Buchhaltung. Testjahr 2395, Praefix SD-.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Writable } from "node:stream";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { org: { id: string } | null } = vi.hoisted(() => ({ org: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.org) throw new Error("Test-Org noch nicht gesetzt.");
    return orgStore.org;
  },
}));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "tester" }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), redirect: () => {} }));

import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { loadDocumentSettings } from "@/domain/document/settings";
import { saveDocumentSettingsAction } from "@/app/actions/document-settings";
import { createProductInline, saveProduct } from "@/app/actions/masterdata";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument } from "@/domain/document/convert";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { buildDeliveryNotePdfData } from "@/lib/pdf/delivery-note-data";
import { renderDeliveryNotePdf } from "@/lib/pdf/delivery-note-pdf";
import { createRecurring } from "@/domain/recurring/create";
import { emitRecurringNow, isSkipped } from "@/domain/recurring/run";
import { runCsvImport } from "@/domain/import/run";
import { sha256Hex } from "@/domain/import/parse-csv";
import { productsCsv } from "@/domain/export/masterdata-csv";
import { buildAuditExport } from "@/domain/audit/export";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { validateXRechnung } from "@/lib/einvoice/en16931-core";
import { buildXRechnungUBL } from "@/lib/einvoice/xrechnung";
import { buildFacturXCII } from "@/lib/einvoice/cii";
import { parseIncomingXml } from "@/domain/incoming/parse";
import { listUsedMappingKeys } from "@/domain/export/datev/used-keys";
import { describeMappingKey } from "@/domain/export/datev/ui";
import { draftReducer, emptyDraft, toInvoicePayload } from "@/lib/editor/draft";
import { computeDraftTotals } from "@/lib/editor/totals";
import { createInvoiceSchema, createRecurringSchema } from "@/schemas";
import { POST as InvoicePost } from "@/app/api/v1/Invoice/route";
import { GET as InvoiceGet } from "@/app/api/v1/Invoice/[id]/route";
import { POST as PaymentPost } from "@/app/api/v1/Invoice/[id]/payment/route";
import { server } from "@/mcp/server";
import { formatCents } from "@/lib/money";
import { parsePdf, testPdfTheme } from "../helpers/pdf-theme";

const NOW = new Date("2395-03-10T10:00:00.000Z");
/** Freigegebene Liste: EU-Saetze eines Haendlers, mehr als die frueheren zehn. */
const RATES = [27, 25.5, 25, 24, 23, 22, 21, 20, 19, 18, 17, 10, 8.1, 7, 5.5, 0];
let orgId: string;
let customerId: string;
let token: string;

const line = (over: Record<string, unknown> = {}) => ({ lineType: "ITEM" as const, description: "Guthaben", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1999, taxRate: 25.5, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over });
const draft = (lines = [line()], over: Record<string, unknown> = {}) =>
  createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, type: "INVOICE", taxScheme: "REGULAR", issueDate: NOW, deliveryDate: NOW, lines, ...over }), { now: NOW });
const load = (id: string) => dbInternal.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });
const totals = (i: { netTotalCents: number; taxTotalCents: number; grossTotalCents: number }) => [i.netTotalCents, i.taxTotalCents, i.grossTotalCents];
const pdfText = async (b: Buffer) => (await parsePdf(b)).text.replace(/[\u00a0\s]+/g, " ");

function req(url: string, body?: unknown, key?: string): Request {
  const h = new Headers({ "content-type": "application/json", authorization: `Bearer ${token}` });
  if (key) h.set("idempotency-key", key);
  return new Request(`http://localhost${url}`, { method: body === undefined ? "GET" : "POST", headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const post = (body: unknown, key?: string) => InvoicePost(req("/api/v1/Invoice", body, key));
const restBody = (l: Record<string, unknown>) => ({ customerId, issueDate: NOW.toISOString(), deliveryDate: NOW.toISOString(), lines: [{ description: "Guthaben", quantityMilli: 1000, taxCategory: "S", ...l }] });

type ToolResult = { content: { text: string }[]; isError?: boolean };
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<ToolResult> }> })._registeredTools;
  return tools[name]!.handler(args);
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Satz Dezimal GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE239500001", taxNumber: "21/395/00001", email: "rechnung@example.org", phone: "+49 30 000000", iban: "DE12500105170648489890" },
  });
  orgId = org.id;
  orgStore.org = org;
  await ensureOrgMasterdata(dbInternal, orgId);
  await updateNumberRange(orgId, "INVOICE", { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: "SD-", seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", NOW);
  await updateNumberRange(orgId, "CREDIT_NOTE", { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: "SDG-", seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", NOW);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Matti Beispiel", addressLine1: "Esimerkkikatu 2", postalCode: "00100", city: "Helsinki", countryCode: "FI", type: "CONSUMER", email: "matti@example.org" } })).id;
  token = (await createApiKey(orgId, { name: "SD", scopes: ["read", "write"] })).token;

  const fd = new FormData();
  fd.set("taxRates", JSON.stringify(RATES));
  expect(await saveDocumentSettingsAction({ ok: false }, fd)).toMatchObject({ ok: true });
});
beforeEach(() => resetRateLimits());

describe("Einstellungen", () => {
  it("speichern 25,5 und mehr als zehn Saetze, lehnen 25,555 und mehr als dreissig ab", async () => {
    expect((await loadDocumentSettings(orgId)).taxRates).toEqual([...RATES].sort((a, b) => a - b));
    for (const bad of [[25.555], Array.from({ length: 31 }, (_, i) => i)]) {
      const fd = new FormData();
      fd.set("taxRates", JSON.stringify(bad));
      expect((await saveDocumentSettingsAction({ ok: false }, fd)).ok).toBe(false);
    }
    expect((await loadDocumentSettings(orgId)).taxRates).toHaveLength(RATES.length);
  });
});

describe("REST", () => {
  it("Rechnung mit taxRate 25.5: Brutto = Netto + kaufmaennisch gerundete Steuer, ganze Cent, Zahlung in voller Hoehe", async () => {
    for (const [net, gross] of [[1999, 2509], [100, 126], [1000, 1255], [3, 4], [123_457, 154_939]]) {
      const res = await post(restBody({ unitNetPriceCents: net, taxRate: 25.5 }));
      expect(res.status).toBe(201);
      const d = ((await res.json()) as { data: { grossTotalCents: number; netTotalCents: number; taxTotalCents: number } }).data;
      expect([d.netTotalCents, d.taxTotalCents, d.grossTotalCents]).toEqual([net, gross - net, gross]);
    }
    const created = ((await (await post(restBody({ unitNetPriceCents: 1999, taxRate: 25.5 }))).json()) as { data: { id: string; grossTotalCents: number } }).data;
    await finalizeInvoice(created.id, { now: NOW });
    const pay = await PaymentPost(req(`/api/v1/Invoice/${created.id}/payment`, { amountCents: created.grossTotalCents, method: "TRANSFER" }, `sd-pay-${created.id}`), { params: Promise.resolve({ id: created.id }) });
    expect(pay.status).toBeLessThan(300);
    const raw = await (await InvoiceGet(req(`/api/v1/Invoice/${created.id}?embed=lines`), { params: Promise.resolve({ id: created.id }) })).text();
    expect(JSON.parse(raw).data).toMatchObject({ status: "PAID", paidAmountCents: 2509 });
    const whole = ((await (await post(restBody({ unitNetPriceCents: 100, taxRate: 19 }))).json()) as { data: { id: string } }).data.id;
    const rawWhole = await (await InvoiceGet(req(`/api/v1/Invoice/${whole}?embed=lines`), { params: Promise.resolve({ id: whole }) })).text();
    expect([raw.includes('"taxRate":25.5,'), rawWhole.includes('"taxRate":19,')]).toEqual([true, true]);
  });
  it("25.50 ist derselbe Satz, 25.555 ist 400, ein nicht freigegebener Satz 409", async () => {
    const raw = JSON.stringify(restBody({ unitNetPriceCents: 1999, taxRate: 25.5 })).replace("25.5", "25.50");
    const h = new Headers({ "content-type": "application/json", authorization: `Bearer ${token}` });
    expect((await InvoicePost(new Request("http://localhost/api/v1/Invoice", { method: "POST", headers: h, body: raw }))).status).toBe(201);
    const bad = await post(restBody({ unitNetPriceCents: 1999, taxRate: 25.555 }));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).toContain("höchstens 2 Nachkommastellen");
    const locked = await post(restBody({ unitNetPriceCents: 1999, taxRate: 9.5 }));
    expect(locked.status).toBe(409);
    expect(JSON.stringify(await locked.json())).toContain("Steuersatz 9,5 % ist");
  });
  it("Bruttopreis mit 25,5 %", async () => {
    const res = await post(restBody({ unitGrossPriceCents: 2509, taxRate: 25.5 }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: unknown }).data).toMatchObject({ netTotalCents: 1999, taxTotalCents: 510, grossTotalCents: 2509 });
  });
});

describe("Editor und MCP", () => {
  it("Editor: Live-Summe und gespeicherter Beleg stimmen ueberein", async () => {
    let s = emptyDraft("INVOICE", { allowedTaxRates: RATES });
    expect(s.lines[0].taxRate).toBe(19);
    s = { ...s, customerId, issueDate: "2395-03-10", deliveryDate: "2395-03-10" };
    s = draftReducer(s, { type: "applyProduct", key: s.lines[0].key, product: { id: "p", name: "Guthaben", unit: "C62", netPriceCents: 1999, taxRate: 25.5 } });
    const t = computeDraftTotals(s);
    expect(t).toMatchObject({ error: null, netCents: 1999, taxCents: 510, grossCents: 2509, taxRows: [{ rate: 25.5, taxCents: 510, baseCents: 1999 }] });
    const payload = toInvoicePayload(s, false);
    const lines = (payload.lines as Record<string, unknown>[]).map((l) => ({ ...l, productId: undefined }));
    const inv = await createDraftInvoice(orgId, createInvoiceSchema.parse({ ...payload, lines }), { now: NOW });
    expect(inv.grossTotalCents).toBe(t.grossCents);
  });
  it("MCP: taxRatePercent 25.5 beim Artikel und in der Rechnung", async () => {
    expect((await callTool("upsert_product", { name: "SD MCP", netPriceEuro: 19.99, taxRatePercent: 25.5 })).isError).toBeFalsy();
    const res = await callTool("create_invoice", { customer: "Matti Beispiel", lines: [{ description: "", productName: "SD MCP", quantity: 1 }], deliveryDate: "2395-03-10" });
    expect(res.isError, res.content.map((c) => c.text).join()).toBeFalsy();
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: true } });
    expect([inv.lines[0].taxRate, inv.grossTotalCents]).toEqual([25.5, 2509]);
  });
});

describe("Festschreiben, Storno, Teilgutschrift", () => {
  it("PDF zeigt 25,5 %, XRechnung und CII tragen 25.5, die eingebaute Pruefung ist gueltig", async () => {
    const inv = await draft([line(), line({ description: "Beratung", unitNetPriceCents: 10_000, taxRate: 19 })]);
    const fin = await finalizeInvoice(inv.id, { now: NOW });
    expect(totals(fin)).toEqual([11_999, 510 + 1900, 14_409]);
    expect(JSON.parse((await load(inv.id)).taxBreakdownJson).map((b: { taxRate: number; taxCents: number }) => [b.taxRate, b.taxCents])).toEqual([[19, 1900], [25.5, 510]]);

    const pdf = await pdfText(await getArchivedInvoiceFile(orgId, inv.id, "PDF"));
    expect(pdf).toContain("25,5 % USt");
    expect(pdf).toContain("19% USt");

    const { data } = (await loadEInvoiceData(inv.id, orgId))!;
    const xml = buildXRechnungUBL(data);
    expect(xml.match(/<cbc:Percent>25\.5<\/cbc:Percent>/g)).toHaveLength(2); // BT-119 und BT-152
    expect(xml).toContain("<cbc:Percent>19</cbc:Percent>");
    expect(validateXRechnung(data, xml)).toMatchObject({ valid: true, errors: [] });
    expect(buildFacturXCII(data).match(/<ram:RateApplicablePercent>25\.5</g)).toHaveLength(2);
    expect(JSON.stringify(parseIncomingXml(xml))).toContain('"25.5"');
  });
  it("Storno spiegelt Satz und Betraege", async () => {
    const inv = await draft([line({ quantityMilli: 3000, discountPermille: 100 })]);
    const fin = await finalizeInvoice(inv.id, { now: NOW });
    await cancelInvoice(inv.id, { orgId, now: NOW });
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv.id }, include: { lines: true } });
    expect(totals(credit)).toEqual(totals(fin).map((v) => -v));
    expect(credit.lines[0].taxRate).toBe(25.5);
    // Negative Betraege: die Steuerzeile gehoert auch ins Storno-PDF.
    const pdf = await pdfText(await getArchivedInvoiceFile(orgId, credit.id, "PDF"));
    expect(pdf).toContain("25,5 % USt");
    expect(pdf).toContain(formatCents(credit.taxTotalCents).replace(/\u00a0/g, " "));
  });
  it("Teilgutschrift und Storno des Rests ergeben zusammen den Rechnungsbetrag", async () => {
    const inv = await draft([line({ quantityMilli: 3000 }), line({ description: "Beratung", taxRate: 7 })]);
    const fin = await finalizeInvoice(inv.id, { now: NOW });
    const part = await createPartialCreditNote(inv.id, { lines: [{ description: "Guthaben", quantityMilli: 1000, unitNetPriceCents: 1999, taxRate: 25.5, taxCategory: "S" }] }, { orgId, now: NOW });
    expect(Math.abs((await load(part.creditNote.id)).grossTotalCents)).toBe(2509);
    await cancelInvoice(inv.id, { orgId, now: NOW });
    const credits = await dbInternal.invoice.findMany({ where: { correctsInvoiceId: inv.id }, select: { grossTotalCents: true } });
    expect(credits).toHaveLength(2);
    expect(credits.reduce((s, c) => s + c.grossTotalCents, 0)).toBe(-fin.grossTotalCents);
  });
});

describe("Angebot, Teil-, Abschlags- und Schlussrechnung, Lieferschein, Abo", () => {
  const quote = () =>
    createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR", lines: [line({ unitNetPriceCents: 100_000 }), line({ description: "Beratung", unitNetPriceCents: 50_000, taxRate: 7 })] }, { now: NOW });

  it("Abschlag (Prozent und Bruttobetrag) und Schlussrechnung gehen auf", async () => {
    const q = await quote();
    expect(q.grossTotalCents).toBe(125_500 + 53_500);
    const dp1 = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 300 }, { now: NOW });
    expect(dp1.grossTotalCents).toBe(37_650 + 16_050);
    const dp2 = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "AMOUNT", amountCents: 50_000, amountIsGross: true }, { now: NOW });
    expect(dp2.grossTotalCents).toBe(50_000);
    await finalizeInvoice(dp1.id, { now: NOW });
    await finalizeInvoice(dp2.id, { now: NOW });
    const final = await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, { now: NOW });
    const fin = await finalizeInvoice(final.id, { now: NOW });
    expect(fin.payableCents).toBe(179_000 - 53_700 - 50_000);
    const ded = await dbInternal.finalInvoiceDeduction.findMany({ where: { finalInvoiceId: final.id }, orderBy: [{ taxRate: "asc" }] });
    expect(ded.map((d) => d.taxRate)).toEqual([7, 7, 25.5, 25.5]);
    expect(await pdfText(await getArchivedInvoiceFile(orgId, final.id, "PDF"))).toContain("25,5 %");
    // Storno der Schlussrechnung: Restbetrag je Satz.
    await cancelInvoice(final.id, { orgId, now: NOW });
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: final.id } });
    expect(credit.grossTotalCents).toBe(-(179_000 - 53_700 - 50_000));
  });
  it("Teilrechnungen (50 % und Rest nach Position) und Umwandlung in eine Rechnung behalten den Satz", async () => {
    const q = await quote();
    const half = await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 500 }, { now: NOW });
    expect(half.grossTotalCents).toBe(89_500);
    expect((await load(half.id)).lines.map((l) => l.taxRate).sort()).toEqual([25.5, 7].sort());
    const q2 = await quote();
    await convertDocument(orgId, { fromType: "QUOTE", fromId: q2.id, toKind: "INVOICE" }, { now: NOW });
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, include: { lines: { orderBy: { position: "asc" } } } });
    expect([inv.grossTotalCents, inv.lines[0].taxRate]).toEqual([179_000, 25.5]);
  });
  it("Lieferschein mit Preisen: Satz und Summe im PDF", async () => {
    const dn = await createDeliveryNote(orgId, { customerId, showPrices: true, lines: [{ description: "Guthaben", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1999, taxRate: 25.5 }] } as Parameters<typeof createDeliveryNote>[1], { now: NOW });
    const row = await dbInternal.deliveryNote.findUniqueOrThrow({ where: { id: dn.id }, include: { lines: true } });
    expect(row.lines[0].taxRate).toBe(25.5);
    const [org, customer] = await Promise.all([dbInternal.organization.findUniqueOrThrow({ where: { id: orgId } }), dbInternal.customer.findUniqueOrThrow({ where: { id: customerId } })]);
    const data = buildDeliveryNotePdfData(row, org, customer);
    const text = await pdfText(await renderDeliveryNotePdf({ ...data, showPrices: true, showTax: true }, testPdfTheme()));
    expect(text).toContain("25,5 % USt");
    expect(text).toContain("25,09 €");
    expect(await pdfText(await renderDeliveryNotePdf({ ...data, language: "en", showPrices: true, showTax: true }, testPdfTheme()))).toContain("25.5% VAT");
  });
  it("Abo erzeugt die Rechnung mit 25,5 %", async () => {
    const rec = await createRecurring(orgId, createRecurringSchema.parse({ customerId, title: "SD Abo", startDate: NOW, interval: "MONTHLY", lines: [line()] }));
    const out = await emitRecurringNow(rec.id, { now: NOW });
    if (isSkipped(out)) throw new Error("Rechnung erwartet");
    const inv = await load(out.invoiceId);
    expect([inv.lines[0].taxRate, inv.grossTotalCents]).toEqual([25.5, 2509]);
  });
});

describe("Artikel, Import, Exporte", () => {
  it("Formular nimmt Komma und Punkt, lehnt 25,555 ab", async () => {
    const form = (rate: string, name: string) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ name, netPrice: "19,99", unit: "C62", taxRate: rate })) fd.set(k, v);
      return saveProduct({ ok: false }, fd);
    };
    await form("25,5", "SD Komma");
    await form("25.5", "SD Punkt");
    expect(await form("25,555", "SD Falsch")).toMatchObject({ ok: false, error: expect.stringContaining("Ungültiger Steuersatz") });
    const rows = await dbInternal.product.findMany({ where: { orgId, name: { startsWith: "SD " } }, orderBy: { name: "asc" }, select: { name: true, taxRate: true } });
    expect(rows.filter((r) => r.name !== "SD MCP")).toEqual([{ name: "SD Komma", taxRate: 25.5 }, { name: "SD Punkt", taxRate: 25.5 }]);
    const inline = await createProductInline({ name: "SD Inline", unit: "C62", netPrice: "10,00", taxRate: 25.5 } as Parameters<typeof createProductInline>[0]);
    expect(inline).toMatchObject({ ok: true, product: { taxRate: 25.5 } });
  });
  it("CSV-Import 25,5 und Export im selben Format", async () => {
    const csv = (rate: string) => `Bezeichnung;Einheit;Nettopreis;Steuersatz (%)\r\nSD Import;Stk;19,99;${rate}\r\n`;
    const ctx = { actor: "test", source: "API" as const, now: NOW };
    const bad = await runCsvImport(orgId, "products", { text: csv("25,555"), dryRun: true }, ctx);
    expect(bad.preview.errors).toEqual([{ line: 2, column: "Steuersatz (%)", message: "Steuersatz von 0 bis 100 mit höchstens 2 Nachkommastellen erwartet" }]);
    expect((await runCsvImport(orgId, "products", { text: csv("25,5"), dryRun: false, expectedHash: sha256Hex(csv("25,5")) }, ctx)).status).toBe("imported");
    expect((await dbInternal.product.findFirstOrThrow({ where: { orgId, name: "SD Import" } })).taxRate).toBe(25.5);
    const { csv: out } = await productsCsv(orgId, { search: "SD Import" });
    expect(out.split("\r\n")[1]).toContain(";19,99;25,5;S;");
  });
  it("Pruefer-Export: 25,5 als Zahl mit zwei Nachkommastellen beschrieben, ganze Saetze unveraendert; Kette gueltig", async () => {
    const chunks: Buffer[] = [];
    await buildAuditExport(orgId, { from: new Date("2395-01-01"), to: new Date("2395-12-31") }, new Writable({ write: (c, _e, cb) => (chunks.push(Buffer.from(c)), cb()) }));
    const dir = mkdtempSync(path.join(os.tmpdir(), "oig-sd-"));
    try {
      writeFileSync(path.join(dir, "e.zip"), Buffer.concat(chunks));
      const read = (n: string) => execFileSync("unzip", ["-p", path.join(dir, "e.zip"), n], { maxBuffer: 50_000_000 }).toString("utf8");
      const [head, ...rows] = read("positionen.csv").replace(/^\ufeff/, "").split("\r\n").filter(Boolean);
      const col = head.split(";").indexOf("steuersatz");
      expect(new Set(rows.map((r) => r.split(";")[col]))).toEqual(new Set(["25,5", "19", "7"]));
      expect(read("index.xml")).toContain("<Name>steuersatz</Name><Numeric><Accuracy>2</Accuracy></Numeric>");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });
  it("DATEV-Zuordnung: eigener Schluessel je Satz", async () => {
    const keys = (await listUsedMappingKeys(orgId)).filter((k) => k.kind === "REVENUE").map((k) => k.key);
    expect(keys).toEqual(expect.arrayContaining(["REGULAR|S|19", "REGULAR|S|25.5"]));
    expect(describeMappingKey("REVENUE", "REGULAR|S|25.5")).toBe("Regelbesteuerung, Kategorie S, 25,5 %");
  });
});
