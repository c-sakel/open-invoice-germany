/**
 * Rundung bei Teil-, Abschlags- und Schlussrechnungen: jede Rechnung rundet fuer sich, zusammen ergeben sie je
 * Steuersatz genau das Netto der Quelle.
 *
 * Eigenes Jahr 2278 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocumentToInvoice } from "@/domain/document/convert";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import type { TaxBreakdownEntry } from "@/lib/tax";

const FIX = new Date("2278-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Material", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1003, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const makeQuote = (lines: ReturnType<typeof item>[], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const partial = (sourceId: string, over: Record<string, unknown>) => createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId, ...over }, opts);
const downpayment = async (sourceId: string, over: Record<string, unknown>) =>
  finalizeInvoice((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId, ...over }, opts)).id, opts);
const lineIds = async (quoteId: string) => (await dbInternal.quoteLine.findMany({ where: { quoteId }, orderBy: { position: "asc" } })).map((l) => l.id);

/** Netto je Steuersatz ueber mehrere Rechnungen. */
function netByRate(invoices: { taxBreakdownJson: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of invoices.flatMap((i) => JSON.parse(i.taxBreakdownJson) as TaxBreakdownEntry[])) out[e.taxRate] = (out[e.taxRate] ?? 0) + e.netCents;
  return out;
}

/** Netto je Steuersatz, wenn dieselben Positionen auf einer einzigen Rechnung stehen. */
async function fullNets(lines: ReturnType<typeof item>[], documentDiscountCents: number) {
  const q = await makeQuote(lines, { documentDiscountCents });
  return netByRate([await convertDocumentToInvoice(orgId, q.id, opts)]);
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Rundung Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  customerId = customer.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await dbInternal.documentSettings.create({ data: { orgId, taxRatesJson: "[0,7,19,25.5]" } });
});

describe("letzte Teilrechnung ist der Rest", () => {
  it("drei Positionen zu 10,03 EUR einzeln", async () => {
    const q = await makeQuote([item(), item(), item()]);
    const invoices = [];
    for (const id of await lineIds(q.id)) invoices.push(await partial(q.id, { mode: "POSITIONS", lineIds: [id] }));
    expect(q.grossTotalCents).toBe(3581);
    expect(invoices.map((i) => i.grossTotalCents)).toEqual([1194, 1194, 1194]);
    expect(netByRate(invoices)).toEqual({ 19: 3009 });
  });

  it.each([
    [[300, 300, 400], 1005, 1005],
    [[333, 333, 334], 1001, 1999],
    [[250, 250, 250, 250], 1002, 1010],
    [[500, 500], 1001, 1001],
  ])("Anteile %j auf zwei Steuersaetze", async (shares, a, b) => {
    const q = await makeQuote([item({ unitNetPriceCents: a }), item({ unitNetPriceCents: b, taxRate: 7 })]);
    const invoices = [];
    for (const permille of shares) invoices.push(await finalizeInvoice((await partial(q.id, { mode: "PERCENT", permille })).id, opts));
    expect(netByRate(invoices)).toEqual({ 19: a, 7: b });
    await expect(partial(q.id, { mode: "PERCENT", permille: 1 })).rejects.toThrow(/uebersteigen|Betrag 0/);
  });

  it("25,5 % und Belegrabatt", async () => {
    const lines = [item({ unitNetPriceCents: 1005, taxRate: 25.5 }), item({ unitNetPriceCents: 3333 })];
    const q = await makeQuote(lines, { documentDiscountCents: 101 });
    const invoices = [];
    for (const permille of [300, 300, 400]) invoices.push(await partial(q.id, { mode: "PERCENT", permille }));
    expect(netByRate(invoices)).toEqual(await fullNets(lines, 101));
  });

  it("halbe Mengen mit festem Belegrabatt", async () => {
    const lines = [item({ unitNetPriceCents: 1001 }), item({ unitNetPriceCents: 999, taxRate: 25.5 })];
    const q = await makeQuote(lines, { documentDiscountCents: 77 });
    const ids = await lineIds(q.id);
    const invoices = [];
    for (let i = 0; i < 2; i += 1) invoices.push(await partial(q.id, { mode: "QUANTITIES", quantities: ids.map((sourceLineId) => ({ sourceLineId, quantityMilli: 500 })) }));
    expect(netByRate(invoices)).toEqual(await fullNets(lines, 77));
  });

  it("Festbetraege brutto: Rest von 50 % + Betrag", async () => {
    const q = await makeQuote([item({ unitNetPriceCents: 10_005 }), item({ unitNetPriceCents: 10_005, taxRate: 7 })]);
    const first = await partial(q.id, { mode: "PERCENT", permille: 500 });
    const rest = await partial(q.id, { mode: "GROSS_AMOUNT", amountCents: q.grossTotalCents - first.grossTotalCents });
    expect(netByRate([first, rest])).toEqual({ 19: 10_005, 7: 10_005 });
  });

  it("nach dem Storno einer Teilrechnung ist genau ihr Anteil wieder offen", async () => {
    const q = await makeQuote([item({ unitNetPriceCents: 1005 })]);
    const [a, b] = [await partial(q.id, { mode: "PERCENT", permille: 300 }), await partial(q.id, { mode: "PERCENT", permille: 300 })];
    await finalizeInvoice(a.id, opts);
    await cancelInvoice(a.id, { orgId, now: FIX });
    const c = await partial(q.id, { mode: "PERCENT", permille: 700 });
    expect(netByRate([b, c])).toEqual({ 19: 1005 });
  });

  it("echte Ueberschreitung wird weiter abgelehnt, auch um einen Prozentpunkt", async () => {
    const q = await makeQuote([item({ unitNetPriceCents: 100_000 })]);
    await partial(q.id, { mode: "PERCENT", permille: 500 });
    await expect(partial(q.id, { mode: "PERCENT", permille: 510 })).rejects.toThrow(/uebersteigen/);
    await expect(partial(q.id, { mode: "NET_AMOUNT", amountCents: 50_010 })).rejects.toThrow(/uebersteigen/);
  });
});

