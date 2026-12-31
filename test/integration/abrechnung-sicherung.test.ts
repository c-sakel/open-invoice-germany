/**
 * Dritte Runde zur Abrechnungskette: alte Entwuerfe neben Abschlag oder Umwandlung, Lieferscheine aus (stornierten)
 * Rechnungen, Grenzen je Steuersatz und der Belegrabatt einer Teilrechnung aus dem Lieferschein.
 *
 * Eigenes Jahr 2288 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument } from "@/domain/document/convert";
import { assertWithinService, loadQuoteChains } from "@/domain/invoice/chain-billing";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import type { CreateInvoiceInput } from "@/schemas";

const FIX = new Date("2288-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 10_000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const book = (over: Record<string, unknown> = {}) => item({ description: "Handbuch", unit: "C62", taxRate: 7, ...over });
const makeQuote = (lines = [item()], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const partial = (sourceId: string, over: Record<string, unknown>, sourceType = "QUOTE") => createPartialInvoice(orgId, { sourceType, sourceId, ...over }, opts);
const downpayment = (sourceId: string, over: Record<string, unknown>) => createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId, ...over }, opts);
const final = (sourceId: string) => createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId }, opts);
const finalize = (id: string) => finalizeInvoice(id, opts);
const cancel = (id: string) => cancelInvoice(id, { orgId, now: FIX });
const toInvoice = async (fromId: string) => (await convertDocument(orgId, { fromType: "QUOTE", fromId, toKind: "INVOICE" }, opts)).id;
const deliver = async (fromType: "QUOTE" | "INVOICE", fromId: string, quantities?: { sourceLineId: string; quantityMilli: number }[]) => {
  const dn = await convertDocument(orgId, { fromType, fromId, toKind: "DELIVERY_NOTE", quantities }, opts);
  const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } });
  return { id: dn.id, lines, bill: () => partial(dn.id, { mode: "POSITIONS", lineIds: lines.map((l) => l.id) }, "DELIVERY_NOTE") };
};
const setStatus = (id: string, status: string) => dbInternal.invoice.update({ where: { id }, data: { status } });
/** Bestand vor den Sperren: `id` bleibt als Entwurf liegen, waehrend `other` entsteht. */
const beside = async <T>(id: string, other: () => Promise<T>): Promise<T> => {
  await setStatus(id, "CANCELLED");
  const result = await other();
  await setStatus(id, "DRAFT");
  return result;
};

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Sicherung Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  customerId = customer.id;
  await ensureOrgMasterdata(dbInternal, orgId);
});

describe("Alter Entwurf am selben Angebot", () => {
  it("Umwandlung neben festgeschriebenem Abschlag, auch mit Entwurf der Schlussrechnung", async () => {
    const q = await makeQuote();
    const converted = await toInvoice(q.id);
    const down = await beside(converted, async () => finalize((await downpayment(q.id, { mode: "PERCENT", permille: 300 })).id));
    await expect(finalize(converted)).rejects.toThrow(new RegExp(`bereits berechnet.*${down.number}.*Schlussrechnung`));
    const f = await beside(converted, () => final(q.id));
    await finalize(f.id);
    await expect(finalize(converted)).rejects.toThrow(/bereits berechnet/);
  });

  it("Schlussrechnung und Abschlag neben der festgeschriebenen Umwandlung", async () => {
    const q = await makeQuote();
    const down = await finalize((await downpayment(q.id, { mode: "PERCENT", permille: 300 })).id);
    const late = await downpayment(q.id, { mode: "PERCENT", permille: 100 });
    const f = await final(q.id);
    await cancel(down.id);
    const converted = await beside(late.id, () => beside(f.id, async () => finalize(await toInvoice(q.id))));
    await expect(finalize(f.id)).rejects.toThrow(new RegExp(`bereits berechnet.*${converted.number}`));
    await expect(finalize(late.id)).rejects.toThrow(new RegExp(`bereits berechnet.*${converted.number}`));
  });
});

