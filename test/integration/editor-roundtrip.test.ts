/**
 * Rundlauf des Beleg-Editors: Entwurf mit ALLEN Feldern laden, unveraendert speichern -> gleich; jedes Feld einzeln
 * leeren -> wirklich leer, alle anderen unveraendert. Dazu Uebernahme des Serverstands nach Strg+S (`mergeSavedDraft`).
 * Die Pruefung laeuft ueber alle Datenbankspalten: eine neue Spalte muss hier bewusst einsortiert werden.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice, InvoiceUpdateError } from "@/domain/invoice/update";
import { createBusinessDocument } from "@/domain/document/create";
import { updateDraftDocument } from "@/domain/document/update";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { updateDraftDeliveryNote } from "@/domain/delivery-note/update";
import { createInvoiceSchema, createDocumentSchema } from "@/schemas";
import {
  draftFromDeliveryNote, draftFromDocument, draftFromInvoice, draftReducer, emptyDraft, mergeSavedDraft,
  toDeliveryNotePayload, toDocumentPayload, toInvoicePayload, validateDraft, type DraftState,
} from "@/lib/editor/draft";
import { deliveryNoteInitial, documentInitial, invoiceInitial } from "@/lib/editor/initial";
import { SCHEME_NOTICE } from "@/domain/invoice/mandatory";

type Row = Record<string, unknown>;
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const day = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
const incl = { include: { lines: { orderBy: { position: "asc" as const } } } };

let orgId: string, customerId: string, contactPersonId: string, billingAddressId: string, shippingAddressId: string, paymentMethodId: string, productId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Rundlauf GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE123456789" } });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  const customer = await dbInternal.customer.create({
    data: { orgId, name: "Muster AG", addressLine1: "Platz 2", postalCode: "20095", city: "Hamburg", defaultDiscountPermille: 100, orderReference: "KD-BESTELL" },
  });
  customerId = customer.id;
  contactPersonId = (await dbInternal.contactPerson.create({ data: { orgId, customerId, firstName: "Kim", lastName: "Muster", isDefault: true } })).id;
  const addr = { orgId, customerId, addressLine1: "Halle 3", postalCode: "20095", city: "Hamburg", isDefault: true };
  billingAddressId = (await dbInternal.customerAddress.create({ data: { ...addr, type: "BILLING" } })).id;
  shippingAddressId = (await dbInternal.customerAddress.create({ data: { ...addr, type: "SHIPPING" } })).id;
  paymentMethodId = (await dbInternal.paymentMethod.create({ data: { orgId, code: "KARTE_RT", name: "Karte", untdidCode: "48" } })).id;
  productId = (await dbInternal.product.create({ data: { orgId, name: "Artikel", netPriceCents: 1000, ossCategory: "GOODS_DISTANCE" } })).id;
});

/** Zeile ohne Schluessel und Zeitstempel; leerer Text zaehlt wie NULL (Kopf-/Fusstext, "leer" unterdrueckt nur die Vorlage). */
function comparable(row: Row): Row {
  const strip = (r: Row): Row =>
    Object.fromEntries(Object.entries(r).filter(([k]) => !["id", "updatedAt", "createdAt", "invoiceId", "quoteId", "deliveryNoteId"].includes(k)).map(([k, v]) => [k, v === "" ? null : v]));
  return { ...strip(row), lines: (row.lines as Row[]).map(strip) };
}

/** Jede Spalte ist in der Vorlage gesetzt oder hier ausdruecklich ausgenommen. */
function assertCovered(row: Row, exempt: readonly string[]): void {
  const unset = Object.entries(row).filter(([, v]) => v === null).map(([k]) => k).filter((k) => !exempt.includes(k));
  expect(unset).toEqual([]);
}

const LINES = [
  { position: 1, lineType: "HEADING", description: "Block", quantityMilli: 0, unitNetPriceCents: 0, taxRate: 0, taxCategory: "S", lineNetCents: 0 },
  {
    position: 2, lineType: "ITEM", description: "Leistung", descriptionLong: "Langtext **fett**", articleNumber: "A-1", quantityMilli: 2500, unit: "HUR", unitNetPriceCents: 1235,
    unitNetPriceMilliCents: 1234560, taxRate: 19, taxCategory: "S", discountPermille: 25, discountCents: 11, lineNetCents: 0, ossCategory: "NONE",
  },
  { position: 3, lineType: "ITEM", description: "Nullsatz", quantityMilli: 1000, unitNetPriceCents: 5000, taxRate: 0, taxCategory: "Z", lineNetCents: 5000, ossCategory: "NONE" },
];