describe("Abschlaege decken die Gesamtleistung", () => {
  it.each([
    [[500, 500], 1001, 19],
    [[333, 333, 334], 10_001, 19],
    [[500, 500], 1003, 25.5],
    [[250, 250, 250, 250], 1002, 7],
  ])("%j auf %i Cent zu %s Prozent: Zahlbetrag 0 und bezahlt", async (shares, net, taxRate) => {
    const q = await makeQuote([item({ unitNetPriceCents: net, taxRate })]);
    const dps = [];
    for (const permille of shares) dps.push(await downpayment(q.id, { mode: "PERCENT", permille }));
    expect(netByRate(dps)).toEqual({ [taxRate]: net });
    const f = await finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts)).id, opts);
    expect(f.payableCents).toBe(0);
    expect(f.status).toBe("PAID");
    expect(f.prepaidCents).toBe(q.grossTotalCents);
  });

  it("schon ausgestellte Abschlaege mit Ueberhang von 1 Cent: Abzug hoechstens die Gesamtleistung", async () => {
    // Stand vor der Rest-Regel: beide Entwuerfe rechnen 50 % fuer sich (5,01 + 5,01 bei 10,01 EUR netto).
    const q = await makeQuote([item({ unitNetPriceCents: 1001 })]);
    const drafts = [];
    for (let i = 0; i < 2; i += 1) drafts.push(await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 500 }, opts));
    for (const d of drafts) await finalizeInvoice(d.id, opts);
    const f = await finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts)).id, opts);
    expect(f).toMatchObject({ payableCents: 0, status: "PAID", grossTotalCents: 1191 });
    const rows = await dbInternal.finalInvoiceDeduction.findMany({ where: { finalInvoiceId: f.id }, orderBy: { netCents: "desc" } });
    expect(rows.map((r) => [r.netCents, r.taxCents, r.grossCents])).toEqual([[501, 95, 596], [500, 95, 595]]);
    // Ein Storno der bezahlten Schlussrechnung ist moeglich und gibt die Abschlaege wieder frei.
    const storno = await cancelInvoice(f.id, { orgId, now: FIX });
    expect([storno.creditNote.grossTotalCents, storno.refundDueCents]).toEqual([0, 0]);
    await finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts)).id, opts);
  });

  it("Abschlaege ueber 100 % aus der Zeit vor der Pruefung lehnt weiterhin die Schlussrechnung ab", async () => {
    const q = await makeQuote([item({ unitNetPriceCents: 100_000 })]);
    const [a, b] = [500, 500].map((permille) => ({ sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille }));
    const first = await createDownpaymentInvoice(orgId, a, opts);
    await finalizeInvoice((await createDownpaymentInvoice(orgId, b, opts)).id, opts);
    await finalizeInvoice(first.id, opts);
    // Bestand nachstellen: der zweite Abschlag gehoert zu einem weiteren Beleg und wird erst nachtraeglich verknuepft.
    const other = await makeQuote([item({ unitNetPriceCents: 100_000 })]);
    const third = await finalizeInvoice((await createDownpaymentInvoice(orgId, { ...a, sourceId: other.id }, opts)).id, opts);
    await dbInternal.documentRelation.create({ data: { orgId, fromType: "INVOICE", fromId: third.id, toType: "QUOTE", toId: q.id, relationType: "DOWNPAYMENT_OF" } });
    const f = await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts);
    await expect(finalizeInvoice(f.id, opts)).rejects.toThrow(/uebersteigen/);
  });
});
