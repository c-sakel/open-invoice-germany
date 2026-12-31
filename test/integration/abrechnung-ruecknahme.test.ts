/**
 * Ruecknahme und Grenzen der Abrechnung: Abschlag und Schlussrechnung zusammen hoechstens einmal erstattet, der Rest
 * einer Rechnung geht genau auf 0 auf, von Hand erhoehte Teilrechnungen und verlorene Lieferscheinbezuege.
 *
 * Eigenes Jahr 2286 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { updateDraftDocument } from "@/domain/document/update";
import { convertDocument } from "@/domain/document/convert";
import { remainingQuantities } from "@/domain/delivery-note/quantities";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { getCancelPreview } from "@/domain/invoice/cancel-preview";
import { creditAmountCents, openAmountCents } from "@/domain/invoice/amounts";
import { createPartialCreditNote, type PartialCreditLine } from "@/domain/invoice/credit";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import type { CreateInvoiceInput } from "@/schemas";
import type { TaxBreakdownEntry } from "@/lib/tax";

const FIX = new Date("2286-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 10_000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
type Item = ReturnType<typeof item>;
const makeQuote = (lines = [item()], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const partial = (sourceId: string, over: Record<string, unknown>, sourceType = "QUOTE") => createPartialInvoice(orgId, { sourceType, sourceId, ...over }, opts);
const finalize = (id: string) => finalizeInvoice(id, opts);
const cancel = (id: string) => cancelInvoice(id, { orgId, now: FIX });
const credit = (id: string, lines: PartialCreditLine[]) => createPartialCreditNote(id, { lines }, { orgId, now: FIX });
const toInvoice = async (fromId: string) => (await convertDocument(orgId, { fromType: "QUOTE", fromId, toKind: "INVOICE" }, opts)).id;
const invoice = async (lines: Item[], over: Record<string, unknown> = {}) =>
  createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines, ...over } as unknown as CreateInvoiceInput);
const issued = async (lines: Item[], over: Record<string, unknown> = {}) => finalize((await invoice(lines, over)).id);
const downAndFinal = async (quoteId: string, permille: number) => {
  const down = await finalize((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: quoteId, mode: "PERCENT", permille }, opts)).id);
  const final = await finalize((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: quoteId }, opts)).id);
  return { down, final };
};
const creditLine = (netCents: number, taxRate = 19, over: Partial<PartialCreditLine> = {}): PartialCreditLine => ({ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: netCents, taxRate, ...over });
const lineInput = (l: { description: string; quantityMilli: number; unit: string; unitNetPriceCents: number; taxRate: number; taxCategory: string }, over: Record<string, unknown> = {}) => ({
  lineType: "ITEM", description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate, taxCategory: l.taxCategory, ...over,
});
/** Summe aller Gutschriften und Stornos zu diesen Rechnungen (positiv), als Zahlbetrag. */
const refunded = async (...ids: string[]) =>
  (await dbInternal.invoice.findMany({ where: { correctsInvoiceId: { in: ids }, type: "CREDIT_NOTE" } })).reduce((s, c) => s + creditAmountCents(c), 0);
const deliver = async (fromType: "QUOTE" | "INVOICE", fromId: string) => {
  const dn = await convertDocument(orgId, { fromType, fromId, toKind: "DELIVERY_NOTE" }, opts);
  return { id: dn.id, lines: await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } }) };
};

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Ruecknahme Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  customerId = customer.id;
  await ensureOrgMasterdata(dbInternal, orgId);
});

