/**
 * Kleiner Lagerbestand: genau ein Abgang je berechneter Menge ueber alle Belegwege, Rueckbuchung bei Storno und
 * Teilgutschrift, Handbuchungen, Lagerorte, Mandantentrennung. Eigenes Jahr 2291 (Invoice.number global eindeutig).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { updateDraftDocument } from "@/domain/document/update";
import { convertDocument } from "@/domain/document/convert";
import { duplicateDocument } from "@/domain/document/duplicate";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { createDraftInvoice } from "@/domain/invoice/create";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { collectFinalizeWarnings } from "@/domain/invoice/finalize-warnings";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { createRecurring } from "@/domain/recurring/create";
import { runDueRecurring } from "@/domain/recurring/run";
import { createProduct, updateProduct } from "@/domain/product/save";
import { bookStock } from "@/domain/stock/book";
import { lowStockProductIds, recentMovements, stockInUse, stockLevel } from "@/domain/stock/levels";
import { createLocationSeries, locationContents, saveLocation, setLocationArchived } from "@/domain/stock/locations";
import { resolveScan } from "@/domain/stock/scan";
import { createInvoiceSchema } from "@/schemas";

const FIX = new Date("2291-05-01T10:00:00.000Z");
const opts = { now: FIX, actor: "test" };
const ACTOR = { actor: "test" };

let orgId: string;
let customerId: string;
let foreignOrgId: string;

async function makeOrg(name: string) {
  const org = await dbInternal.organization.create({
    data: { legalName: name, addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  return org.id;
}

beforeAll(async () => {
  orgId = await makeOrg("Lager Test GmbH");
  foreignOrgId = await makeOrg("Fremde Lager GmbH");
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Muster Kunde AG", email: "kunde@example.org", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
});

let n = 0;
/** Artikel mit Bestandsfuehrung und 10 Stueck Anfangsbestand (ohne Ort). */
async function tracked(over: Record<string, unknown> = {}, start = 10_000) {
  n += 1;
  const p = await createProduct(orgId, { name: `Schraube ${n}`, netPriceCents: 1000, articleNumber: `LG-${n}`, trackStock: true, ...over });
  if (start > 0) await bookStock(orgId, p.id, { type: "COUNT", quantityMilli: start, locationId: null }, ACTOR);
  return p;
}
const stock = async (id: string) => (await stockLevel(orgId, id)).totalMilli;
const line = (productId: string | undefined, over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, productId, description: "Schraube", quantityMilli: 2000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const draft = (lines: unknown[], over: Record<string, unknown> = {}) => createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, taxScheme: "REGULAR", deliveryDate: FIX, lines, ...over }), opts);
const invoice = async (lines: unknown[]) => finalizeInvoice((await draft(lines)).id, opts);
const quote = (lines: unknown[]) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines }, opts);
const movements = (productId: string) => dbInternal.stockMovement.findMany({ where: { orgId, productId }, orderBy: { createdAt: "asc" } });

