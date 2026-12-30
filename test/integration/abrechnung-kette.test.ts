/**
 * Angebot und daraus erzeugte Auftragsbestaetigungen sind dieselbe Leistung: was ueber einen Beleg der Kette berechnet
 * ist, zaehlt fuer die anderen mit. Dazu die 100-%-Grenze der Abschlaege, von Hand erhoehte Teilrechnungen, der
 * angezeigte Abrechnungsstand und die erneute Umwandlung nach einem Storno.
 *
 * Eigenes Jahr 2285 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { updateDraftDocument } from "@/domain/document/update";
import { convertDocument, ConvertError } from "@/domain/document/convert";
import { billingStateFor, billingStateIndex } from "@/domain/document/billing-state";
import { remainingQuantities } from "@/domain/delivery-note/quantities";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { billedLineDetails } from "@/domain/invoice/billed-quantities";
import type { CreateInvoiceInput } from "@/schemas";

const FIX = new Date("2285-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 10_000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const cable = (over: Record<string, unknown> = {}) => item({ description: "Kabel", quantityMilli: 100_000, unit: "MTR", unitNetPriceCents: 500, ...over });
const makeQuote = (lines = [item()], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const confirm = async (quoteId: string, lines?: ReturnType<typeof item>[]) => {
  const { id } = await convertDocument(orgId, { fromType: "QUOTE", fromId: quoteId, toKind: "AUFTRAGSBESTAETIGUNG" }, opts);
  if (lines) await updateDraftDocument(orgId, id, { lines }, "test");
  return dbInternal.quote.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });
};
const partial = (sourceId: string, over: Record<string, unknown>, sourceType = "QUOTE") => createPartialInvoice(orgId, { sourceType, sourceId, ...over }, opts);
const downpayment = (sourceId: string, permille: number) => createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId, mode: "PERCENT", permille }, opts);
const final = (sourceId: string) => createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId }, opts);
const finalize = (id: string) => finalizeInvoice(id, opts);
const cancel = (id: string) => cancelInvoice(id, { orgId, now: FIX });
const toInvoice = async (fromId: string) => (await convertDocument(orgId, { fromType: "QUOTE", fromId, toKind: "INVOICE" }, opts)).id;
const lineInput = (l: { description: string; quantityMilli: number; unit: string; unitNetPriceCents: number; taxRate: number; taxCategory: string }, over: Record<string, unknown> = {}) => ({
  lineType: "ITEM", description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate, taxCategory: l.taxCategory, ...over,
});

async function deliver(fromId: string) {
  const dn = await convertDocument(orgId, { fromType: "QUOTE", fromId, toKind: "DELIVERY_NOTE" }, opts);
  const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } });
  return { id: dn.id, lineIds: lines.map((l) => l.id) };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Kette Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  customerId = customer.id;
  await ensureOrgMasterdata(dbInternal, orgId);
});

describe("Voll berechnet ueber einen Beleg der Kette", () => {
  it("AB umgewandelt: Angebot sperrt Umwandlung, Teil- und Abschlagsrechnung und nennt Beleg und Rechnung", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    const inv = await finalize(await toInvoice(ab.id));
    await expect(toInvoice(q.id)).rejects.toBeInstanceOf(ConvertError);
    await expect(toInvoice(q.id)).rejects.toThrow(new RegExp(`${ab.number}.*${inv.number}`));
    await expect(partial(q.id, { mode: "PERCENT", permille: 10 })).rejects.toThrow(/bereits berechnet/);
    await expect(partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli: 1000 }] })).rejects.toThrow(/bereits berechnet/);
    await expect(downpayment(q.id, 300)).rejects.toThrow(/bereits berechnet/);
    // Nach dem Storno ist die Leistung wieder offen.
    await cancel(inv.id);
    expect(await toInvoice(q.id)).toBeTruthy();
  });

  it("Angebot umgewandelt (auch als Entwurf): AB laesst sich nicht noch einmal berechnen", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    await toInvoice(q.id);
    await expect(toInvoice(ab.id)).rejects.toThrow(/Rechnung \(Entwurf\)/);
    await expect(partial(ab.id, { mode: "PERCENT", permille: 1000 })).rejects.toThrow(/bereits berechnet/);
  });

  it("zwei gleiche ABs: nur eine wird berechnet", async () => {
    const q = await makeQuote();
    const [a, b] = [await confirm(q.id), await confirm(q.id)];
    await toInvoice(a.id);
    await expect(toInvoice(b.id)).rejects.toThrow(new RegExp(`zu ${a.number} mit`));
  });

  it("zwei ABs ueber verschiedene Positionen: beide werden berechnet, danach ist das Angebot voll", async () => {
    const q = await makeQuote([item(), cable()]);
    const [a, b] = [await confirm(q.id, [item()]), await confirm(q.id, [cable()])];
    await finalize(await toInvoice(a.id));
    await finalize(await toInvoice(b.id));
    await expect(partial(q.id, { mode: "PERCENT", permille: 10 })).rejects.toThrow(/bereits berechnet/);
    expect((await billingStateFor(orgId, "QUOTE", q.id)).state).toBe("FULL");
  });

  it("zwei ABs ueber Teilmengen derselben Position: zusammen hoechstens die Angebotsmenge", async () => {
    const q = await makeQuote();
    const [a, b, c] = [await confirm(q.id, [item({ quantityMilli: 4000 })]), await confirm(q.id, [item({ quantityMilli: 6000 })]), await confirm(q.id, [item({ quantityMilli: 1000 })])];
    await toInvoice(a.id);
    expect(await billedLineDetails(orgId, b.id)).toMatchObject([{ billedMilli: 0, remainingMilli: 6000 }]);
    await toInvoice(b.id);
    await expect(toInvoice(c.id)).rejects.toThrow(/bereits berechnet/);
  });

  it("umbenannte Position der AB gilt als dieselbe Leistung, eine Mehrleistung bleibt berechenbar", async () => {
    const q = await makeQuote();
    const renamed = await confirm(q.id, [item({ description: "Montage vor Ort" })]);
    await toInvoice(q.id);
    await expect(toInvoice(renamed.id)).rejects.toThrow(/bereits berechnet/);

    const q2 = await makeQuote();
    const extended = await confirm(q2.id, [item(), cable()]);
    await toInvoice(q2.id);
    await expect(toInvoice(extended.id)).rejects.toThrow(/bereits berechnet/);
    const extra = await partial(extended.id, { mode: "POSITIONS", lineIds: [extended.lines[1].id] });
    expect(extra.netTotalCents).toBe(50_000);
  });

  it("groessere Menge in der AB laesst sich voll berechnen", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id, [item({ quantityMilli: 12_000 })]);
    await finalize(await toInvoice(ab.id));
    expect((await billingStateFor(orgId, "QUOTE", ab.id)).state).toBe("FULL");
  });
});

describe("Teilweise berechnet ueber einen Beleg der Kette", () => {
  it("Mengen und Anteile zaehlen gegenseitig mit, der Rest bleibt moeglich", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli: 4000 }] });
    expect(await billedLineDetails(orgId, ab.id)).toMatchObject([{ billedMilli: 4000, remainingMilli: 6000 }]);
    await expect(toInvoice(ab.id)).rejects.toThrow(/Offen ist nur noch der Rest/);
    await expect(partial(ab.id, { mode: "PERCENT", permille: 700 })).rejects.toThrow(/bereits berechnet/);
    await expect(partial(ab.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: ab.lines[0].id, quantityMilli: 6001 }] })).rejects.toThrow(/bereits berechnet/);
    await partial(ab.id, { mode: "PERCENT", permille: 600 });
    await expect(partial(ab.id, { mode: "PERCENT", permille: 10 })).rejects.toThrow(/bereits berechnet/);
  });

  it("Teilrechnung aus einem Lieferschein der AB sperrt das Angebot", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    const dn = await deliver(ab.id);
    await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE");
    await expect(toInvoice(q.id)).rejects.toThrow(new RegExp(`zu ${ab.number} mit Teilrechnung`));
    // Umgekehrt: Angebot berechnet, Lieferschein der AB nicht mehr.
    const q2 = await makeQuote();
    const dn2 = await deliver((await confirm(q2.id)).id);
    await toInvoice(q2.id);
    await expect(partial(dn2.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).rejects.toThrow(/bereits berechnet/);
  });

  it("Abschlag auf das Angebot: AB verweist auf dessen Schlussrechnung, die bleibt moeglich", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    await finalize((await downpayment(q.id, 300)).id);
    await expect(toInvoice(ab.id)).rejects.toThrow(new RegExp(`Schlussrechnung zu ${q.number}`));
    await expect(downpayment(ab.id, 300)).rejects.toThrow(/bereits berechnet/);
    const f = await finalize((await final(q.id)).id);
    expect(f.payableCents).toBe(83_300);
  });

  it("aeltere widerspruechliche Entwuerfe: nur einer laesst sich festschreiben", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    const first = await toInvoice(q.id);
    await finalize(first);
    await cancel(first);
    const viaAb = await toInvoice(ab.id);
    // Bestand vor dieser Sperre: beide Rechnungen nebeneinander.
    await dbInternal.invoice.update({ where: { id: viaAb }, data: { status: "CANCELLED" } });
    const viaQuote = await toInvoice(q.id);
    await dbInternal.invoice.update({ where: { id: viaAb }, data: { status: "DRAFT" } });
    await finalize(viaAb);
    await expect(finalize(viaQuote)).rejects.toThrow(/bereits berechnet/);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: viaQuote } })).number).toBeNull();
  });
});

describe("Grenzen beim Festschreiben eines von Hand geaenderten Entwurfs", () => {
  it("Abschlagsentwuerfe zusammen ueber 100 %: beim Anlegen und beim Festschreiben abgelehnt", async () => {
    const q = await makeQuote();
    const a = await downpayment(q.id, 600);
    await expect(downpayment(q.id, 600)).rejects.toThrow(/uebersteigen/);
    const b = await downpayment(q.id, 400);
    await updateDraftInvoice(orgId, b.id, { lines: [lineInput(b.lines[0], { unitNetPriceCents: 50_000 })] }, "test");
    await finalize(a.id);
    await expect(finalize(b.id)).rejects.toThrow(/uebersteigen/);
    await updateDraftInvoice(orgId, b.id, { lines: [lineInput(b.lines[0])] }, "test");
    await finalize(b.id);
  });

  it("Teilrechnung: Menge ueber den Rest erhoeht, Anteil ueber 100 % erhoeht", async () => {
    const q = await makeQuote();
    const a = await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli: 4000 }] });
    const b = await partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli: 6000 }] });
    await finalize(a.id);
    await updateDraftInvoice(orgId, b.id, { lines: [lineInput(b.lines[0], { quantityMilli: 7000 })] }, "test");
    await expect(finalize(b.id)).rejects.toThrow(/Menge 11 statt 10/);
    // Eine zusaetzliche freie Position ist keine Mehrmenge.
    await updateDraftInvoice(orgId, b.id, { lines: [lineInput(b.lines[0]), lineInput(b.lines[0], { description: "Anfahrt", quantityMilli: 1000 })] }, "test");
    await finalize(b.id);

    const q2 = await makeQuote();
    const p = await partial(q2.id, { mode: "PERCENT", permille: 1000 });
    await updateDraftInvoice(orgId, p.id, { lines: [lineInput(p.lines[0], { quantityMilli: 2000 })] }, "test");
    await expect(finalize(p.id)).rejects.toThrow(/uebersteigen/);
    await updateDraftInvoice(orgId, p.id, { lines: [lineInput(p.lines[0]), lineInput(p.lines[0], { description: "Versand", unitNetPriceCents: 900 })] }, "test");
    await finalize(p.id);
  });
});

describe("Entwurf nach dem Lieferschein bearbeitet", () => {
  it("Rechnungsentwurf: gelieferte Menge und Sperre bleiben erhalten", async () => {
    const inv = await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines: [item(), cable()] } as unknown as CreateInvoiceInput);
    const dn = await convertDocument(orgId, { fromType: "INVOICE", fromId: inv.id, toKind: "DELIVERY_NOTE" }, opts);
    const [a, b] = inv.lines;
    // Reihenfolge getauscht, danach Text geaendert und eine freie Position ergaenzt.
    await updateDraftInvoice(orgId, inv.id, { lines: [lineInput(b), lineInput(a)] }, "test");
    await updateDraftInvoice(orgId, inv.id, { lines: [lineInput(b, { description: "Kabel 3 m" }), lineInput(a), lineInput(a, { description: "Anfahrt", quantityMilli: 1000 })] }, "test");
    const saved = await dbInternal.invoiceLine.findMany({ where: { invoiceId: inv.id }, orderBy: { position: "asc" } });
    expect(saved.map((l) => l.id).slice(0, 2)).toEqual([b.id, a.id]);
    expect((await remainingQuantities(orgId, "INVOICE", inv.id)).map((r) => r.remainingMilli)).toEqual([0, 0, 1000]);
    await finalize((await partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).id);
    await expect(finalize(inv.id)).rejects.toThrow(/ueber den Lieferschein/);
  });

  it("Angebotsentwurf: die gelieferte Menge bleibt am Angebot", async () => {
    const q = await makeQuote();
    const dn = await deliver(q.id);
    await updateDraftDocument(orgId, q.id, { lines: [cable(), item()] }, "test");
    expect((await remainingQuantities(orgId, "QUOTE", q.id)).map((r) => r.remainingMilli)).toEqual([100_000, 0]);
    await partial(dn.id, { mode: "POSITIONS", lineIds: dn.lineIds }, "DELIVERY_NOTE");
    await expect(toInvoice(q.id)).rejects.toThrow(/Teilrechnung/);
  });
});

describe("Angezeigter Abrechnungsstand", () => {
  const states = async (id: string) => {
    const single = await billingStateFor(orgId, "QUOTE", id);
    expect((await billingStateIndex(orgId)).states.get(id) ?? "NONE").toBe(single.state);
    return single;
  };

  it("kennt Teilrechnungen aus Lieferscheinen", async () => {
    const q = await makeQuote([item(), cable()]);
    const dn = await deliver(q.id);
    const p = await partial(dn.id, { mode: "POSITIONS", lineIds: [dn.lineIds[0]] }, "DELIVERY_NOTE");
    expect(await states(q.id)).toMatchObject({ state: "PARTIAL", billedPermille: 667, invoiceIds: [p.id], viaChain: [] });
    await partial(dn.id, { mode: "POSITIONS", lineIds: [dn.lineIds[1]] }, "DELIVERY_NOTE");
    expect((await states(q.id)).state).toBe("FULL");
  });

  it("zeigt am Angebot und an der AB, was ueber den anderen Beleg berechnet ist", async () => {
    const q = await makeQuote();
    const ab = await confirm(q.id);
    const p = await finalize((await partial(ab.id, { mode: "PERCENT", permille: 400 })).id);
    expect(await states(q.id)).toMatchObject({ state: "PARTIAL", billedPermille: 400, viaChain: [{ id: ab.id, number: ab.number, invoices: [{ id: p.id, number: p.number }] }] });
    expect(await states(ab.id)).toMatchObject({ state: "PARTIAL", billedPermille: 400, viaChain: [] });
    await partial(q.id, { mode: "PERCENT", permille: 600 });
    expect((await states(ab.id)).state).toBe("FULL");
    expect((await states(q.id)).state).toBe("FULL");
  });
});

describe("Erneute Umwandlung", () => {
  it("nach dem Storno der Rechnung wieder moeglich, vorher nicht", async () => {
    const q = await makeQuote();
    const first = await finalize(await toInvoice(q.id));
    await expect(toInvoice(q.id)).rejects.toThrow(new RegExp(`bereits in eine Rechnung umgewandelt: ${first.number}`));
    await cancel(first.id);
    const second = await toInvoice(q.id);
    expect((await dbInternal.quote.findUniqueOrThrow({ where: { id: q.id } })).convertedToInvoiceId).toBe(second);
    await expect(toInvoice(q.id)).rejects.toThrow(/umgewandelt/);
  });
});