describe("Abschlag und Schlussrechnung zusammen hoechstens einmal erstattet", () => {
  it("100 % Abschlag: gesperrt, solange die Schlussrechnung gilt; danach beide zurueckgenommen", async () => {
    const { down, final } = await downAndFinal((await makeQuote()).id, 1000);
    expect(final).toMatchObject({ payableCents: 0, status: "PAID" });
    await expect(cancel(down.id)).rejects.toThrow(new RegExp(`${final.number}.*zuerst die Schlussrechnung stornieren`));
    await expect(credit(down.id, [creditLine(1000)])).rejects.toThrow(new RegExp(`${final.number}.*zuerst stornieren`));
    await cancel(final.id);
    await cancel(down.id);
    expect(await refunded(down.id, final.id)).toBe(119_000);
  });

  it("100 % Abschlag, Gutschrift zur Schlussrechnung: das Storno des Abschlags erstattet nur den Rest", async () => {
    const { down, final } = await downAndFinal((await makeQuote()).id, 1000);
    const c = await credit(final.id, [creditLine(30_000)]);
    await expect(credit(down.id, [creditLine(70_100)])).rejects.toThrow(new RegExp(`${final.number}.*83300 Cent`));
    expect((await getCancelPreview(down.id, orgId)).stornoCents).toBe(83_300);
    const { creditNote } = await cancel(down.id);
    expect(creditNote.grossTotalCents).toBe(-83_300);
    expect(creditNote.notes).toContain(c.creditNote.number);
    await expect(credit(final.id, [creditLine(100)])).rejects.toThrow(/übersteig/);
    expect(await refunded(down.id, final.id)).toBe(119_000);
  });

  it("alles ueber die Schlussrechnung gutgeschrieben: der Abschlag ist mit erstattet", async () => {
    const { down, final } = await downAndFinal((await makeQuote()).id, 1000);
    await credit(final.id, [creditLine(30_000)]);
    await credit(final.id, [creditLine(70_000)]);
    await expect(cancel(down.id)).rejects.toThrow(new RegExp(`vollständig gutgeschrieben.*${final.number}`));
    expect(await refunded(down.id, final.id)).toBe(119_000);
  });

  it("90 % Abschlag, Schlussrechnung voll gutgeschrieben: keine zweite Erstattung ueber den Abschlag", async () => {
    const { down, final } = await downAndFinal((await makeQuote()).id, 900);
    await credit(final.id, [creditLine(100_000)]);
    await expect(cancel(down.id)).rejects.toThrow(new RegExp(`${final.number}`));
    await expect(credit(down.id, [creditLine(100)])).rejects.toThrow(new RegExp(`${final.number}`));
    expect(await refunded(down.id, final.id)).toBe(119_000);
  });

  it("nur der Zahlbetrag gutgeschrieben: Abschlag stornierbar, danach ist die Schlussrechnung ausgeschoepft", async () => {
    const { down, final } = await downAndFinal((await makeQuote()).id, 900);
    await credit(final.id, [creditLine(10_000)]);
    await cancel(down.id);
    await expect(credit(final.id, [creditLine(100)])).rejects.toThrow(/übersteig/);
    expect(await refunded(down.id, final.id)).toBe(119_000);
  });

  it("krumme Teilgutschriften auf beide Belege: die Steuerrundung geht mit dem Rest zurueck", async () => {
    const q = await makeQuote([item({ quantityMilli: 1000, unitNetPriceCents: 69_750, taxRate: 7 }), item({ quantityMilli: 1000, unitNetPriceCents: 11_433 })]);
    const { down, final } = await downAndFinal(q.id, 900);
    await credit(final.id, [creditLine(31_387, 7)]);
    await credit(down.id, [creditLine(31_388, 7)]);
    await credit(down.id, [creditLine(5145)]);
    await credit(final.id, [creditLine(1217)]);
    expect((await getCancelPreview(down.id, orgId)).stornoCents).toBe(13_498);
    await cancel(down.id);
    expect(await refunded(down.id, final.id)).toBe(final.grossTotalCents);
  });

  it("gilt je Steuersatz", async () => {
    const q = await makeQuote([item(), item({ description: "Buch", unit: "C62", taxRate: 7 })]);
    const { down, final } = await downAndFinal(q.id, 900);
    // Zahlbetrag 226,00 EUR; die Gutschrift von 238,00 EUR geht nur auf den 19-%-Teil.
    await credit(final.id, [creditLine(20_000)]);
    await expect(credit(down.id, [creditLine(80_100)])).rejects.toThrow(/Schlussrechnung/);
    await credit(down.id, [creditLine(90_000, 7)]);
    await expect(credit(final.id, [creditLine(10_001, 7)])).rejects.toThrow(/übersteig/);
    expect((await cancel(down.id)).creditNote.netTotalCents).toBe(-80_000);
    await credit(final.id, [creditLine(10_000, 7)]);
    expect(await refunded(down.id, final.id)).toBe(final.grossTotalCents);
  });
});