describe("Verkauf", () => {
  it("Entwurf bucht nichts, Festschreiben genau einmal, mit Verweis auf Beleg und Position", async () => {
    const p = await tracked();
    const d = await draft([line(p.id, { quantityMilli: 1500 }), line(p.id, { quantityMilli: 500 }), { ...line(undefined), description: "Montage" }]);
    expect(await stock(p.id)).toBe(10_000);
    const inv = await finalizeInvoice(d.id, opts);
    expect(await stock(p.id)).toBe(8000);
    const sales = (await movements(p.id)).filter((m) => m.reason === "SALE");
    expect(sales.map((m) => [m.quantityMilli, m.invoiceId])).toEqual([[-1500, inv.id], [-500, inv.id]]);
    expect(sales.map((m) => m.dedupeKey)).toEqual(inv.lines.slice(0, 2).map((l) => `SALE:${l.id}`));
    await expect(finalizeInvoice(d.id, opts)).rejects.toThrow();
    expect(await stock(p.id)).toBe(8000);
  });

  it("ohne Schalter, bei abweichender Einheit und ohne Artikelbezug bleibt der Bestand", async () => {
    const off = await createProduct(orgId, { name: "Ohne Bestand", netPriceCents: 100 });
    expect(off.trackStock).toBe(false);
    const p = await tracked();
    const d = await draft([line(off.id), line(p.id, { unit: "XBX" }), line(undefined, { articleNumber: p.articleNumber })]);
    expect((await collectFinalizeWarnings(orgId, d.id)).map((w) => w.code)).toContain("lager-einheit");
    await finalizeInvoice(d.id, opts);
    expect(await dbInternal.stockMovement.count({ where: { productId: off.id } })).toBe(0);
    expect(await stock(p.id)).toBe(10_000);
  });

  it("unter null: die Rechnung geht durch, der Hinweis nennt den Artikel", async () => {
    const p = await tracked({}, 1000);
    const d = await draft([line(p.id)]);
    const w = (await collectFinalizeWarnings(orgId, d.id)).find((x) => x.code === "lager-leer");
    expect(w?.message).toContain(p.name);
    expect((await finalizeInvoice(d.id, opts)).number).toBeTruthy();
    expect(await stock(p.id)).toBe(-1000);
  });

  it("atomar per API (Anlage samt Festschreiben) bucht und warnt ebenso, genau ausreichender Bestand warnt nicht", async () => {
    const p = await tracked({}, 2000);
    const run = () => createInvoiceComplete(orgId, createInvoiceSchema.parse({ customerId, taxScheme: "REGULAR", deliveryDate: FIX, lines: [line(p.id)] }), { actor: "api", createdBy: "api", now: FIX });
    expect((await run()).warnings.join(" ")).not.toContain("Lagerbestand");
    expect(await stock(p.id)).toBe(0);
    expect((await run()).warnings.join(" ")).toContain("Lagerbestand unter null");
    expect(await stock(p.id)).toBe(-2000);
  });

  it("Abo-Lauf bucht je erzeugter Rechnung", async () => {
    const p = await tracked();
    await createRecurring(orgId, { customerId, title: "Nachschub", interval: "MONTHLY", nextRunDate: new Date("2291-04-01T00:00:00Z"), autoFinalize: true, taxScheme: "REGULAR", currency: "EUR", lines: [line(p.id)] } as never);
    await runDueRecurring({ now: new Date("2291-04-01T10:00:00Z") });
    const sales = (await movements(p.id)).filter((m) => m.reason === "SALE");
    expect(sales.length).toBeGreaterThan(0);
    expect(await stock(p.id)).toBe(10_000 - sales.length * 2000);
    expect(new Set(sales.map((s) => s.invoiceId)).size).toBe(sales.length);
  });

  it("eine Artikel-Id einer anderen Firma bucht nichts", async () => {
    const foreign = await createProduct(foreignOrgId, { name: "Fremd", netPriceCents: 100, trackStock: true });
    await invoice([line(foreign.id)]);
    expect(await dbInternal.stockMovement.count({ where: { productId: foreign.id } })).toBe(0);
  });
});

