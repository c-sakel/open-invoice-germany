/**
 * Dieselbe Leistung darf nur einmal berechnet werden, gleich ueber welchen Weg: Umwandlung, Teil-, Abschlags- und
 * Schlussrechnung, direkt oder ueber einen Lieferschein.
 *
 * Eigenes Jahr 2277 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument, ConvertError } from "@/domain/document/convert";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialInvoice, PartialInvoiceError } from "@/domain/invoice/partial";
import { createDownpaymentInvoice, DownpaymentInvoiceError } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { billedLineDetails } from "@/domain/invoice/billed-quantities";
import type { CreateInvoiceInput } from "@/schemas";

const FIX = new Date("2277-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 10_000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const makeQuote = (lines = [item()], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const partial = (sourceId: string, over: Record<string, unknown>, sourceType = "QUOTE") => createPartialInvoice(orgId, { sourceType, sourceId, ...over }, opts);
const downpayment = (sourceId: string, permille: number) => createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId, mode: "PERCENT", permille }, opts);
const final = (sourceId: string) => createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId }, opts);
const finalize = (id: string) => finalizeInvoice(id, opts);
const toInvoice = async (fromId: string) => (await convertDocument(orgId, { fromType: "QUOTE", fromId, toKind: "INVOICE" }, opts)).id;
const quoteLineId = async (quoteId: string) => (await dbInternal.quoteLine.findFirstOrThrow({ where: { quoteId }, orderBy: { position: "asc" } })).id;

async function deliver(fromType: "QUOTE" | "INVOICE", fromId: string, quantities?: { sourceLineId: string; quantityMilli: number }[]) {
  const dn = await convertDocument(orgId, { fromType, fromId, toKind: "DELIVERY_NOTE", quantities }, opts);
  const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } });
  return { id: dn.id, lineIds: lines.map((l) => l.id) };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Doppelt Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  customerId = customer.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await dbInternal.documentSettings.create({ data: { orgId, taxRatesJson: "[0,7,19,25.5]" } });
});

describe("Umwandlung in eine Rechnung nach Teil-, Abschlags- oder Schlussrechnung", () => {
  it("wird bei einer Teilrechnung abgelehnt und nach deren Storno wieder erlaubt", async () => {
    const q = await makeQuote();
    const p = await partial(q.id, { mode: "PERCENT", permille: 500 });
    await expect(toInvoice(q.id)).rejects.toThrow(/Teilrechnung/);
    await finalize(p.id);
    await expect(toInvoice(q.id)).rejects.toBeInstanceOf(ConvertError);
    await cancelInvoice(p.id, { orgId, now: FIX });
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: await toInvoice(q.id) } });
    expect(inv.grossTotalCents).toBe(119_000);
  });

  it("wird bei Abschlag und Schlussrechnung abgelehnt", async () => {
    const q = await makeQuote();
    await finalize((await downpayment(q.id, 300)).id);
    await expect(toInvoice(q.id)).rejects.toThrow(/Schlussrechnung/);
    await finalize((await final(q.id)).id);
    await expect(toInvoice(q.id)).rejects.toBeInstanceOf(ConvertError);
  });

  it("wird abgelehnt, wenn ein Lieferschein des Angebots berechnet ist", async () => {
    const q = await makeQuote();
    const dn = await deliver("QUOTE", q.id);
    await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE");
    await expect(toInvoice(q.id)).rejects.toThrow(/Teilrechnung/);
  });
});

describe("Lieferschein aus bereits berechneter Leistung", () => {
  it("aus voll berechnetem Angebot: keine Teilrechnung", async () => {
    const q = await makeQuote();
    const invoiceId = await toInvoice(q.id);
    const dn = await deliver("QUOTE", q.id);
    await expect(partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE")).rejects.toBeInstanceOf(PartialInvoiceError);
    await expect(partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).rejects.toThrow(/voll berechnet/);
    // Nach dem Storno der Rechnung ist die Leistung wieder offen.
    await finalize(invoiceId);
    await cancelInvoice(invoiceId, { orgId, now: FIX });
    expect((await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE")).grossTotalCents).toBe(119_000);
  });

  it("aus einem Angebot mit Abschlag: keine Teilrechnung", async () => {
    const q = await makeQuote();
    await finalize((await downpayment(q.id, 300)).id);
    const dn = await deliver("QUOTE", q.id);
    await expect(partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE")).rejects.toThrow(/Schlussrechnung/);
  });

  it("aus festgeschriebener Rechnung: keine Teilrechnung, nach Storno wieder", async () => {
    const inv = await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines: [item()] } as unknown as CreateInvoiceInput);
    await finalize(inv.id);
    const dn = await deliver("INVOICE", inv.id);
    await expect(partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).rejects.toThrow(/bereits mit der Rechnung/);
    await cancelInvoice(inv.id, { orgId, now: FIX });
    expect((await partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).grossTotalCents).toBe(119_000);
  });

  it("aus einem Rechnungsentwurf: nur einer der beiden Wege laesst sich festschreiben", async () => {
    const make = async () => {
      const inv = await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines: [item()] } as unknown as CreateInvoiceInput);
      const dn = await deliver("INVOICE", inv.id);
      return { inv, p: await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE") };
    };
    const a = await make();
    await finalize(a.inv.id);
    await expect(finalize(a.p.id)).rejects.toThrow(/bereits mit der Rechnung/);
    const b = await make();
    await finalize(b.p.id);
    await expect(finalize(b.inv.id)).rejects.toThrow(/ueber den Lieferschein/);
  });

  it("Mengen direkt und ueber den Lieferschein zusammen hoechstens wie bestellt", async () => {
    const q = await makeQuote();
    const lineId = await quoteLineId(q.id);
    const dn = await deliver("QUOTE", q.id, [{ sourceLineId: lineId, quantityMilli: 6000 }]);
    await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE");
    expect((await billedLineDetails(orgId, q.id))[0]).toMatchObject({ billedMilli: 6000, remainingMilli: 4000 });
    await expect(partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: lineId, quantityMilli: 4001 }] })).rejects.toThrow(/Restmenge/);
    await expect(partial(q.id, { mode: "PERCENT", permille: 500 })).rejects.toThrow(/uebersteigen/);
    const rest = await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: lineId, quantityMilli: 4000 }] });
    expect(rest.netTotalCents).toBe(40_000);
  });

  it("umgekehrt: nach direkter Teilrechnung ist der Lieferschein nur noch im Rest berechenbar", async () => {
    const q = await makeQuote();
    const lineId = await quoteLineId(q.id);
    await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: lineId, quantityMilli: 5000 }] });
    const dn = await deliver("QUOTE", q.id);
    await expect(partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE")).rejects.toBeInstanceOf(PartialInvoiceError);
    await expect(partial(dn.id, { mode: "PERCENT", permille: 600 }, "DELIVERY_NOTE")).rejects.toBeInstanceOf(PartialInvoiceError);
    expect((await partial(dn.id, { mode: "PERCENT", permille: 500 }, "DELIVERY_NOTE")).netTotalCents).toBe(50_000);
  });

  it("zwei Lieferscheine mit Positions- und Belegrabatt des Angebots gehen glatt auf", async () => {
    const q = await makeQuote([item({ discountPermille: 100, unitNetPriceCents: 3_333 }), item({ description: "Kabel", unit: "C62", taxRate: 25.5, unitNetPriceCents: 777 })], { documentDiscountPermille: 50 });
    const ids = (await dbInternal.quoteLine.findMany({ where: { quoteId: q.id }, orderBy: { position: "asc" } })).map((l) => l.id);
    for (const milli of [3_000, 7_000]) {
      const dn = await deliver("QUOTE", q.id, ids.map((sourceLineId) => ({ sourceLineId, quantityMilli: milli })));
      await finalize((await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE")).id);
    }
    await expect(partial(q.id, { mode: "PERCENT", permille: 10 })).rejects.toThrow(/uebersteigen/);
  });
});

describe("Voll umgewandeltes Angebot", () => {
  it("nimmt keine Teil- und Abschlagsrechnung mehr an, nach Storno wieder", async () => {
    const q = await makeQuote();
    const id = await toInvoice(q.id);
    await expect(partial(q.id, { mode: "PERCENT", permille: 100 })).rejects.toThrow(/voll berechnet/);
    await expect(downpayment(q.id, 100)).rejects.toBeInstanceOf(DownpaymentInvoiceError);
    await finalize(id);
    await cancelInvoice(id, { orgId, now: FIX });
    expect((await partial(q.id, { mode: "PERCENT", permille: 100 })).netTotalCents).toBe(10_000);
  });
});

describe("Abschlag nach der Schlussrechnung", () => {
  it("wird bei Anlage und beim Festschreiben abgelehnt; die Nummer bleibt frei", async () => {
    const q = await makeQuote();
    await finalize((await downpayment(q.id, 300)).id);
    const late = await downpayment(q.id, 200);
    const f = await finalize((await final(q.id)).id);
    await expect(downpayment(q.id, 100)).rejects.toThrow(/Schlussrechnung/);
    await expect(finalize(late.id)).rejects.toThrow(/Schlussrechnung/);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: late.id } })).number).toBeNull();
    // Nach dem Storno der Schlussrechnung geht der Abschlag wieder und wird in der neuen abgezogen.
    await cancelInvoice(f.id, { orgId, now: FIX });
    await finalize(late.id);
    expect((await finalize((await final(q.id)).id)).payableCents).toBe(59_500);
  });

  it("ein Entwurf der Schlussrechnung sperrt nicht, er zieht den spaeteren Abschlag ab", async () => {
    const q = await makeQuote();
    await finalize((await downpayment(q.id, 300)).id);
    const f = await final(q.id);
    await finalize((await downpayment(q.id, 200)).id);
    expect((await finalize(f.id)).payableCents).toBe(59_500);
  });

  it("gleichzeitig festgeschrieben: der Abschlag ist abgezogen oder abgelehnt", async () => {
    const q = await makeQuote();
    await finalize((await downpayment(q.id, 300)).id);
    const [late, f] = [await downpayment(q.id, 200), await final(q.id)];
    const [a, b] = await Promise.allSettled([finalize(late.id), finalize(f.id)]);
    expect(b.status).toBe("fulfilled");
    const payable = (await dbInternal.invoice.findUniqueOrThrow({ where: { id: f.id } })).payableCents;
    expect(payable).toBe(a.status === "fulfilled" ? 59_500 : 83_300);
  });
});

describe("Gespeicherter Entwurf einer Teilrechnung", () => {
  it("behaelt den Bezug zur Quellposition und damit die berechnete Menge", async () => {
    const q = await makeQuote([item(), item({ description: "Kabel", unit: "C62", unitNetPriceCents: 500 })]);
    const [a, b] = await dbInternal.quoteLine.findMany({ where: { quoteId: q.id }, orderBy: { position: "asc" } });
    const p = await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: a.id, quantityMilli: 6000 }, { sourceLineId: b.id, quantityMilli: 4000 }] });
    const line = (l: (typeof p.lines)[number], over: Record<string, unknown> = {}) => ({
      lineType: "ITEM", description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate, taxCategory: l.taxCategory, ...over,
    });
    // Reihenfolge getauscht, danach Text der ersten Zeile geaendert, zusaetzliche freie Zeile.
    await updateDraftInvoice(orgId, p.id, { lines: [line(p.lines[1]), line(p.lines[0])] }, "test");
    await updateDraftInvoice(orgId, p.id, { lines: [line(p.lines[1], { description: "Kabel 3 m" }), line(p.lines[0]), line(p.lines[0], { description: "Anfahrt", unitNetPriceCents: 100 })] }, "test");
    const saved = await dbInternal.invoiceLine.findMany({ where: { invoiceId: p.id }, orderBy: { position: "asc" } });
    expect(saved.map((l) => l.sourceLineId)).toEqual([b.id, a.id, null]);
    await expect(partial(q.id, { mode: "POSITIONS", lineIds: [a.id] })).rejects.toThrow(/bereits/);
    await expect(partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: a.id, quantityMilli: 4001 }] })).rejects.toThrow(/Restmenge/);
  });
});