describe("Teilrechnung zum Angebot beim Festschreiben", () => {
  it("nachtraeglich erhoehte Menge oder erhoehter Preis: abgelehnt; freie Zusatzposition erlaubt", async () => {
    const q = await makeQuote([item({ quantityMilli: 1000, unitNetPriceCents: 100_000, unit: "C62" })]);
    const p = await partial(q.id, { mode: "POSITIONS", lineIds: [q.lines[0].id] });
    const save = (...lines: unknown[]) => updateDraftInvoice(orgId, p.id, { lines }, "test");
    await save(lineInput(p.lines[0], { quantityMilli: 1500 }));
    await expect(finalize(p.id)).rejects.toThrow(/Menge 1,5 statt 1/);
    await save(lineInput(p.lines[0], { unitNetPriceCents: 150_000 }));
    await expect(finalize(p.id)).rejects.toThrow(/Montage.*mehr berechnet.*150000 statt 100000.*zusaetzliche Position/);
    await save(lineInput(p.lines[0], { description: "Montage und Einweisung", unitNetPriceCents: 150_000 }));
    await expect(finalize(p.id)).rejects.toThrow(/zusaetzliche Position/);
    // Aufschlag auf den ganzen Beleg wirkt wie ein hoeherer Preis.
    await updateDraftInvoice(orgId, p.id, { lines: [lineInput(p.lines[0])], documentChargePermille: 500 }, "test");
    await expect(finalize(p.id)).rejects.toThrow(/zusaetzliche Position/);
    await updateDraftInvoice(orgId, p.id, { lines: [lineInput(p.lines[0]), lineInput(p.lines[0], { description: "Einweisung", unitNetPriceCents: 50_000 })], documentChargePermille: 0 }, "test");
    expect((await finalize(p.id)).grossTotalCents).toBe(178_500);
  });

  it("zwei Teilrechnungen: der Preis zaehlt je Menge, ein Nachlass bleibt moeglich", async () => {
    const q = await makeQuote();
    const take = (quantityMilli: number) => partial(q.id, { mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli }] });
    const [a, b] = [await take(4000), await take(6000)];
    await updateDraftInvoice(orgId, a.id, { lines: [lineInput(a.lines[0], { unitNetPriceCents: 9000 })] }, "test");
    await finalize(a.id);
    await updateDraftInvoice(orgId, b.id, { lines: [lineInput(b.lines[0], { unitNetPriceCents: 11_000 })] }, "test");
    await expect(finalize(b.id)).rejects.toThrow(/zusaetzliche Position/);
  });

  it("alter Entwurf neben der festgeschriebenen Umwandlungsrechnung: abgelehnt", async () => {
    const q = await makeQuote();
    const old = await partial(q.id, { mode: "PERCENT", permille: 1000 });
    // Bestand vor der Sperre: Umwandlung trotz offenem Entwurf.
    await dbInternal.invoice.update({ where: { id: old.id }, data: { status: "CANCELLED" } });
    const full = await finalize(await toInvoice(q.id));
    await dbInternal.invoice.update({ where: { id: old.id }, data: { status: "DRAFT" } });
    await expect(finalize(old.id)).rejects.toThrow(new RegExp(`bereits berechnet.*${full.number}`));
  });

  it("Teilrechnung aus dem Lieferschein eines Angebots: hoeherer Preis abgelehnt", async () => {
    const q = await makeQuote();
    const dn = await deliver("QUOTE", q.id);
    const p = await partial(dn.id, { mode: "POSITIONS", lineIds: [dn.lines[0].id] }, "DELIVERY_NOTE");
    await updateDraftInvoice(orgId, p.id, { lines: [lineInput(p.lines[0], { unitNetPriceCents: 15_000 })] }, "test");
    await expect(finalize(p.id)).rejects.toThrow(/zusaetzliche Position/);
  });
});