describe("Belegkette: jede Menge nur einmal", () => {
  it("Angebot, AB und Lieferschein buchen nichts, erst die Rechnung; der Artikel bleibt durch die Kette erhalten", async () => {
    const p = await tracked();
    const q = await quote([line(p.id)]);
    await updateDraftDocument(orgId, q.id, { lines: [line(p.id, { quantityMilli: 3000 })] }, "test");
    const ab = await convertDocument(orgId, { fromType: "QUOTE", fromId: q.id, toKind: "AUFTRAGSBESTAETIGUNG" }, opts);
    await convertDocument(orgId, { fromType: "QUOTE", fromId: ab.id, toKind: "DELIVERY_NOTE" }, opts);
    expect(await stock(p.id)).toBe(10_000);
    const inv = await convertDocument(orgId, { fromType: "QUOTE", fromId: ab.id, toKind: "INVOICE" }, opts);
    expect(await stock(p.id)).toBe(10_000);
    await finalizeInvoice(inv.id, opts);
    expect(await stock(p.id)).toBe(7000);
    await convertDocument(orgId, { fromType: "INVOICE", fromId: inv.id, toKind: "DELIVERY_NOTE" }, opts);
    expect(await stock(p.id)).toBe(7000);
  });

  it("Proforma bucht nichts, eine Kopie fuehrt den Artikel weiter", async () => {
    const p = await tracked();
    await createBusinessDocument(orgId, { kind: "PROFORMA", customerId, taxScheme: "REGULAR", lines: [line(p.id)] }, opts);
    const q = await quote([line(p.id)]);
    const copy = await duplicateDocument(orgId, "QUOTE", q.id, "test");
    expect((await dbInternal.quoteLine.findFirstOrThrow({ where: { quoteId: copy.id } })).productId).toBe(p.id);
    expect(await stock(p.id)).toBe(10_000);
  });

  it("Rechnung aus Lieferscheinen (aus Angebot und von Hand) bucht die berechnete Menge", async () => {
    const p = await tracked();
    const q = await quote([line(p.id, { quantityMilli: 4000 })]);
    const dn = await convertDocument(orgId, { fromType: "QUOTE", fromId: q.id, toKind: "DELIVERY_NOTE", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli: 1000 }] }, opts);
    const manual = await createDeliveryNote(orgId, { customerId, lines: [{ description: "Schraube", productId: p.id, quantityMilli: 2000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19 }] }, opts);
    for (const [id, expected] of [[dn.id, 9000], [manual.id, 7000]] as const) {
      const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: id } });
      const inv = await createPartialInvoice(orgId, { sourceType: "DELIVERY_NOTE", sourceId: id, mode: "POSITIONS", lineIds: lines.map((l) => l.id) }, opts);
      await finalizeInvoice(inv.id, opts);
      expect(await stock(p.id)).toBe(expected);
    }
  });

  it("Lieferschein aus der Zeit vor dem Artikelbezug: der Artikel kommt aus der Quellposition", async () => {
    const p = await tracked();
    const q = await quote([line(p.id)]);
    const dn = await convertDocument(orgId, { fromType: "QUOTE", fromId: q.id, toKind: "DELIVERY_NOTE" }, opts);
    await dbInternal.deliveryNoteLine.updateMany({ where: { deliveryNoteId: dn.id }, data: { productId: null } });
    const lines = await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: dn.id } });
    await finalizeInvoice((await createPartialInvoice(orgId, { sourceType: "DELIVERY_NOTE", sourceId: dn.id, mode: "POSITIONS", lineIds: lines.map((l) => l.id) }, opts)).id, opts);
    expect(await stock(p.id)).toBe(8000);
  });

  it("Teilrechnungen ueber Mengen buchen je ihre Menge, Anteilsrechnungen nichts", async () => {
    const p = await tracked();
    const q = await quote([line(p.id, { quantityMilli: 5000 })]);
    for (const [quantityMilli, expected] of [[2000, 8000], [3000, 5000]]) {
      await finalizeInvoice((await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "QUANTITIES", quantities: [{ sourceLineId: q.lines[0].id, quantityMilli }] }, opts)).id, opts);
      expect(await stock(p.id)).toBe(expected);
    }
    const share = await quote([line(p.id)]);
    for (const permille of [500, 500]) await finalizeInvoice((await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: share.id, mode: "PERCENT", permille }, opts)).id, opts);
    expect(await stock(p.id)).toBe(5000);
  });

  it("Abschlag bucht nichts, die Schlussrechnung die volle Menge; ihr Storno bringt alles zurueck", async () => {
    const p = await tracked();
    const q = await quote([line(p.id, { quantityMilli: 4000 })]);
    await finalizeInvoice((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 300 }, opts)).id, opts);
    expect(await stock(p.id)).toBe(10_000);
    const final = await finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts)).id, opts);
    expect(await stock(p.id)).toBe(6000);
    await cancelInvoice(final.id, { orgId, now: FIX });
    expect(await stock(p.id)).toBe(10_000);
  });
});