describe("Lieferschein aus einer Rechnung zum Angebot, die Rechnung ist storniert", () => {
  const setup = async (lines = [item()]) => {
    const q = await makeQuote(lines);
    const inv = await finalize(await toInvoice(q.id));
    const dn = await deliver("INVOICE", inv.id);
    await cancel(inv.id);
    return { q, dn };
  };

  it("Lieferschein zuerst: Angebot und AB sind gesperrt, nach dem Storno wieder offen", async () => {
    const { q, dn } = await setup();
    const p = await finalize((await dn.bill()).id);
    await expect(toInvoice(q.id)).rejects.toThrow(new RegExp(`bereits berechnet.*${p.number}`));
    await expect(partial(q.id, { mode: "PERCENT", permille: 100 })).rejects.toThrow(/uebersteigen/);
    await expect(downpayment(q.id, { mode: "PERCENT", permille: 100 })).rejects.toThrow(/bereits berechnet/);
    await cancel(p.id);
    await finalize(await toInvoice(q.id));
  });

  it("Angebot zuerst: der Lieferschein ist gesperrt", async () => {
    const { q, dn } = await setup();
    const again = await finalize(await toInvoice(q.id));
    await expect(dn.bill()).rejects.toThrow(new RegExp(`bereits berechnet.*${again.number}`));
    await expect(partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).rejects.toThrow(/bereits berechnet/);
  });

  it("beide als Entwurf: nur einer laesst sich festschreiben", async () => {
    for (const first of ["note", "quote"]) {
      const { q, dn } = await setup();
      const viaNote = await dn.bill();
      const converted = await beside(viaNote.id, () => toInvoice(q.id));
      const [a, b] = first === "note" ? [viaNote.id, converted] : [converted, viaNote.id];
      await finalize(a);
      await expect(finalize(b)).rejects.toThrow(/bereits berechnet/);
    }
  });

  it("Teilmenge: der Rest bleibt ueber das Angebot berechenbar, eine freie Position der Rechnung zaehlt nicht mit", async () => {
    const q = await makeQuote();
    const draft = await dbInternal.invoice.findUniqueOrThrow({ where: { id: await toInvoice(q.id) }, include: { lines: true } });
    await updateDraftInvoice(orgId, draft.id, { lines: [item(), item({ description: "Versand", quantityMilli: 1000, unitNetPriceCents: 5000, unit: "C62" })] }, "test");
    const inv = await finalize(draft.id);
    const lines = await dbInternal.invoiceLine.findMany({ where: { invoiceId: inv.id }, orderBy: { position: "asc" } });
    const dn = await deliver("INVOICE", inv.id, [{ sourceLineId: lines[0].id, quantityMilli: 4000 }, { sourceLineId: lines[1].id, quantityMilli: 1000 }]);
    await cancel(inv.id);
    expect((await finalize((await dn.bill()).id)).netTotalCents).toBe(45_000);
    const rest = { sourceLineId: q.lines[0].id };
    await expect(partial(q.id, { mode: "QUANTITIES", quantities: [{ ...rest, quantityMilli: 6001 }] })).rejects.toThrow(/uebersteigen|statt/);
    expect((await finalize((await partial(q.id, { mode: "QUANTITIES", quantities: [{ ...rest, quantityMilli: 6000 }] })).id)).netTotalCents).toBe(60_000);
  });

  it("Lieferschein aus einem Rechnungsentwurf: wie bisher bleibt einer der beiden Wege", async () => {
    const q = await makeQuote();
    const converted = await toInvoice(q.id);
    const dn = await deliver("INVOICE", converted);
    await finalize((await dn.bill()).id);
    await expect(finalize(converted)).rejects.toThrow(/ueber den Lieferschein/);
  });

  it("Lieferschein aus einer Teilrechnung ueber einen Anteil", async () => {
    const q = await makeQuote();
    const share = await finalize((await partial(q.id, { mode: "PERCENT", permille: 300 })).id);
    const dn = await deliver("INVOICE", share.id);
    await cancel(share.id);
    await finalize((await dn.bill()).id);
    await expect(toInvoice(q.id)).rejects.toThrow(/bereits berechnet/);
    await finalize((await partial(q.id, { mode: "NET_AMOUNT", amountCents: 70_000 })).id);
    await expect(partial(q.id, { mode: "NET_AMOUNT", amountCents: 100 })).rejects.toThrow(/uebersteig/);
  });

  it.each(["Abschlag", "Teilrechnung aus dem Bestand"])("umbenannter Anteil: %s zaehlt auch ueber den Lieferschein zum Angebot", async (kind) => {
    const q = await makeQuote();
    const share = kind === "Abschlag" ? await downpayment(q.id, { mode: "PERCENT", permille: 300 }) : await partial(q.id, { mode: "PERCENT", permille: 300 });
    // Vor dieser Fassung blieb beim Umbenennen kein Bezug zum Angebot stehen.
    await dbInternal.invoiceLine.updateMany({ where: { invoiceId: share.id }, data: { description: "Erste Rate", sourceLineId: null } });
    await finalize(share.id);
    const dn = await deliver("INVOICE", share.id);
    await cancel(share.id);
    const viaNote = await dn.bill();
    await expect(partial(q.id, { mode: "NET_AMOUNT", amountCents: 80_000 })).rejects.toThrow(/uebersteig/);
    const old = await beside(viaNote.id, () => partial(q.id, { mode: "NET_AMOUNT", amountCents: 80_000 }));
    await finalize(viaNote.id);
    await expect(finalize(old.id)).rejects.toThrow(/uebersteigen/);
  });
});