/** Abgeschlossen: ein schon gewaehltes Projekt bleibt beim Speichern stehen. */
const doneProject = async () => (await dbInternal.project.create({ data: { orgId, name: "Umbau", status: "DONE", createdBy: "test" }, select: { id: true } })).id;

async function fullInvoice() {
  const draft = await createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, lines: [{ description: "x", quantityMilli: 1000, unitNetPriceCents: 100, taxRate: 19 }] }));
  await dbInternal.invoiceLine.deleteMany({ where: { invoiceId: draft.id } });
  // Archiviert: eine schon gewaehlte Kostenstelle bleibt beim Speichern stehen.
  const costCenterId = (await dbInternal.costCenter.create({ data: { orgId, name: `Werkstatt ${draft.id}`, archivedAt: day("2396-01-01"), createdBy: "test" }, select: { id: true } })).id;
  const projectId = await doneProject();
  await dbInternal.invoice.update({
    where: { id: draft.id },
    data: {
      issueDate: day("2396-03-10"), deliveryDate: day("2396-03-09"), deliveryStart: day("2396-03-01"), deliveryEnd: day("2396-03-08"), dueDate: day("2396-04-10"),
      buyerReference: "04011000-12345-34", subject: "Betreff", orderNumber: "B-1", internalReference: "KST 7", costCenterId, projectId, contactPersonId, billingAddressId, shippingAddressId,
      notes: "Hinweis", paymentTerms: "30 Tage", internalNotes: "intern", headerText: "Kopf", footerText: "Fuss",
      documentDiscountPermille: 25, documentDiscountCents: 100, documentChargePermille: 10, documentChargeCents: 200, documentChargeReason: "Fracht",
      skonto1Permille: 30, skonto1Days: 7, skonto2Permille: 20, skonto2Days: 14, paymentMethodId, cardPanTruncated: "4242", cardNetwork: "VISA", cardHolderName: "Kim Muster",
      consumerRetentionHint: true, consumerDefaultNotice: false, currency: "USD", fxOverrideMicros: 1_250_000, language: "en",
      lines: {
        create: LINES.map((l) => (l.position === 2 ? { ...l, productId, servicePeriodStart: day("2396-02-01"), servicePeriodEnd: day("2396-02-28"), recurringInvoiceId: "abo-herkunft" } : l)),
      },
    },
  });
  // Einmal ueber die Domain rechnen lassen: Summen und Zeilennetto stehen danach konsistent.
  const lines = await dbInternal.invoice.findUniqueOrThrow({ where: { id: draft.id }, ...incl });
  await updateDraftInvoice(orgId, draft.id, json(toInvoicePayload(draftFromInvoice(invoiceInitial(lines)), true)), "t");
  return dbInternal.invoice.findUniqueOrThrow({ where: { id: draft.id }, ...incl });
}

async function saveInvoice(d: DraftState) {
  expect(validateDraft(d)).toEqual([]);
  return updateDraftInvoice(orgId, d.id!, json(toInvoicePayload(d, true)), "t");
}