describe("Storno und Teilgutschrift", () => {
  const credit = (id: string, lines: Record<string, unknown>[]) => createPartialCreditNote(id, { lines: lines as never }, { orgId, now: FIX, actor: "test" });

  it("Storno bucht einmal zurueck, auch wenn der Artikel inzwischen keinen Bestand mehr fuehrt", async () => {
    const p = await tracked();
    const inv = await invoice([line(p.id)]);
    await updateProduct(orgId, p.id, { trackStock: false });
    await cancelInvoice(inv.id, { orgId, now: FIX });
    expect(await stock(p.id)).toBe(10_000);
    await expect(cancelInvoice(inv.id, { orgId, now: FIX })).rejects.toThrow();
    expect(await stock(p.id)).toBe(10_000);
  });

  it("war beim Verkauf kein Bestand gefuehrt, kommt beim Storno auch nichts zurueck", async () => {
    const p = await createProduct(orgId, { name: "Spaeter eingeschaltet", netPriceCents: 1000 });
    const inv = await invoice([line(p.id)]);
    await updateProduct(orgId, p.id, { trackStock: true });
    await cancelInvoice(inv.id, { orgId, now: FIX });
    expect(await stock(p.id)).toBe(0);
  });

  it("Teilgutschrift gleicher Preis: Ware zurueck; Rest-Storno bucht nur den Rest", async () => {
    const p = await tracked();
    const inv = await invoice([line(p.id, { quantityMilli: 5000 })]);
    await credit(inv.id, [{ description: "Schraube", quantityMilli: 2000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19, sourceLineId: inv.lines[0].id }]);
    expect(await stock(p.id)).toBe(7000);
    await cancelInvoice(inv.id, { orgId, now: FIX });
    expect(await stock(p.id)).toBe(10_000);
  });

  it("Nachlass (anderer Preis), freie Position und andere Einheit lassen den Bestand", async () => {
    const p = await tracked();
    const inv = await invoice([line(p.id, { quantityMilli: 5000 })]);
    await credit(inv.id, [{ description: "Schraube", quantityMilli: 5000, unit: "C62", unitNetPriceCents: 100, taxRate: 19, sourceLineId: inv.lines[0].id }]);
    await credit(inv.id, [{ description: "Kulanz", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19 }]);
    await credit(inv.id, [{ description: "Schraube", quantityMilli: 1000, unit: "H87", unitNetPriceCents: 1000, taxRate: 19, sourceLineId: inv.lines[0].id }]);
    expect(await stock(p.id)).toBe(5000);
  });

  it("mehr Menge als verkauft kommt nie zurueck", async () => {
    const p = await tracked();
    // Zweite Position traegt den Betrag, damit die Gutschrift ueber 3 Stueck betraglich moeglich ist.
    const inv = await invoice([line(p.id), line(undefined, { description: "Anderes", unitNetPriceCents: 5000 })]);
    await credit(inv.id, [{ description: "Schraube", quantityMilli: 3000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19, sourceLineId: inv.lines[0].id }]);
    expect(await stock(p.id)).toBe(10_000);
  });
});