describe("Grenze je Steuersatz", () => {
  it("Abschlag nach einer Teilgutschrift zu nur einem Satz", async () => {
    const q = await makeQuote([item(), book()]);
    const down = await finalize((await downpayment(q.id, { mode: "PERCENT", permille: 900 })).id);
    const old = await downpayment(q.id, { mode: "PERCENT", permille: 100 });
    await updateDraftInvoice(orgId, old.id, { lines: old.lines.map((l) => ({ ...item(), description: l.description, unit: "C62", quantityMilli: 1000, taxRate: l.taxRate, unitNetPriceCents: 40_000 })) }, "test");
    await createPartialCreditNote(down.id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 90_000, taxRate: 7 }] }, { orgId, now: FIX });
    await expect(finalize(old.id)).rejects.toThrow(/zu 19.*130000 Cent.*uebersteigen/);
    await setStatus(old.id, "CANCELLED");
    await expect(downpayment(q.id, { mode: "PERCENT", permille: 400 })).rejects.toThrow(/zu 19.*130000 Cent.*uebersteigen.*festen Betrag/);
    // Ein fester Betrag geht auf die offenen Saetze.
    const rest = await finalize((await downpayment(q.id, { mode: "AMOUNT", amountCents: 80_000, amountIsGross: false })).id);
    expect(rest.lines.map((l) => [l.taxRate, l.lineNetCents]).sort()).toEqual([[19, 7273], [7, 72_727]]);
    expect((await finalize((await final(q.id)).id)).payableCents).toBe(Math.round(2727 * 1.19) + Math.round(27_273 * 1.07));
  });

  it("Prozent zum Angebot und Mengen ueber den Lieferschein", async () => {
    const q = await makeQuote([item(), book()]);
    const dn = await deliver("QUOTE", q.id, [{ sourceLineId: q.lines[1].id, quantityMilli: 10_000 }]);
    const half = await partial(q.id, { mode: "PERCENT", permille: 500 });
    await expect(dn.bill()).rejects.toThrow(/150000 Cent netto zu 7.*100000 Cent netto/);
    // Zwei alte Entwuerfe: nur einer laesst sich festschreiben.
    const viaNote = await beside(half.id, () => dn.bill());
    await finalize(half.id);
    await expect(finalize(viaNote.id)).rejects.toThrow(/zu 7.*uebersteigen/);
    await cancel(half.id);
    await finalize(viaNote.id);
    await expect(partial(q.id, { mode: "PERCENT", permille: 500 })).rejects.toThrow(/zu 7.*Lieferscheine.*uebersteigen/);
    // Der Rest gehoert ganz zu 19 %: zusammen genau die Steuer des Angebots.
    const rest = await finalize((await partial(q.id, { mode: "NET_AMOUNT", amountCents: 100_000 })).id);
    expect(rest.taxTotalCents + 7000).toBe(q.taxTotalCents);
  });

  it("umbenannte Anteilsposition zaehlt weiter zum Angebot, eine freie Position nicht", async () => {
    const q = await makeQuote([item(), book()]);
    const p = await partial(q.id, { mode: "PERCENT", permille: 1000 });
    const input = p.lines.map((l) => ({ ...item(), description: l.description, unit: l.unit, quantityMilli: l.quantityMilli, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate }));
    await updateDraftInvoice(orgId, p.id, { lines: [{ ...input[0], description: "Schlussrate" }, input[1], item({ description: "Versand", unitNetPriceCents: 500, quantityMilli: 1000 })] }, "test");
    await finalize(p.id);
    const dn = await deliver("QUOTE", q.id, [{ sourceLineId: q.lines[0].id, quantityMilli: 1000 }]);
    await expect(dn.bill()).rejects.toThrow(/zu 19.*uebersteigen/);
  });
});

describe("Letzte Sicherung", () => {
  it("greift auch ohne die Einzelpruefungen: zwei festgeschriebene Rechnungen ueber dieselbe Leistung", async () => {
    const q = await makeQuote([item(), book()]);
    const converted = await toInvoice(q.id);
    const share = await beside(converted, () => partial(q.id, { mode: "PERCENT", permille: 100 }));
    const check = async (id: string): Promise<void> => {
      const [chain] = await loadQuoteChains(dbInternal, orgId, [q.id]);
      await dbInternal.$transaction((tx) => assertWithinService(tx, orgId, chain, id, (m) => new Error(m)));
    };
    await check(converted);
    await check(share.id);
    await setStatus(share.id, "FINALIZED");
    await expect(check(converted)).rejects.toThrow(/110000 Cent netto zu 19.*vereinbart sind 100000 Cent/);
  });
});