describe("Rechnung", () => {
  it("unveraendert speichern aendert nichts (alle Spalten)", async () => {
    const before = await fullInvoice();
    assertCovered(before, [
      // Nur beim Festschreiben, durch Zahlungen, Mahnwesen, Druckeinstellungen oder besondere Rechnungsarten gesetzt.
      "number", "printOptionsJson", "paymentMethodSnapshotJson", "sellerSnapshotJson", "buyerSnapshotJson", "contactSnapshotJson", "snapshotSource", "snapshotAt",
      "fxRateMicros", "fxRateDate", "fxRateSource", "taxTotalEurCents", "netTotalEurCents", "reversedByInvoiceId", "correctsInvoiceId", "recurringInvoiceId", "sourceType", "sourceId",
      "partialPermille", "payableCents", "skontoBaseCents", "xmlFormat", "xmlHash", "pdfPath", "finalizedAt", "dunningPausedUntil", "dunningStateNote", "directDebitSnapshotJson",
    ]);
    // sourceLineId gehoert zu Teilrechnungen (eigene Tests).
    assertCovered(before.lines[1] as unknown as Row, ["sourceLineId"]);
    expect(before.lines[2]!.taxCategory).toBe("Z");
    const after = await saveInvoice(draftFromInvoice(invoiceInitial(before)));
    expect(comparable(after as unknown as Row)).toEqual(comparable(before as unknown as Row));
    expect(after.lines[1]).toMatchObject({ recurringInvoiceId: "abo-herkunft", servicePeriodStart: day("2396-02-01"), servicePeriodEnd: day("2396-02-28") });
  });

  const CLEAR: [keyof DraftState, string, unknown?][] = [
    ["subject", "subject"], ["orderNumber", "orderNumber"], ["internalReference", "internalReference"], ["buyerReference", "buyerReference"], ["internalNotes", "internalNotes"],
    ["paymentTerms", "paymentTerms"], ["notes", "notes"], ["headerText", "headerText"], ["footerText", "footerText"], ["deliveryDate", "deliveryDate"], ["deliveryStart", "deliveryStart"],
    ["deliveryEnd", "deliveryEnd"], ["dueDate", "dueDate"], ["contactPersonId", "contactPersonId"], ["billingAddressId", "billingAddressId"], ["shippingAddressId", "shippingAddressId"],
    ["documentChargeReason", "documentChargeReason"], ["fxOverride", "fxOverrideMicros"], ["cardPanTruncated", "cardPanTruncated"], ["cardNetwork", "cardNetwork"], ["cardHolderName", "cardHolderName"],
    ["documentDiscountPercent", "documentDiscountPermille", 0], ["documentDiscountAmount", "documentDiscountCents", 0], ["documentChargePercent", "documentChargePermille", 0], ["documentChargeAmount", "documentChargeCents", 0],
  ];
  it.each(CLEAR)("Feld %s geleert -> %s leer, der Rest bleibt", async (field, column, empty = null) => {
    const before = await fullInvoice();
    const after = await saveInvoice(draftReducer(draftFromInvoice(invoiceInitial(before)), { type: "set", field, value: "" } as never));
    const [a, b] = [comparable(after as unknown as Row), comparable(before as unknown as Row)];
    expect(a[column]).toBe(empty);
    const totals = empty === 0 ? ["netTotalCents", "taxTotalCents", "grossTotalCents", "taxBreakdownJson"] : [];
    for (const k of Object.keys(b)) if (k !== column && !totals.includes(k)) expect(a[k], k).toEqual(b[k]);
  });

  it("Skonto 2 bzw. beide Ziele und die Zahlungsmethode lassen sich leeren", async () => {
    const d = draftFromInvoice(invoiceInitial(await fullInvoice()));
    expect(await saveInvoice({ ...d, skonto2Percent: "", skonto2Days: "" })).toMatchObject({ skonto1Permille: 30, skonto1Days: 7, skonto2Permille: null, skonto2Days: null });
    expect(await saveInvoice({ ...d, skonto1Percent: "", skonto1Days: "", skonto2Percent: "", skonto2Days: "", paymentMethodId: "" })).toMatchObject({
      skonto1Permille: null, skonto1Days: null, skonto2Permille: null, skonto2Days: null, paymentMethodId: null, cardPanTruncated: null,
    });
  });

  it("Teil-Update: null leert, Weglassen laesst stehen; ein Skonto-Ziel gilt als Paar", async () => {
    const inv = await fullInvoice();
    const upd = await updateDraftInvoice(orgId, inv.id, { subject: null, skonto2Permille: null }, "t");
    expect(upd).toMatchObject({ subject: null, orderNumber: "B-1", dueDate: day("2396-04-10"), skonto1Days: 7, skonto2Permille: null, skonto2Days: null });
    await updateDraftInvoice(orgId, inv.id, { skonto2Permille: 20, skonto2Days: 14, skonto1Permille: 30, skonto1Days: 7 }, "t");
    await expect(updateDraftInvoice(orgId, inv.id, { skonto1Permille: null }, "t")).rejects.toThrow(InvoiceUpdateError);
  });

  it("Pflichthinweis geht beim Leeren nicht verloren, eine fremde Abo-Herkunft wird abgelehnt", async () => {
    const inv = await fullInvoice();
    let d = draftFromInvoice(invoiceInitial(inv));
    d = draftReducer(d, { type: "set", field: "language", value: "de" });
    d = draftReducer(d, { type: "set", field: "taxScheme", value: "REVERSE_CHARGE" });
    const rc = await saveInvoice({ ...d, notes: "" });
    expect(rc.notes).toBe(SCHEME_NOTICE.REVERSE_CHARGE);
    expect(rc.lines.filter((l) => l.lineType === "ITEM").every((l) => l.taxCategory === "AE" && l.taxRate === 0)).toBe(true);
    // Zurueck zur Regelbesteuerung: der automatische Hinweis verschwindet, eigener Text bleibt.
    const back = draftReducer({ ...draftFromInvoice(invoiceInitial(rc)), notes: `${SCHEME_NOTICE.REVERSE_CHARGE} — Danke` }, { type: "set", field: "taxScheme", value: "REGULAR" });
    expect((await saveInvoice(back)).notes).toBe("Danke");
    const again = draftReducer(draftFromInvoice(invoiceInitial(rc)), { type: "set", field: "taxScheme", value: "REGULAR" });
    expect((await saveInvoice(again)).notes).toBeNull();
    const foreign = draftFromInvoice(invoiceInitial(inv));
    foreign.lines[1]!.recurringInvoiceId = "fremd";
    await expect(saveInvoice(foreign)).rejects.toThrow(InvoiceUpdateError);
  });

  it("geaenderter Satz einer Z-Position ergibt S", async () => {
    const d = draftFromInvoice(invoiceInitial(await fullInvoice()));
    const after = await saveInvoice(draftReducer(d, { type: "setLine", key: d.lines[2]!.key, patch: { taxRate: 19 } }));
    expect(after.lines[2]).toMatchObject({ taxRate: 19, taxCategory: "S" });
  });

  it("abgeleitetes Leistungsdatum kurz nach Mitternacht (Berlin): Editor zeigt den lokalen Tag", async () => {
    const now = new Date(2396, 6, 10, 0, 30);
    const inv = await createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, lines: [{ description: "x", quantityMilli: 1000, unitNetPriceCents: 100, taxRate: 19 }] }), { now });
    expect(invoiceInitial(inv)).toMatchObject({ issueDate: "2396-07-10", deliveryDate: "2396-07-10" });
  });
});