describe("Handbuchungen und Lagerorte", () => {
  it("Zugang, Abgang, Zaehlen: exakte Milli-Mengen, erste Buchung ist der Anfangsbestand", async () => {
    const p = await tracked({ unit: "KGM" }, 100);
    for (let i = 0; i < 3; i++) await bookStock(orgId, p.id, { type: "RECEIPT", quantityMilli: 100 }, ACTOR);
    await bookStock(orgId, p.id, { type: "ISSUE", quantityMilli: 300 }, ACTOR);
    expect(await stock(p.id)).toBe(100);
    const counted = await bookStock(orgId, p.id, { type: "COUNT", quantityMilli: 2500, note: "Inventur" }, ACTOR);
    expect(counted).toMatchObject({ totalMilli: 2500, booked: true });
    expect(await bookStock(orgId, p.id, { type: "COUNT", quantityMilli: 2500 }, ACTOR)).toMatchObject({ booked: false });
    const rows = await recentMovements(orgId, p.id);
    expect(rows.map((r) => r.reason)).toEqual(["CORRECTION", "ISSUE", "RECEIPT", "RECEIPT", "RECEIPT", "INITIAL"]);
    expect(rows[0].note).toBe("Gezählt: 2,5 (vorher 0,1) · Inventur");
  });

  it("doppelt abgesendet: gleicher Schluessel bucht einmal, auch gleichzeitig", async () => {
    const p = await tracked();
    const send = () => bookStock(orgId, p.id, { type: "RECEIPT", quantityMilli: 1000, requestKey: "formular-0001" }, ACTOR);
    await Promise.allSettled([send(), send()]);
    expect(await send()).toMatchObject({ booked: false });
    expect(await stock(p.id)).toBe(11_000);
  });

  it("ohne Schalter, fremde Firma, Null und Unsinn werden abgelehnt", async () => {
    const off = await createProduct(orgId, { name: "Aus", netPriceCents: 1 });
    await expect(bookStock(orgId, off.id, { type: "RECEIPT", quantityMilli: 1000 }, ACTOR)).rejects.toThrow(/kein Lagerbestand/);
    const p = await tracked();
    await expect(bookStock(foreignOrgId, p.id, { type: "RECEIPT", quantityMilli: 1000 }, ACTOR)).rejects.toThrow(/nicht gefunden/);
    await expect(bookStock(orgId, p.id, { type: "RECEIPT", quantityMilli: 0 }, ACTOR)).rejects.toThrow();
    await expect(bookStock(orgId, p.id, { type: "COUNT", quantityMilli: -1 }, ACTOR)).rejects.toThrow();
    await expect(bookStock(orgId, p.id, { type: "SALE", quantityMilli: 1 }, ACTOR)).rejects.toThrow();
    const foreign = await saveLocation(foreignOrgId, null, { name: "Fremd", code: "FREMD" });
    await expect(bookStock(orgId, p.id, { type: "RECEIPT", quantityMilli: 1000, locationId: foreign.id }, ACTOR)).rejects.toThrow(/Lagerort nicht gefunden/);
    await expect(updateProduct(orgId, p.id, { defaultLocationId: foreign.id })).rejects.toThrow(/Lagerort nicht gefunden/);
  });

  it("Orte: Reihe anlegen, Verkauf vom Standardort, Umlagern, Archivieren nur leer", async () => {
    expect(await createLocationSeries(orgId, { name: "Regal A, Fach", codePrefix: "", from: 1, to: 12 })).toEqual({ count: 12, first: "RAF-01", last: "RAF-12" });
    await expect(createLocationSeries(orgId, { name: "Regal A, Fach", codePrefix: "RAF", from: 12, to: 13 })).rejects.toThrow(/RAF-12 gibt es schon/);
    expect(await dbInternal.storageLocation.count({ where: { orgId, code: "RAF-13" } })).toBe(0);
    const [a, b] = await dbInternal.storageLocation.findMany({ where: { orgId, code: { in: ["RAF-01", "RAF-02"] } }, orderBy: { code: "asc" } });

    const p = await tracked({ defaultLocationId: a.id }, 0);
    await bookStock(orgId, p.id, { type: "RECEIPT", quantityMilli: 5000 }, ACTOR);
    const inv = await invoice([line(p.id)]);
    expect((await stockLevel(orgId, p.id)).byLocation).toEqual([{ locationId: a.id, milli: 3000 }]);

    await bookStock(orgId, p.id, { type: "TRANSFER", quantityMilli: 1000, locationId: a.id, toLocationId: b.id }, ACTOR);
    const level = await stockLevel(orgId, p.id);
    expect(level.totalMilli).toBe(3000);
    expect(Object.fromEntries(level.byLocation.map((l) => [l.locationId, l.milli]))).toEqual({ [a.id]: 2000, [b.id]: 1000 });
    const pair = (await movements(p.id)).filter((m) => m.reason === "TRANSFER");
    expect(new Set(pair.map((m) => m.transferId)).size).toBe(1);
    expect(pair.reduce((s, m) => s + m.quantityMilli, 0)).toBe(0);
    await expect(bookStock(orgId, p.id, { type: "TRANSFER", quantityMilli: 2001, locationId: a.id, toLocationId: b.id }, ACTOR)).rejects.toThrow(/nur 2/);
    await expect(bookStock(orgId, p.id, { type: "TRANSFER", quantityMilli: 1, locationId: a.id, toLocationId: a.id }, ACTOR)).rejects.toThrow(/anderen Zielort/);
    expect((await locationContents(orgId, b.id)).map((c) => [c.id, c.milli])).toEqual([[p.id, 1000]]);

    await expect(setLocationArchived(orgId, a.id, true)).rejects.toThrow(/Hier liegt noch/);
    await bookStock(orgId, p.id, { type: "TRANSFER", quantityMilli: 2000, locationId: a.id, toLocationId: b.id }, ACTOR);
    await setLocationArchived(orgId, a.id, true);
    expect((await dbInternal.product.findUniqueOrThrow({ where: { id: p.id } })).defaultLocationId).toBeNull();
    // Storno nach dem Archivieren: die Ware kommt ohne Ort zurueck.
    await cancelInvoice(inv.id, { orgId, now: FIX });
    expect((await stockLevel(orgId, p.id)).byLocation).toContainEqual({ locationId: null, milli: 2000 });
  });

  it("Bewegungen sind ueber den geschuetzten Client unveraenderlich", async () => {
    const p = await tracked();
    const [m] = await movements(p.id);
    await expect(prisma.stockMovement.update({ where: { id: m.id }, data: { quantityMilli: 1 } })).rejects.toThrow(/unveraenderlich/);
    await expect(prisma.stockMovement.delete({ where: { id: m.id } })).rejects.toThrow(/unveraenderlich/);
    await expect(prisma.stockMovement.deleteMany({ where: { orgId } })).rejects.toThrow(/unveraenderlich/);
  });

  it("bald leer: Mindestbestand erreicht oder leer; Lager in Benutzung je Firma", async () => {
    const low = await tracked({ minStockMilli: 3000 }, 3000);
    const fine = await tracked({ minStockMilli: 3000 }, 3001);
    const empty = await tracked({}, 0);
    const ids = await lowStockProductIds(orgId);
    expect(ids).toEqual(expect.arrayContaining([low.id, empty.id]));
    expect(ids).not.toContain(fine.id);
    expect(await stockInUse(orgId)).toBe(true);
    expect(await stockInUse(await makeOrg("Leere Lager GmbH"))).toBe(false);
  });
});