describe("Belegrabatt in der Teilrechnung aus dem Lieferschein", () => {
  it("Prozentrabatt: Positionen, Mengen und Anteil; ein Entwurf ohne den Rabatt wird abgelehnt", async () => {
    const q = await makeQuote([item({ quantityMilli: 9000, unitNetPriceCents: 1000 })], { documentDiscountPermille: 100 });
    const dn = await deliver("QUOTE", q.id);
    const p = await dn.bill();
    expect([p.netTotalCents, p.documentDiscountPermille]).toEqual([8100, 100]);
    await updateDraftInvoice(orgId, p.id, { documentDiscountPermille: 0 }, "test");
    await expect(finalize(p.id)).rejects.toThrow(/9000 statt 8100 Cent/);
    await setStatus(p.id, "CANCELLED");
    const half = await finalize((await partial(dn.id, { mode: "PERCENT", permille: 500 }, "DELIVERY_NOTE")).id);
    expect(half.netTotalCents).toBe(4050);
    expect((await finalize((await partial(dn.id, { mode: "PERCENT", permille: 500 }, "DELIVERY_NOTE")).id)).netTotalCents).toBe(4050);
  });

  it("Betragsrabatt und Aufschlag anteilig, der letzte Abruf trifft den Rest", async () => {
    const q = await makeQuote([item({ quantityMilli: 9000 }), book({ quantityMilli: 3000 })], { documentDiscountCents: 1000, documentChargeCents: 501 });
    const take = (quantityMilli: number) => q.lines.map((l) => ({ sourceLineId: l.id, quantityMilli: (l.quantityMilli * quantityMilli) / 3000 }));
    const [a, b] = [await deliver("QUOTE", q.id, take(1000)), await deliver("QUOTE", q.id, take(1000))];
    const invoices = [await finalize((await a.bill()).id), await finalize((await partial(b.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).id)];
    invoices.push(await finalize((await partial(q.id, { mode: "QUANTITIES", quantities: take(1000) })).id));
    expect(invoices[0]).toMatchObject({ documentDiscountCents: 333, documentChargeCents: 167 });
    const total = invoices.reduce((s, i) => s + i.netTotalCents, 0);
    expect(Math.abs(total - q.netTotalCents)).toBeLessThanOrEqual(1);
  });

  it("nur ueber Lieferscheine in drei Abrufen: genau der Rabatt des Angebots", async () => {
    const q = await makeQuote([item({ quantityMilli: 3000 })], { documentDiscountCents: 1000 });
    const nets: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const dn = await deliver("QUOTE", q.id, [{ sourceLineId: q.lines[0].id, quantityMilli: 1000 }]);
      nets.push((await finalize((await dn.bill()).id)).netTotalCents);
    }
    expect(nets).toEqual([9667, 9666, 9667]);
  });

  it("aus der AB und aus einer stornierten Rechnung zum Angebot", async () => {
    const over = { documentDiscountPermille: 100 };
    const q = await makeQuote([item()], over);
    const ab = await convertDocument(orgId, { fromType: "QUOTE", fromId: q.id, toKind: "AUFTRAGSBESTAETIGUNG" }, opts);
    expect((await finalize((await (await deliver("QUOTE", ab.id)).bill()).id)).netTotalCents).toBe(90_000);
    const inv = await finalize(await toInvoice((await makeQuote([item()], over)).id));
    const dn = await deliver("INVOICE", inv.id);
    await cancel(inv.id);
    expect((await finalize((await dn.bill()).id)).netTotalCents).toBe(90_000);
    // Rechnung ohne Angebot, fester Rabatt.
    const plain = await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines: [item()], documentDiscountCents: 500 } as unknown as CreateInvoiceInput);
    expect((await finalize((await (await deliver("INVOICE", plain.id)).bill()).id)).netTotalCents).toBe(99_500);
  });

  it("weitere Position oder anderer Preis im Lieferschein: der Rabatt gilt nur fuer die Angebotspositionen", async () => {
    const q = await makeQuote([item(), book()], { documentDiscountPermille: 100 });
    const source = { sourceType: "QUOTE" as const, sourceId: q.id };
    const dn = await createDeliveryNote(orgId, {
      customerId, ...source,
      lines: [
        { description: "Montage", quantityMilli: 10_000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, ...source, sourceLineId: q.lines[0].id },
        { description: "Handbuch", quantityMilli: 10_000, unit: "C62", unitNetPriceCents: 12_000, taxRate: 7, ...source, sourceLineId: q.lines[1].id },
        { description: "Versand", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19 },
      ],
    }, opts);
    const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } });
    const p = await finalize((await partial(dn.id, { mode: "POSITIONS", lineIds: lines.map((l) => l.id) }, "DELIVERY_NOTE")).id);
    expect(p.lines.map((l) => l.lineNetCents)).toEqual([90_000, 120_000, 1000]);
    expect(p.netTotalCents).toBe(211_000);
  });
});