describe("Angebot", () => {
  async function fullQuote() {
    const q = await createBusinessDocument(orgId, createDocumentSchema.parse({ kind: "ANGEBOT", customerId, lines: [{ description: "x", quantityMilli: 1000, unitNetPriceCents: 100, taxRate: 19 }] }));
    await dbInternal.quoteLine.deleteMany({ where: { quoteId: q.id } });
    const row = await dbInternal.quote.update({
      where: { id: q.id },
      data: {
        validUntil: day("2396-05-01"), subject: "Angebot", customerReference: "KR-1", projectId: await doneProject(), contactPersonId, billingAddressId, notes: "Hinweis", internalNotes: "intern", headerText: "Kopf", footerText: "Fuss",
        deliveryTerms: "frei Haus", paymentTerms: "30 Tage", documentDiscountPermille: 25, documentDiscountCents: 100, documentChargePermille: 10, documentChargeCents: 200, documentChargeReason: "Fracht",
        currency: "USD", language: "en", lines: { create: LINES.map((l) => (l.position === 2 ? { ...l, productId } : l)) },
      },
      ...incl,
    });
    return saveQuote(draftFromDocument(documentInitial(row)));
  }
  const saveQuote = (d: DraftState) => updateDraftDocument(orgId, d.id!, json(toDocumentPayload(d, true)), "t");

  it("unveraendert speichern aendert nichts (alle Spalten)", async () => {
    const before = await fullQuote();
    assertCovered(before, ["number", "printOptionsJson", "convertedToInvoiceId", "sentAt", "decidedAt", "decisionNote", "archivedAt"]);
    assertCovered(before.lines[1] as unknown as Row, []);
    expect(before.lines[2]!.taxCategory).toBe("Z");
    const after = await saveQuote(draftFromDocument(documentInitial(before)));
    expect(comparable(after as unknown as Row)).toEqual(comparable(before as unknown as Row));
  });

  it.each(["subject", "customerReference", "headerText", "footerText", "deliveryTerms", "paymentTerms", "notes", "internalNotes", "validUntil", "documentChargeReason"] as const)(
    "Feld %s geleert -> NULL, der Rest bleibt",
    async (field) => {
      const before = comparable((await fullQuote()) as unknown as Row);
      const row = await dbInternal.quote.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: "desc" }, ...incl });
      const after = comparable((await saveQuote(draftReducer(draftFromDocument(documentInitial(row)), { type: "set", field, value: "" }))) as unknown as Row);
      expect(after).toEqual({ ...before, [field]: null });
    },
  );

  it("Artikelwahl uebernimmt die OSS-Kategorie des Artikels", async () => {
    const d = draftFromDocument(documentInitial(await fullQuote()));
    const picked = draftReducer(d, { type: "applyProduct", key: d.lines[1]!.key, product: { id: productId, name: "Artikel", unit: "C62", netPriceCents: 1000, taxRate: 19 } });
    expect((await saveQuote(picked)).lines[1]!.ossCategory).toBe("GOODS_DISTANCE");
  });
});