describe("Scannen", () => {
  it("findet Ort, Artikelnummer, EAN und den Link vom Etikett, nur in der eigenen Firma", async () => {
    const p = await tracked({ gtin: "4006381 333931" }, 0);
    const loc = await saveLocation(orgId, null, { name: "Werkstatt", code: "werk-1" });
    expect(loc.code).toBe("WERK-1");
    const ids = async (input: string, org = orgId) => (await resolveScan(org, input)).map((h) => h.id);
    expect(await ids("WERK-1")).toEqual([loc.id]);
    expect(await ids("werk-1\n")).toEqual([loc.id]);
    expect(await ids(p.articleNumber!)).toEqual([p.id]);
    expect(await ids("4006381333931")).toEqual([p.id]);
    expect(await ids(`https://rechnung.example/lager/artikel/${p.id}`)).toEqual([p.id]);
    expect(await ids(`https://rechnung.example/lager/orte/${loc.id}`)).toEqual([loc.id]);
    expect(await ids("gibt es nicht")).toEqual([]);
    for (const v of ["WERK-1", p.articleNumber!, "4006381333931", `https://x.example/lager/orte/${loc.id}`]) expect(await ids(v, foreignOrgId)).toEqual([]);
  });

  it("EAN mit falscher Pruefziffer wird abgelehnt, leeren geht", async () => {
    const p = await tracked({ gtin: "4006381333931" }, 0);
    await expect(updateProduct(orgId, p.id, { gtin: "4006381333932" })).rejects.toThrow(/Prüfziffer/);
    expect((await updateProduct(orgId, p.id, { gtin: "" })).gtin).toBeNull();
  });
});