describe("Lieferschein und spaeter bearbeiteter Entwurf", () => {
  const cable = item({ description: "Kabel", quantityMilli: 100_000, unit: "MTR", unitNetPriceCents: 500 });

  it.each([
    ["Einheit", { unit: "C62" }],
    ["Steuersatz", { taxRate: 7 }],
    ["Text und Preis", { description: "Montage vor Ort", unitNetPriceCents: 12_000 }],
    ["alles", { description: "Aufbau", unitNetPriceCents: 12_000, quantityMilli: 9000, unit: "C62", taxRate: 7 }],
  ])("Rechnungsentwurf, geaendert: %s — nur ein Weg wird berechnet", async (_name, change) => {
    const inv = await invoice([item()]);
    const dn = await deliver("INVOICE", inv.id);
    await updateDraftInvoice(orgId, inv.id, { lines: [lineInput(inv.lines[0], change)] }, "test");
    await finalize((await partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).id);
    await expect(finalize(inv.id)).rejects.toThrow(/ueber den Lieferschein/);
  });

  it("eine unveraenderte Position erbt nicht den Bezug der geloeschten", async () => {
    const other = item({ description: "Anfahrt" });
    const inv = await invoice([item(), other]);
    const dn = await convertDocument(orgId, { fromType: "INVOICE", fromId: inv.id, toKind: "DELIVERY_NOTE", quantities: [{ sourceLineId: inv.lines[0].id, quantityMilli: 10_000 }] }, opts);
    await updateDraftInvoice(orgId, inv.id, { lines: [lineInput(inv.lines[1])] }, "test");
    expect((await remainingQuantities(orgId, "INVOICE", inv.id)).map((r) => r.remainingMilli)).toEqual([10_000]);
    await finalize((await partial(dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).id);
    await finalize(inv.id);
  });

  /** Bestand vor der Korrektur: die Position wurde neu angelegt, der Lieferschein zeigt ins Leere. */
  const orphan = (noteId: string, lineId: string) => dbInternal.deliveryNoteLine.updateMany({ where: { deliveryNoteId: noteId, sourceLineId: lineId }, data: { sourceLineId: `weg-${lineId}` } });

  it("verwaister Bezug zur Rechnung: beide Reihenfolgen gesperrt, Restmenge stimmt", async () => {
    const make = async () => {
      const inv = await invoice([item(), cable]);
      const dn = await deliver("INVOICE", inv.id);
      for (const l of inv.lines) await orphan(dn.id, l.id);
      return { inv, dn };
    };
    const a = await make();
    expect((await remainingQuantities(orgId, "INVOICE", a.inv.id)).map((r) => r.remainingMilli)).toEqual([0, 0]);
    const p = await partial(a.dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE");
    await finalize(p.id);
    await expect(finalize(a.inv.id)).rejects.toThrow(/ueber den Lieferschein/);

    const b = await make();
    await finalize(b.inv.id);
    await expect(partial(b.dn.id, { mode: "PERCENT", permille: 1000 }, "DELIVERY_NOTE")).rejects.toThrow(/bereits mit der Rechnung/);
  });

  it("verwaister Bezug zum Angebot: Mengen zaehlen zusammen, die Umwandlung ist gesperrt", async () => {
    const q = await makeQuote();
    const dn = await deliver("QUOTE", q.id);
    await orphan(dn.id, q.lines[0].id);
    await finalize((await partial(dn.id, { mode: "POSITIONS", lineIds: [dn.lines[0].id] }, "DELIVERY_NOTE")).id);
    await expect(toInvoice(q.id)).rejects.toThrow(/Teilrechnung/);
    await expect(partial(q.id, { mode: "PERCENT", permille: 100 })).rejects.toThrow(/Lieferscheine/);
    await expect(partial(q.id, { mode: "POSITIONS", lineIds: [q.lines[0].id] })).rejects.toThrow(/abgerechnet/);
  });

  it("Speichern des Entwurfs haengt einen verwaisten Bezug wieder an", async () => {
    const q = await makeQuote([item(), cable]);
    const dn = await deliver("QUOTE", q.id);
    for (const l of q.lines) await orphan(dn.id, l.id);
    const saved = await updateDraftDocument(orgId, q.id, { lines: [cable, item({ description: "Montage vor Ort", unitNetPriceCents: 9000 })] }, "test");
    const noteLines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id }, orderBy: { position: "asc" } });
    expect(noteLines.map((l) => l.sourceLineId)).toEqual([saved.lines[1].id, saved.lines[0].id]);
  });
});