describe("Lieferschein", () => {
  async function fullNote() {
    const n = await createDeliveryNote(orgId, {
      customerId, contactPersonId, shippingAddressId, deliveryDate: "2396-03-09", shippingDate: "2396-03-08", headerText: "Kopf", footerText: "Fuss", notes: "Hinweis", internalNotes: "intern",
      showPrices: true, showTax: true, showArticleNumber: false, showDescription: false, showDeliveryAddress: false, language: "en", draft: true,
      lines: [
        { description: "Mit Preis", productId, articleNumber: "A-1", quantityMilli: 1500, unit: "KGM", unitNetPriceCents: 990, taxRate: 7 },
        { description: "Ohne Preis und Satz", quantityMilli: 1000 },
      ],
    });
    return dbInternal.deliveryNote.findUniqueOrThrow({ where: { id: n.id }, ...incl });
  }
  const saveNote = (d: DraftState) => updateDraftDeliveryNote(orgId, d.id!, json(toDeliveryNotePayload(d, true)));

  it("unveraendert speichern aendert nichts; Position ohne Preis und Satz bleibt ohne", async () => {
    const before = await fullNote();
    const d = draftFromDeliveryNote(deliveryNoteInitial(before));
    expect(validateDraft(d)).toEqual([]);
    const after = await saveNote(d);
    expect(comparable(after as unknown as Row)).toEqual(comparable(before as unknown as Row));
    expect(after.lines[0]!.productId).toBe(productId);
    expect(after.lines[1]).toMatchObject({ unitNetPriceCents: null, taxRate: null });
    const rated = await saveNote(draftReducer(d, { type: "setLine", key: d.lines[1]!.key, patch: { taxRate: 7, price: "1" } }));
    expect(rated.lines[1]).toMatchObject({ unitNetPriceCents: 100, taxRate: 7 });
  });

  it.each(["deliveryDate", "shippingDate", "headerText", "footerText", "notes", "internalNotes", "contactPersonId", "shippingAddressId"] as const)("Feld %s geleert -> leer, der Rest bleibt", async (field) => {
    const row = await fullNote();
    const after = comparable((await saveNote(draftReducer(draftFromDeliveryNote(deliveryNoteInitial(row)), { type: "set", field, value: "" }))) as unknown as Row);
    expect(after).toEqual({ ...comparable(row as unknown as Row), [field]: null });
  });
});

describe("Strg+S bei Neuanlage: Serverstand uebernehmen", () => {
  function newDraft(): DraftState {
    const d = emptyDraft("INVOICE", { customerId });
    return draftReducer(d, { type: "setLine", key: d.lines[0]!.key, patch: { description: "Pos", price: "10" } });
  }

  it("Kundenvorgaben ueberleben das naechste Speichern", async () => {
    const sent = newDraft();
    const created = await createDraftInvoice(orgId, createInvoiceSchema.parse(json(toInvoicePayload(sent, false))));
    const merged = mergeSavedDraft(sent, sent, draftFromInvoice(invoiceInitial(created)));
    expect(merged).toMatchObject({ id: created.id, dirty: false, documentDiscountPercent: "10", contactPersonId, billingAddressId, shippingAddressId, orderNumber: "KD-BESTELL" });
    expect(merged.lines[0]!.key).toBe(sent.lines[0]!.key);
    const again = await saveInvoice(merged);
    expect(again).toMatchObject({ documentDiscountPermille: 100, contactPersonId, billingAddressId, shippingAddressId, orderNumber: "KD-BESTELL", grossTotalCents: created.grossTotalCents });
  });

  it("Eingaben waehrend des Speicherns bleiben stehen und gelten als ungespeichert", async () => {
    const sent = newDraft();
    const created = await createDraftInvoice(orgId, createInvoiceSchema.parse(json(toInvoicePayload(sent, false))));
    let current = draftReducer(sent, { type: "set", field: "subject", value: "waehrenddessen" });
    current = draftReducer(current, { type: "setLine", key: current.lines[0]!.key, patch: { price: "20" } });
    current = draftReducer(current, { type: "addLine", lineType: "TEXT" });
    const merged = mergeSavedDraft(sent, current, draftFromInvoice(invoiceInitial(created)));
    expect(merged).toMatchObject({ dirty: true, subject: "waehrenddessen", documentDiscountPercent: "10" });
    expect(merged.lines.map((l) => [l.lineType, l.price])).toEqual([["ITEM", "20"], ["TEXT", "0"]]);
  });
});