describe("Teilgutschrift und Rest", () => {
  it("ein ueberzogener Steuersatz aus frueheren Gutschriften sperrt die uebrigen nicht", async () => {
    const inv = await issued([item({ quantityMilli: 1000 }), item({ description: "Buch", quantityMilli: 1000, taxRate: 7 })]);
    const old = await credit(inv.id, [creditLine(5000, 7)]);
    // Bestand vor der Pruefung je Satz: 120 EUR auf 100 EUR zu 7 %.
    await dbInternal.invoice.update({
      where: { id: old.creditNote.id },
      data: { netTotalCents: -12_000, taxTotalCents: -840, grossTotalCents: -12_840, taxBreakdownJson: JSON.stringify([{ taxCategory: "S", taxRate: 7, netCents: -12_000, taxCents: -840, baseNetCents: -12_000, allowanceCents: 0, chargeCents: 0 }]) },
    });
    await expect(credit(inv.id, [creditLine(100, 7)])).rejects.toThrow(/zum Steuersatz 7/);
    await credit(inv.id, [creditLine(5000)]);
  });

  const half = item({ description: "Kabel", quantityMilli: 1000, unitNetPriceCents: 1001 });
  const other = item({ description: "Montage", quantityMilli: 1000 });
  const twoHalves = async () => {
    const inv = await issued([half, other]);
    for (let i = 0; i < 2; i += 1) await credit(inv.id, [creditLine(1001, 19, { description: "Kabel", quantityMilli: 500 })]);
    return inv;
  };

  it("zwei halbe Gutschriften zu 10,01 EUR, danach Rest-Storno: genau der Rechnungsbetrag", async () => {
    for (const lines of [[half, other], [half, item({ ...other, taxRate: 7 })], [half]]) {
      const inv = await issued(lines);
      await credit(inv.id, [creditLine(1001, 19, { description: "Kabel", quantityMilli: 500 })]);
      if (lines.length > 1) await credit(inv.id, [creditLine(1001, 19, { description: "Kabel", quantityMilli: 500 })]);
      const { stornoCents } = await getCancelPreview(inv.id, orgId);
      expect(creditAmountCents((await cancel(inv.id)).creditNote)).toBe(stornoCents);
      expect(await refunded(inv.id)).toBe(inv.grossTotalCents);
    }
  });

  it("zwei halbe Gutschriften, danach die letzte Position: Rechnung geschlossen", async () => {
    const inv = await twoHalves();
    await credit(inv.id, [creditLine(10_000, 19, { description: "Montage" })]);
    expect(await refunded(inv.id)).toBe(inv.grossTotalCents);
    const after = await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect([after.status, openAmountCents(after)]).toEqual(["PAID", 0]);
    await expect(credit(inv.id, [creditLine(1)])).rejects.toThrow(/übersteig/);
  });

  it("drei Positionen einzeln: die Steuerrundung bleibt nicht als Cent stehen", async () => {
    for (const cents of [1003, 1001, 333]) {
      const lines = [0, 1, 2].map((i) => item({ description: `Teil ${i}`, quantityMilli: 1000, unitNetPriceCents: cents }));
      const inv = await issued(lines);
      for (const l of lines) await credit(inv.id, [creditLine(cents, 19, { description: l.description })]);
      expect(await refunded(inv.id)).toBe(inv.grossTotalCents);
      const notes = await dbInternal.invoice.findMany({ where: { correctsInvoiceId: inv.id } });
      expect(-notes.reduce((s, n) => s + n.grossTotalCents, 0)).toBeLessThanOrEqual(inv.grossTotalCents);
    }
  });

  it("fester Belegrabatt: ueber alle Gutschriften genau einmal", async () => {
    const lines = [0, 1, 2].map((i) => item({ description: `Teil ${i}`, quantityMilli: 1000 }));
    const inv = await issued(lines, { documentDiscountCents: 1000 });
    for (const l of lines) await credit(inv.id, [creditLine(10_000, 19, { description: l.description })]);
    const notes = await dbInternal.invoice.findMany({ where: { correctsInvoiceId: inv.id } });
    expect(notes.reduce((s, n) => s + n.documentDiscountCents, 0)).toBe(1000);
    expect(await refunded(inv.id)).toBe(inv.grossTotalCents);
  });

  it("Storno der Schlussrechnung trifft den Zahlbetrag genau, auch wenn er netto nicht erreichbar ist", async () => {
    const { final } = await downAndFinal((await makeQuote([item({ quantityMilli: 1000, unitNetPriceCents: 246_900 })])).id, 500);
    expect(final.payableCents).toBe(146_905);
    expect(creditAmountCents((await cancel(final.id)).creditNote)).toBe(146_905);
  });

  it("schon ausgestellte Gutschriften mit Ueberhang von 1 Cent: Rest-Storno moeglich", async () => {
    const inv = await issued([half, item({ ...other, taxRate: 7 })]);
    const c = await credit(inv.id, [creditLine(1001)]);
    const row: TaxBreakdownEntry = { taxCategory: "S", taxRate: 19, netCents: -1002, taxCents: -190, baseNetCents: -1002, allowanceCents: 0, chargeCents: 0 };
    await dbInternal.invoice.update({ where: { id: c.creditNote.id }, data: { netTotalCents: -1002, grossTotalCents: -1192, taxBreakdownJson: JSON.stringify([row]) } });
    await cancel(inv.id);
    expect(await refunded(inv.id)).toBe(inv.grossTotalCents);
  });
});

describe("Teilrechnung ueber eine Position mit Belegrabatt", () => {
  it("die erste Teilrechnung geht nicht an 1 Cent Rundung verloren", async () => {
    const q = await makeQuote([item({ quantityMilli: 4000, unitNetPriceCents: 1001 }), item({ description: "Buch", quantityMilli: 7000, unitNetPriceCents: 799, taxRate: 7 })], { documentDiscountPermille: 100 });
    const a = await finalize((await partial(q.id, { mode: "POSITIONS", lineIds: [q.lines[0].id] })).id);
    expect(a.netTotalCents).toBe(3603);
    const b = await finalize((await partial(q.id, { mode: "POSITIONS", lineIds: [q.lines[1].id] })).id);
    expect(a.grossTotalCents + b.grossTotalCents).toBe(q.grossTotalCents);
  });
});
