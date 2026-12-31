import { describe, it, expect } from "vitest";
import { takeOverDraftLine } from "@/components/editor/blocks/RecipientBlock";
import {
  draftLacksDeliveryInfo,
  type DraftLine,
  type DraftState,
  draftReducer,
  emptyDraft,
  toInvoicePayload,
  toDocumentPayload,
  toDeliveryNotePayload,
  draftFromInvoice,
  draftFromDocument,
  draftFromDeliveryNote,
  validateDraft,
  dueDaysFrom,
  dueDateFromDays,
  resolveDueDays,
  shouldSkipQuickSave,
} from "@/lib/editor/draft";
import { invoiceInitial } from "@/lib/editor/initial";
import { createInvoiceSchema, updateInvoiceSchema, createDocumentSchema, createDeliveryNoteSchema, updateDeliveryNoteSchema } from "@/schemas";

function invoiceDraft() {
  let s = emptyDraft("INVOICE");
  s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
  s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { description: "Beratung", quantity: "2", price: "95,00", unit: "HUR" } });
  s = draftReducer(s, { type: "addLine", lineType: "HEADING" });
  s = draftReducer(s, { type: "setLine", key: s.lines[1]!.key, patch: { description: "Abschnitt" } });
  return s;
}

describe("editor/draft", () => {
  it("emptyDraft startet mit einer leeren ITEM-Zeile und ist nicht dirty", () => {
    const s = emptyDraft("INVOICE");
    expect(s.lines).toHaveLength(1); expect(s.lines[0]!.lineType).toBe("ITEM"); expect(s.lines[0]!.unit).toBe("C62"); expect(s.dirty).toBe(false);
  });
  it("set/setLine markieren dirty; markSaved setzt zurueck", () => {
    let s = draftReducer(emptyDraft("INVOICE"), { type: "set", field: "subject", value: "Test" });
    expect(s.dirty).toBe(true); s = draftReducer(s, { type: "markSaved" }); expect(s.dirty).toBe(false);
  });
  it("addLine/duplicateLine/moveLine/removeLine", () => {
    let s = emptyDraft("DOCUMENT");
    const k0 = s.lines[0]!.key;
    s = draftReducer(s, { type: "addLine", lineType: "TEXT", after: k0 });
    expect(s.lines.map((l) => l.lineType)).toEqual(["ITEM", "TEXT"]);
    s = draftReducer(s, { type: "duplicateLine", key: k0 });
    expect(s.lines.map((l) => l.lineType)).toEqual(["ITEM", "ITEM", "TEXT"]);
    expect(s.lines[1]!.key).not.toBe(k0);
    s = draftReducer(s, { type: "moveLine", key: s.lines[2]!.key, to: 0 });
    expect(s.lines[0]!.lineType).toBe("TEXT");
    s = draftReducer(s, { type: "removeLine", key: s.lines[0]!.key });
    expect(s.lines).toHaveLength(2);
    s = draftReducer(s, { type: "removeLine", key: s.lines[0]!.key }); s = draftReducer(s, { type: "removeLine", key: s.lines[0]!.key });
    expect(s.lines).toHaveLength(1); // nie leer: letzte Zeile wird durch eine leere ITEM-Zeile ersetzt
  });
  it("moveBlock: Slot-Logik, No-op und Ueberschrift-Block", () => {
    const base = emptyDraft("DOCUMENT");
    const mk = (types: DraftLine["lineType"][]): DraftState => ({
      ...base,
      lines: types.map((lineType, i) => ({ ...base.lines[0]!, key: `k${i}`, lineType, description: `d${i}` })),
      dirty: false,
    });
    const order = (s: DraftState) => s.lines.map((l) => l.description).join(",");
    // Zeile 0 auf Slot 3 bei 4 Zeilen -> Index 2
    let s = draftReducer(mk(["ITEM", "ITEM", "ITEM", "ITEM"]), { type: "moveBlock", key: "k0", slot: 3 });
    expect(order(s)).toBe("d1,d2,d0,d3");
    expect(s.dirty).toBe(true);
    // Randfaelle
    s = draftReducer(mk(["ITEM", "ITEM", "ITEM", "ITEM"]), { type: "moveBlock", key: "k3", slot: 0 });
    expect(order(s)).toBe("d3,d0,d1,d2");
    s = draftReducer(mk(["ITEM", "ITEM", "ITEM", "ITEM"]), { type: "moveBlock", key: "k0", slot: 4 });
    expect(order(s)).toBe("d1,d2,d3,d0");
    // No-op: Slot = from bzw. from+1 -> unveraendert, nicht dirty
    for (const slot of [1, 2]) {
      const n = draftReducer(mk(["ITEM", "ITEM", "ITEM"]), { type: "moveBlock", key: "k1", slot });
      expect(order(n)).toBe("d0,d1,d2");
      expect(n.dirty).toBe(false);
    }
    // HEADING mit 2 Unterzeilen hinter den naechsten Block
    s = draftReducer(mk(["HEADING", "ITEM", "ITEM", "HEADING", "ITEM"]), { type: "moveBlock", key: "k0", slot: 5 });
    expect(order(s)).toBe("d3,d4,d0,d1,d2");
    // Block nach oben
    s = draftReducer(mk(["ITEM", "HEADING", "ITEM", "TEXT"]), { type: "moveBlock", key: "k1", slot: 0 });
    expect(order(s)).toBe("d1,d2,d3,d0");
    // Drop innerhalb des eigenen Blocks -> No-op
    const inside = draftReducer(mk(["HEADING", "ITEM", "ITEM", "HEADING"]), { type: "moveBlock", key: "k0", slot: 2 });
    expect(inside.dirty).toBe(false);
    expect(order(inside)).toBe("d0,d1,d2,d3");
    // SUBTOTAL/TEXT wie ITEM
    s = draftReducer(mk(["SUBTOTAL", "TEXT", "ITEM"]), { type: "moveBlock", key: "k0", slot: 3 });
    expect(order(s)).toBe("d1,d2,d0");
    // unbekannter Key
    expect(draftReducer(mk(["ITEM"]), { type: "moveBlock", key: "x", slot: 0 }).dirty).toBe(false);
  });
  it("applyProduct uebernimmt Preis/Einheit/Steuer/Artikelnummer als Anzeige-Strings", () => {
    let s = emptyDraft("INVOICE");
    s = draftReducer(s, { type: "applyProduct", key: s.lines[0]!.key, product: { id: "p1", name: "Lizenz", unit: "C62", netPriceCents: 24000, taxRate: 19, articleNumber: "LZ-1" } });
    expect(s.lines[0]).toMatchObject({ description: "Lizenz", price: "240,00", unit: "C62", taxRate: 19, articleNumber: "LZ-1", productId: "p1" });
  });
  describe("applyProduct: Langtext und Steuersatz", () => {
    const product = { id: "p1", name: "Lizenz", description: "**Umfang**\n- Updates", unit: "C62", netPriceCents: 24000, taxRate: 19, articleNumber: "LZ-1" };
    const apply = (s: ReturnType<typeof emptyDraft>, p: Partial<Omit<typeof product, "description">> & { description?: string | null; taxCategory?: string } = {}) =>
      draftReducer(s, { type: "applyProduct", key: s.lines[0]!.key, product: { ...product, ...p } });
    const patch = (s: ReturnType<typeof emptyDraft>, p: object) => draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: p });

    it("uebernimmt die Artikelbeschreibung in den Langtext bis in die Payload", () => {
      const s = apply(emptyDraft("INVOICE"));
      expect(s.lines[0]!.descriptionLong).toBe(product.description);
      expect((toInvoicePayload(s, false).lines as { descriptionLong?: string }[])[0]!.descriptionLong).toBe(product.description);
    });
    it("ueberschreibt einen selbst getippten Langtext nicht", () => {
      const s = apply(patch(emptyDraft("INVOICE"), { descriptionLong: "Eigener Text" }));
      expect(s.lines[0]).toMatchObject({ description: "Lizenz", descriptionLong: "Eigener Text" });
    });
    it("ein anderer Artikel ersetzt den Langtext, einer ohne Beschreibung leert ihn", () => {
      let s = apply(emptyDraft("INVOICE"));
      s = apply(s, { id: "p2", name: "Wartung", description: "Monatlich" });
      expect(s.lines[0]!.descriptionLong).toBe("Monatlich");
      s = apply(s, { id: "p3", name: "Kabel", description: null });
      expect(s.lines[0]!.descriptionLong).toBe("");
    });
    it("ein Langtext nur aus Leerzeichen gilt als leer, ein Lieferschein bekommt keinen", () => {
      expect(apply(emptyDraft("INVOICE"), { description: " \n " }).lines[0]!.descriptionLong).toBe("");
      const typed = patch(emptyDraft("INVOICE"), { descriptionLong: "  " });
      expect((toInvoicePayload(typed, false).lines as { descriptionLong?: string }[])[0]!.descriptionLong).toBeUndefined();
      expect(apply(emptyDraft("DELIVERY_NOTE")).lines[0]!.descriptionLong).toBe("");
    });
    it("behaelt einen nicht freigegebenen Satz, statt still den hoechsten zu setzen", () => {
      const eu = emptyDraft("INVOICE", { allowedTaxRates: [17, 19, 25, 27] });
      expect(eu.lines[0]!.taxRate).toBe(19);
      expect(apply(eu, { taxRate: 7 }).lines[0]!.taxRate).toBe(7);
      expect(apply(eu, { taxRate: 0 }).lines[0]!.taxRate).toBe(0);
    });
    it("0-%-Artikel: Kategorie des Artikels in der Regelbesteuerung, sonst die des Schemas; anderer Satz verwirft sie", () => {
      const zero = apply(emptyDraft("INVOICE"), { taxRate: 0, taxCategory: "Z" });
      const line = (s: ReturnType<typeof emptyDraft>) => (toInvoicePayload(s, false).lines as { taxRate: number; taxCategory: string }[])[0]!;
      expect(line(zero)).toMatchObject({ taxRate: 0, taxCategory: "Z" });
      expect(line({ ...zero, taxScheme: "KLEINUNTERNEHMER" })).toMatchObject({ taxRate: 0, taxCategory: "E" });
      expect(line(patch(zero, { taxRate: 19 }))).toMatchObject({ taxRate: 19, taxCategory: "S" });
      expect(line(apply(zero, { taxRate: 19, taxCategory: "S" }))).toMatchObject({ taxRate: 19, taxCategory: "S" });
    });
    it("Uebernahme vom letzten Beleg: Kategorie nur im Steuerschema der Quelle", () => {
      const dto = { lineType: "ITEM" as const, description: "Anlage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1000, taxRate: 0, taxCategory: "Z", discountPermille: 0, discountCents: 0 };
      const category = (l: object, scheme: string | undefined) =>
        (toInvoicePayload({ ...emptyDraft("INVOICE"), lines: [takeOverDraftLine({ ...dto, ...l }, scheme)] }, false).lines as { taxCategory: string }[])[0]!.taxCategory;
      expect(category({}, "REGULAR")).toBe("Z");
      expect(category({ taxCategory: "AE" }, "REVERSE_CHARGE")).toBe("S");
    });
    it("Angebote reichen den Artikel fuer die OSS-Kategorie weiter", () => {
      const s = { ...apply(emptyDraft("DOCUMENT")), customerId: "c1" };
      expect((toDocumentPayload(s, false).lines as { productId?: string }[])[0]!.productId).toBe("p1");
    });
    it("meldet einen zu langen Langtext vor dem Speichern (Lieferscheine kennen keinen)", () => {
      const long = "x".repeat(5001);
      expect(validateDraft(apply(emptyDraft("INVOICE"), { description: long })).join()).toContain("Langtext ist zu lang");
      expect(validateDraft(apply(emptyDraft("DELIVERY_NOTE"), { description: long })).join()).not.toContain("Langtext");
    });
  });
  it("toInvoicePayload ergibt ein gueltiges createInvoiceSchema-Objekt (Neuanlage) und updateInvoiceSchema (Bearbeiten)", () => {
    const s = invoiceDraft();
    const create = createInvoiceSchema.safeParse(toInvoicePayload(s, false));
    expect(create.success, JSON.stringify(create.error?.issues)).toBe(true);
    if (create.success) {
      expect(create.data.lines[0]).toMatchObject({ quantityMilli: 2000, unitNetPriceCents: 9500, unit: "HUR", taxRate: 19, lineType: "ITEM" });
      expect(create.data.lines[1]).toMatchObject({ lineType: "HEADING", quantityMilli: 0, unitNetPriceCents: 0 });
      expect(create.data.type).toBe("INVOICE"); expect(create.data.currency).toBeUndefined();
    }
    const update = updateInvoiceSchema.safeParse(toInvoicePayload(s, true));
    expect(update.success).toBe(true);
    expect("type" in toInvoicePayload(s, true)).toBe(false);
  });
  it("Kleinunternehmer: Steuersatz 0/Kategorie E und Hinweis in notes", () => {
    let s = invoiceDraft(); s = draftReducer(s, { type: "set", field: "taxScheme", value: "KLEINUNTERNEHMER" });
    const p = createInvoiceSchema.parse(toInvoicePayload(s, false));
    expect(p.lines[0]).toMatchObject({ taxRate: 0, taxCategory: "E" }); expect(p.notes ?? "").toContain("§ 19");
  });
  // Fix 1 (Koordinator, Task 5): toInvoicePayload stellte den Pflichthinweis bisher
  // UNBEDINGT voran — ein zweiter Speicher-Durchlauf (z. B. Bearbeiten eines bereits
  // gespeicherten Entwurfs, oder erneutes Klicken auf "Pflichthinweis einfuegen") liess
  // `notes` bei jedem Aufruf erneut wachsen. Jetzt nur voranstellen, wenn `notes` noch
  // KEINE fuer das Schema akzeptierte Formulierung enthaelt (SCHEME_NOTICE_ACCEPTED).
  it("Pflichthinweis wird nicht verdoppelt, wenn notes ihn bereits enthaelt (zwei toInvoicePayload-Durchlaeufe)", () => {
    let s = invoiceDraft();
    s = draftReducer(s, { type: "set", field: "taxScheme", value: "KLEINUNTERNEHMER" });
    s = draftReducer(s, { type: "set", field: "notes", value: "Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer" });
    const first = toInvoicePayload(s, true) as { notes?: string };
    expect(first.notes).toBe("Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer");
    const second = toInvoicePayload(s, true) as { notes?: string };
    expect(second.notes).toBe(first.notes);
  });
  it("Pflichthinweis wird bei leerem notes genau einmal ergaenzt", () => {
    let s = invoiceDraft();
    s = draftReducer(s, { type: "set", field: "taxScheme", value: "REVERSE_CHARGE" });
    const p = toInvoicePayload(s, false) as { notes?: string };
    expect(p.notes).toBe("Steuerschuldnerschaft des Leistungsempfängers");
  });
  it("Pflichthinweis bleibt unveraendert bei einer anderen zulaessigen § 25a-Formulierung", () => {
    let s = invoiceDraft();
    s = draftReducer(s, { type: "set", field: "taxScheme", value: "DIFFERENZ" });
    s = draftReducer(s, { type: "set", field: "notes", value: "Kunstgegenstände/Sonderregelung (§ 25a UStG)" });
    const p = toInvoicePayload(s, true) as { notes?: string };
    expect(p.notes).toBe("Kunstgegenstände/Sonderregelung (§ 25a UStG)");
  });
  // Fix 1 (Koordinator, Task 5): consumerRetentionHint (§ 14b) muss unveraendert durch
  // draftFromInvoice -> toInvoicePayload durchgereicht werden — auch wenn initial es
  // (Alt-Aufrufer/Test-Fixture) gar nicht mitliefert (draftFromInvoice faellt auf false
  // zurueck, siehe InvoiceInitialLike.consumerRetentionHint).
  it("consumerDefaultNotice (§ 286 Abs. 3 BGB): Rundlauf null/true/false ueber draftFromInvoice -> toInvoicePayload", () => {
    for (const v of [null, true, false] as const) {
      const d = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", consumerDefaultNotice: v, lines: [] } as never);
      expect(d.consumerDefaultNotice).toBe(v);
      expect((toInvoicePayload(d, true) as { consumerDefaultNotice: boolean | null }).consumerDefaultNotice).toBe(v);
      expect(updateInvoiceSchema.safeParse(toInvoicePayload({ ...invoiceDraft(), consumerDefaultNotice: v }, true)).success).toBe(true);
    }
    expect(emptyDraft("INVOICE").consumerDefaultNotice).toBeNull();
  });
  it("consumerRetentionHint: Rundtrip draftFromInvoice -> toInvoicePayload (true/false/undefined)", () => {
    const withTrue = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", consumerRetentionHint: true, lines: [] } as never);
    expect(withTrue.consumerRetentionHint).toBe(true);
    expect((toInvoicePayload(withTrue, true) as { consumerRetentionHint?: boolean }).consumerRetentionHint).toBe(true);

    const withFalse = draftFromInvoice({ id: "i2", customerId: "c1", taxScheme: "REGULAR", consumerRetentionHint: false, lines: [] } as never);
    expect(withFalse.consumerRetentionHint).toBe(false);
    expect((toInvoicePayload(withFalse, true) as { consumerRetentionHint?: boolean }).consumerRetentionHint).toBe(false);

    const withUndefined = draftFromInvoice({ id: "i3", customerId: "c1", taxScheme: "REGULAR", lines: [] } as never);
    expect(withUndefined.consumerRetentionHint).toBe(false);
    expect((toInvoicePayload(withUndefined, true) as { consumerRetentionHint?: boolean }).consumerRetentionHint).toBe(false);
  });
  it("toDocumentPayload/toDeliveryNotePayload sind schema-gueltig", () => {
    let d = emptyDraft("DOCUMENT"); d = draftReducer(d, { type: "set", field: "customerId", value: "c1" });
    d = draftReducer(d, { type: "setLine", key: d.lines[0]!.key, patch: { description: "Pos", quantity: "1", price: "10" } });
    expect(createDocumentSchema.safeParse(toDocumentPayload(d, false)).success).toBe(true);
    let n = emptyDraft("DELIVERY_NOTE"); n = draftReducer(n, { type: "set", field: "customerId", value: "c1" });
    n = draftReducer(n, { type: "setLine", key: n.lines[0]!.key, patch: { description: "Ware", quantity: "3" } });
    expect(createDeliveryNoteSchema.safeParse(toDeliveryNotePayload(n)).success).toBe(true);
  });
  it("draftFromDeliveryNote -> toDeliveryNotePayload(d, true): Quellbezug, Artikelnummer, Rundreise", () => {
    const d = draftFromDeliveryNote({
      id: "dn1", customerId: "c1", language: "de", contactPersonId: "", shippingAddressId: "",
      deliveryDate: "", shippingDate: "", headerText: "", footerText: "", notes: "", internalNotes: "",
      showPrices: true, showTax: false, showArticleNumber: true, showDescription: true, showDeliveryAddress: true,
      lines: [{ description: "Ware", articleNumber: "A-1", quantity: "2.5", unit: "C62", price: "9.90", taxRate: 7,
        source: { type: "QUOTE", id: "q1", lineId: "ql1" } }],
    });
    const p = toDeliveryNotePayload(d, true) as { lines: Record<string, unknown>[]; draft?: boolean; contactPersonId?: string | null; shippingAddressId?: string | null };
    expect(p.lines[0]).toMatchObject({ articleNumber: "A-1", quantityMilli: 2500, unitNetPriceCents: 990, taxRate: 7, sourceType: "QUOTE", sourceId: "q1", sourceLineId: "ql1" });
    expect(p.draft).toBeUndefined();
    expect(p.contactPersonId).toBeNull();
    expect(p.shippingAddressId).toBeNull();
    // Geleerte Datumsfelder werden beim Bearbeiten als null gesendet (leeren), beim Anlegen weggelassen.
    expect(p).toMatchObject({ deliveryDate: null, shippingDate: null });
    expect(updateDeliveryNoteSchema.safeParse(p).success).toBe(true);
    expect(toDeliveryNotePayload(d, false)).toMatchObject({ deliveryDate: undefined, shippingDate: undefined });
    // Geleerte Texte werden beim Bearbeiten als "" gesendet (leeren), beim Anlegen weggelassen.
    expect(p).toMatchObject({ notes: "", internalNotes: "", headerText: "", footerText: "" });
    expect(toDeliveryNotePayload(d, false)).toMatchObject({ notes: undefined, internalNotes: undefined, headerText: undefined, footerText: undefined });
    const created = toDeliveryNotePayload(d, false) as { draft?: boolean; contactPersonId?: string | null };
    expect(created.draft).toBe(true);
    expect(created.contactPersonId).toBeUndefined();
  });
  // Fix 2 (Task-1-Review, Ruling nach Task 4): shippingDate/internalNotes sind in
  // createDeliveryNoteSchema vorhanden — der Editor sendet sie mit.
  it("toDeliveryNotePayload sendet shippingDate und internalNotes", () => {
    let n = emptyDraft("DELIVERY_NOTE"); n = draftReducer(n, { type: "set", field: "customerId", value: "c1" });
    n = draftReducer(n, { type: "setLine", key: n.lines[0]!.key, patch: { description: "Ware", quantity: "3" } });
    n = draftReducer(n, { type: "set", field: "shippingDate", value: "2026-09-10" });
    n = draftReducer(n, { type: "set", field: "internalNotes", value: "Nur intern" });
    const payload = toDeliveryNotePayload(n) as { shippingDate?: string; internalNotes?: string };
    expect(payload.shippingDate).toBe("2026-09-10");
    expect(payload.internalNotes).toBe("Nur intern");
    expect(createDeliveryNoteSchema.safeParse(payload).success).toBe(true);
  });
  // Fix 2 (Task-1-Review, Ruling nach Task 4): createDraftInvoice waehlt die
  // INVOICE-HEAD/FOOT-Textvorlage nur, wenn headerText/footerText UNDEFINED ist
  // (`input.headerText ?? pickTextTemplate(...)`) — bei Neuanlage darf ein leeres Feld
  // also nicht als "" gesendet werden. updateDraftInvoice liest dagegen jeden Wert
  // !== undefined (auch ""), beim Bearbeiten wird der String daher immer gesendet.
  it("headerText/footerText: bei Neuanlage nur wenn gesetzt (sonst greift die Textvorlagen-Auswahl), beim Bearbeiten immer", () => {
    const s = invoiceDraft();
    const createEmpty = toInvoicePayload(s, false) as { headerText?: string; footerText?: string };
    expect(createEmpty.headerText).toBeUndefined();
    expect(createEmpty.footerText).toBeUndefined();
    expect(createInvoiceSchema.safeParse(createEmpty).success).toBe(true);

    let withText = draftReducer(s, { type: "set", field: "headerText", value: "Kopftext" });
    withText = draftReducer(withText, { type: "set", field: "footerText", value: "Fusstext" });
    const createWithText = createInvoiceSchema.parse(toInvoicePayload(withText, false));
    expect(createWithText.headerText).toBe("Kopftext");
    expect(createWithText.footerText).toBe("Fusstext");

    const edit = updateInvoiceSchema.parse(toInvoicePayload(s, true));
    expect(edit.headerText).toBe("");
    expect(edit.footerText).toBe("");
  });
  it("draftFromInvoice rundet Cent/Milli/Permille in Anzeige-Strings und zurueck", () => {
    const s = draftFromInvoice({
      id: "i1",
      customerId: "c1",
      taxScheme: "REGULAR",
      subject: "S",
      headerText: "Kopftext",
      lines: [{ lineType: "ITEM", description: "A", descriptionLong: "", articleNumber: "", quantity: "1,5", unit: "C62", price: "12,34", taxRate: 19, discountPercent: "10", discountAmount: "" }],
    } as never);
    expect(s.id).toBe("i1"); expect(s.lines[0]!.price).toBe("12,34"); expect(s.dirty).toBe(false);
    expect(s.headerText).toBe("Kopftext");
    const p = updateInvoiceSchema.parse(toInvoicePayload(s, true));
    expect(p.lines?.[0]).toMatchObject({ quantityMilli: 1500, unitNetPriceCents: 1234, discountPermille: 100 });
  });
  // Ruling (Task-5-Fix): "Typ ändern" im LineRowMenu nutzt die bestehende `setLine`-
  // Aktion (kein dediziertes `setLineType` noetig, da `lineType` ein normales
  // `DraftLine`-Feld ist) — bleibt dabei (anders als toggleExpanded) `dirty`, da es
  // eine inhaltliche Aenderung am Beleg ist.
  it("setLine mit patch.lineType aendert den Zeilentyp und bleibt dirty", () => {
    let s = emptyDraft("DOCUMENT");
    const key = s.lines[0]!.key;
    expect(s.lines[0]!.lineType).toBe("ITEM");
    s = draftReducer(s, { type: "setLine", key, patch: { lineType: "HEADING" } });
    expect(s.lines[0]!.lineType).toBe("HEADING");
    expect(s.dirty).toBe(true);
  });
  it("validateDraft nennt fehlenden Kunden, fehlende Position und ungueltigen Preis", () => {
    let s = emptyDraft("INVOICE");
    expect(validateDraft(s)).toEqual(expect.arrayContaining([expect.stringContaining("Kunde")]));
    s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
    s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { description: "x", quantity: "1", price: "abc" } });
    expect(validateDraft(s).join(" ")).toContain("Preis");
  });
  // I4 (Abschluss-Review): serverseitig verlangt invoiceLineInputSchema/
  // deliveryNoteLineInputSchema description: z.string().min(1) fuer JEDE Zeile —
  // validateDraft prueft das jetzt vorab fuer ITEM/HEADING/TEXT, damit z. B. eine durch
  // "Enter" versehentlich angelegte leere ITEM-Zeile nicht erst als feldloses
  // "Validierung fehlgeschlagen"-Banner vom Server zurueckkommt.
  it("validateDraft nennt fehlende Beschreibung bei ITEM/HEADING/TEXT", () => {
    let s = emptyDraft("INVOICE");
    s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
    // ITEM-Zeile ohne Beschreibung, aber mit gueltiger Menge/Preis (damit nur die
    // Beschreibungspruefung anschlaegt).
    s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { quantity: "1", price: "10" } });
    expect(validateDraft(s).join(" ")).toContain("Beschreibung");

    let h = emptyDraft("INVOICE");
    h = draftReducer(h, { type: "set", field: "customerId", value: "c1" });
    h = draftReducer(h, { type: "setLine", key: h.lines[0]!.key, patch: { description: "x", quantity: "1", price: "10" } });
    h = draftReducer(h, { type: "addLine", lineType: "HEADING" });
    expect(validateDraft(h).join(" ")).toContain("Beschreibung");

    let t = emptyDraft("INVOICE");
    t = draftReducer(t, { type: "set", field: "customerId", value: "c1" });
    t = draftReducer(t, { type: "setLine", key: t.lines[0]!.key, patch: { description: "x", quantity: "1", price: "10" } });
    t = draftReducer(t, { type: "addLine", lineType: "TEXT" });
    expect(validateDraft(t).join(" ")).toContain("Beschreibung");
  });
  // Hotfix Betragseingabe (Final-Review must): nicht lesbare Rabatt-/Zuschlags-/Skontofelder
  // duerfen nicht still als 0 gespeichert werden.
  it("validateDraft meldet nicht lesbare Rabatt-, Zuschlags- und Skontofelder", () => {
    let s = emptyDraft("INVOICE");
    s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
    s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { description: "x", quantity: "1", price: "10", discountAmount: "1.234", discountPercent: "abc" } });
    s = draftReducer(s, { type: "set", field: "documentDiscountPercent", value: "1.500" });
    s = draftReducer(s, { type: "set", field: "documentChargeAmount", value: "x" });
    s = draftReducer(s, { type: "set", field: "skonto1Percent", value: "2.000" });
    const p = validateDraft(s).join(" | ");
    expect(p).toContain("Position 1: Rabatt");
    expect(p).toContain("Belegrabatt");
    expect(p).toContain("Zuschlag");
    expect(p).toContain("Skonto");
  });
  it("validateDraft akzeptiert eindeutige Rabatte mit mehr Nachkommastellen (werden gerundet)", () => {
    let s = emptyDraft("INVOICE");
    s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
    s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { description: "x", quantity: "1", price: "10", discountPercent: "2,55" } });
    s = draftReducer(s, { type: "set", field: "skonto1Percent", value: "2,25" });
    expect(validateDraft(s)).toEqual([]);
  });
  it("validateDraft lehnt eine SUBTOTAL-Zeile ohne Beschreibung NICHT ab (Koordinator-Ruling)", () => {
    let s = emptyDraft("INVOICE");
    s = draftReducer(s, { type: "set", field: "customerId", value: "c1" });
    s = draftReducer(s, { type: "setLine", key: s.lines[0]!.key, patch: { description: "x", quantity: "1", price: "10" } });
    s = draftReducer(s, { type: "addLine", lineType: "SUBTOTAL" });
    expect(validateDraft(s)).toEqual([]);
  });
  // I1/I2 (Abschluss-Review): der Editor zeigt Kopf-/Fusstext und den
  // "Lieferadresse anzeigen"-Schalter auch fuer Lieferscheine (HeadTextBlock/
  // FootTextBlock/MoreOptions rendern sie fuer ALLE drei Modi) — toDeliveryNotePayload
  // sendete sie vorher nicht, obwohl createDeliveryNoteSchema beide Felder kennt.
  it("toDeliveryNotePayload sendet headerText/footerText/showDeliveryAddress", () => {
    let n = emptyDraft("DELIVERY_NOTE");
    n = draftReducer(n, { type: "set", field: "customerId", value: "c1" });
    n = draftReducer(n, { type: "setLine", key: n.lines[0]!.key, patch: { description: "Ware", quantity: "3" } });
    n = draftReducer(n, { type: "set", field: "headerText", value: "Kopftext" });
    n = draftReducer(n, { type: "set", field: "footerText", value: "Fusstext" });
    n = draftReducer(n, { type: "set", field: "showDeliveryAddress", value: false });
    const payload = toDeliveryNotePayload(n) as { headerText?: string; footerText?: string; showDeliveryAddress?: boolean };
    expect(payload.headerText).toBe("Kopftext");
    expect(payload.footerText).toBe("Fusstext");
    expect(payload.showDeliveryAddress).toBe(false);
    expect(createDeliveryNoteSchema.safeParse(payload).success).toBe(true);
  });

  // Phase 13b, Task 2 — Rechnungsdatum, Kopplung Leistungsdatum, Zahlungsziel als Datum
  // und Tageszahl.
  it("Datum und Tageszahl bleiben konsistent", () => {
    expect(dueDaysFrom("2066-03-01", "2066-03-15")).toBe("14");
    expect(dueDateFromDays("2066-03-01", "14")).toBe("2066-03-15");
    expect(dueDaysFrom("", "2066-03-15")).toBe(""); // ohne Rechnungsdatum keine Frist
    expect(dueDaysFrom("2066-03-15", "2066-03-01")).toBe(""); // Ziel vor Rechnungsdatum
    // Korrektur ggue. Brief: 2066 ist KEIN Schaltjahr (2066 % 4 = 2, kein 29.2.) — reine
    // Tagesarithmetik (dieselbe wie invoice/create.ts fuer die Server-Faelligkeit) rollt von
    // Feb 27 ueber Feb 28 nach Mar 1 (2 Tage) und landet nach 3 Tagen auf Mar 2, nicht Mar 1.
    expect(dueDateFromDays("2066-02-27", "3")).toBe("2066-03-02");
  });
  it("issueDate aendern zieht dueDate ueber die Tageszahl nach", () => {
    const days = dueDaysFrom("2066-03-01", "2066-03-15");
    expect(dueDateFromDays("2066-03-08", days)).toBe("2066-03-22");
  });
  it("toInvoicePayload sendet issueDate nur, wenn gesetzt", () => {
    const d = { ...emptyDraft("INVOICE"), customerId: "c1", issueDate: "" };
    expect(toInvoicePayload(d, false).issueDate).toBeUndefined();
    expect(toInvoicePayload({ ...d, issueDate: "2066-03-01" }, false).issueDate).toBe("2066-03-01");
  });
  it("Kopplung Leistungsdatum: an -> deliveryDate folgt issueDate, aus -> bleibt stehen", () => {
    let d = { ...emptyDraft("INVOICE"), issueDate: "2066-03-01", deliveryDateFollowsIssue: true, deliveryDate: "2066-03-01" };
    d = draftReducer(d, { type: "set", field: "issueDate", value: "2066-03-05" });
    expect(d.deliveryDate).toBe("2066-03-05");
    d = draftReducer({ ...d, deliveryDateFollowsIssue: false }, { type: "set", field: "issueDate", value: "2066-03-09" });
    expect(d.deliveryDate).toBe("2066-03-05");
  });

  // Fix-Welle 1, M2 (Abschluss-Review Phase 13b): Faelligkeits-Vorbelegung ueber DIESELBE
  // Prioritaetskette wie der Server (createDraftInvoice, invoice/create.ts:109) — der
  // Kunde ist die spezifischste Zusage, schlaegt die Zahlungsmethode, die wiederum die
  // Org-Einstellung schlaegt.
  it("resolveDueDays: Kunde schlaegt Methode schlaegt Einstellung schlaegt 14 (M2)", () => {
    expect(resolveDueDays(30, 14, 7)).toBe(30);
    expect(resolveDueDays(null, 14, 7)).toBe(14);
    expect(resolveDueDays(undefined, undefined, 7)).toBe(7);
    expect(resolveDueDays(undefined, undefined, undefined)).toBe(14);
    expect(resolveDueDays(null, null, null)).toBe(14);
  });

  // M2: die reine Anzeige-Vorbelegung (MetaBlock, "replace") darf toInvoicePayload nicht
  // dazu bringen, den vorbelegten Wert zu senden — sonst gewinnt die (moeglicherweise
  // unvollstaendige) Client-Kette gegenueber der Server-Kette. Erst eine EXPLIZITE
  // Nutzeraenderung ("set") markiert dueDateTouched und damit sendefaehig.
  it("toInvoicePayload sendet dueDate bei Neuanlage nur, wenn der Nutzer es aktiv gesetzt hat (M2)", () => {
    const s = { ...invoiceDraft(), issueDate: "2066-03-01" };
    // Vorbelegung wie MetaBlocks Prefill-Effekt: dispatch("replace", ...) OHNE dueDateTouched.
    const prefilled = draftReducer(s, { type: "replace", state: { ...s, dueDate: "2066-03-15" } });
    expect(prefilled.dueDateTouched).toBe(false);
    expect(toInvoicePayload(prefilled, false).dueDate).toBeUndefined();

    // Eine explizite Nutzeraenderung ("set") markiert touched — jetzt wird gesendet.
    const touched = draftReducer(s, { type: "set", field: "dueDate", value: "2066-03-15" });
    expect(touched.dueDateTouched).toBe(true);
    expect(toInvoicePayload(touched, false).dueDate).toBe("2066-03-15");

    // Bearbeiten sendet weiterhin immer, unabhaengig von dueDateTouched (Bestandsverhalten).
    expect(toInvoicePayload(prefilled, true).dueDate).toBe("2066-03-15");
  });

  it("draftFromInvoice setzt dueDateTouched (Bearbeiten traegt einen bereits gespeicherten Wert)", () => {
    const s = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", dueDate: "2066-03-15", lines: [] } as never);
    expect(s.dueDateTouched).toBe(true);
  });

  // S1 (Abschluss-Review Phase 13b): issueDate ist ein echter Zeitstempel (anders als
  // deliveryDate/dueDate, die bereits UTC-Mitternacht sind) — der Editor zeigt den Berliner
  // Kalendertag wie PDF und XML, unabhaengig von der Zeitzone des Servers oder Browsers.
  it("Rechnungsdatum im Editor ist der Berliner Kalendertag (S1)", () => {
    const issue = (at: string) => invoiceInitial({ issueDate: new Date(at), lines: [] } as never).issueDate;
    expect(issue("2066-09-10T21:30:00.000Z")).toBe("2066-09-10");
    expect(issue("2066-09-10T22:30:00.000Z")).toBe("2066-09-11");
    expect(issue("2065-12-31T23:30:00.000Z")).toBe("2066-01-01");
    expect(issue("2066-01-05T00:00:00.000Z")).toBe("2066-01-05");
  });
  it("Waehrung: Neuanlage ohne Auswahl sendet undefined, mit Auswahl den Code", () => {
    const d = invoiceDraft();
    expect(toInvoicePayload(d, false).currency).toBeUndefined();
    const usd = draftReducer(d, { type: "set", field: "currency", value: "USD" });
    expect(usd.currencyTouched).toBe(true);
    expect(toInvoicePayload(usd, false).currency).toBe("USD");
    expect(toDocumentPayload(emptyDraft("DOCUMENT"), false).currency).toBeUndefined();
  });
  it("Waehrung: USD-Entwurf bleibt nach Laden und Speichern USD (Rechnung und Dokument)", () => {
    const inv = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", currency: "USD", lines: [] } as never);
    expect(toInvoicePayload(inv, true).currency).toBe("USD");
    const doc = draftFromDocument({ id: "d1", kind: "ANGEBOT", customerId: "c1", currency: "USD", lines: [] } as never);
    expect(toDocumentPayload(doc, true).currency).toBe("USD");
  });
  it("Waehrung: replace laesst currencyTouched unveraendert", () => {
    const d = emptyDraft("INVOICE");
    const r = draftReducer(d, { type: "replace", state: { ...d, currency: "CHF" } });
    expect(r.currencyTouched).toBe(false);
  });
  it("Waehrung: Kundenvorgabe (suggestCurrency) setzt currency ohne currencyTouched", () => {
    const d = emptyDraft("INVOICE");
    const r = draftReducer(d, { type: "suggestCurrency", value: "CHF" });
    expect(r.currency).toBe("CHF");
    expect(r.currencyTouched).toBe(false);
    expect(toInvoicePayload(r, false).currency).toBe("CHF");
    // Kunde ohne Vorgabe -> zurueck auf Server-Kette
    expect(toInvoicePayload(draftReducer(r, { type: "suggestCurrency", value: "" }), false).currency).toBeUndefined();
  });
  it("Waehrung: manuelle Wahl wird durch Kundenwechsel nicht ueberschrieben", () => {
    const manual = draftReducer(emptyDraft("INVOICE"), { type: "set", field: "currency", value: "USD" });
    expect(draftReducer(manual, { type: "suggestCurrency", value: "CHF" }).currency).toBe("USD");
  });
  it("Waehrung: im Bearbeiten-Fall ignoriert suggestCurrency", () => {
    const inv = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", currency: "USD", lines: [] } as never);
    expect(draftReducer(inv, { type: "suggestCurrency", value: "CHF" })).toBe(inv);
  });

  // ── Phase 16b, Task 9: Belegsprache und manueller Kurs ───────────────────────
  const EN_RC = "Reverse charge (Steuerschuldnerschaft des Leistungsempfängers)";
  const DE_RC = "Steuerschuldnerschaft des Leistungsempfängers";
  const rcDraft = () => draftReducer(invoiceDraft(), { type: "set", field: "taxScheme", value: "REVERSE_CHARGE" });

  it("Sprache en setzt den englischen Pflichthinweis in den Hinweistext", () => {
    const r = draftReducer(rcDraft(), { type: "set", field: "language", value: "en" });
    expect(r.language).toBe("en");
    expect(r.languageTouched).toBe(true);
    expect(r.notes).toBe(EN_RC);
    expect(toInvoicePayload(r, false).notes).toBe(EN_RC); // nicht doppelt vorangestellt
    expect(toInvoicePayload(r, false).language).toBe("en");
  });
  it("Wechsel en -> de ersetzt nur den automatisch gesetzten Hinweis", () => {
    const en = draftReducer(rcDraft(), { type: "set", field: "language", value: "en" });
    expect(draftReducer(en, { type: "set", field: "language", value: "de" }).notes).toBe(DE_RC);
    // Hinweis plus Nutzertext: nur der Hinweis-Praefix wird ersetzt
    const mixed = draftReducer(en, { type: "set", field: "notes", value: `${EN_RC} — Bitte Rechnungsnummer angeben.` });
    expect(draftReducer(mixed, { type: "set", field: "language", value: "de" }).notes).toBe(`${DE_RC} — Bitte Rechnungsnummer angeben.`);
    // reiner Nutzertext bleibt unangetastet
    const custom = draftReducer(en, { type: "set", field: "notes", value: "Eigener Text" });
    expect(draftReducer(custom, { type: "set", field: "language", value: "de" }).notes).toBe("Eigener Text");
    expect(draftReducer(rcDraft(), { type: "set", field: "language", value: "en" }).notes).toBe(EN_RC);
  });
  it("Payload ohne Notiz: der Pflichthinweis folgt der Belegsprache", () => {
    const en = { ...rcDraft(), language: "en" as const };
    expect(toInvoicePayload(en, false).notes).toBe(EN_RC);
    expect(toInvoicePayload({ ...en, notes: "Hallo" }, false).notes).toBe(`${EN_RC} — Hallo`);
    expect(toInvoicePayload({ ...en, language: "de" as const }, false).notes).toBe(DE_RC);
    expect(toInvoicePayload({ ...en, language: "" as const }, false).language).toBeUndefined();
  });
  it("suggestLanguage: folgt dem Kunden, aber nicht nach manueller Wahl oder beim Bearbeiten", () => {
    const sug = draftReducer(emptyDraft("INVOICE"), { type: "suggestLanguage", value: "en" });
    expect(sug.language).toBe("en");
    expect(sug.languageTouched).toBe(false);
    const manual = draftReducer(emptyDraft("INVOICE"), { type: "set", field: "language", value: "de" });
    expect(draftReducer(manual, { type: "suggestLanguage", value: "en" }).language).toBe("de");
    const inv = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", currency: "EUR", language: "de", lines: [] } as never);
    expect(draftReducer(inv, { type: "suggestLanguage", value: "en" })).toBe(inv);
  });
  it("Bearbeiten: gespeicherte Sprache und Kurs werden geladen; Kurs wird nur zum Loeschen als null gesendet", () => {
    const inv = draftFromInvoice({ id: "i1", customerId: "c1", taxScheme: "REGULAR", currency: "USD", language: "en", fxOverrideRate: "1,25", lines: [] } as never);
    expect(inv.language).toBe("en");
    expect(inv.fxOverride).toBe("1,25");
    expect(toInvoicePayload(inv, true).fxOverrideRate).toBe("1,25");
    const cleared = draftReducer(inv, { type: "set", field: "fxOverride", value: "" });
    expect(toInvoicePayload(cleared, true).fxOverrideRate).toBeNull();
    const noOverride = draftFromInvoice({ id: "i2", customerId: "c1", taxScheme: "REGULAR", currency: "USD", language: "de", lines: [] } as never);
    expect(toInvoicePayload(noOverride, true).fxOverrideRate).toBeUndefined();
    expect(draftFromDocument({ id: "q1", kind: "ANGEBOT", customerId: "c1", language: "en", lines: [] } as never).language).toBe("en");
  });
  it("Payload: fxOverrideRate nur bei Fremdwaehrung, language auch fuer Dokument und Lieferschein", () => {
    const usd = { ...invoiceDraft(), currency: "USD", fxOverride: " 1,25 " };
    expect(toInvoicePayload(usd, false).fxOverrideRate).toBe("1,25");
    expect(toInvoicePayload({ ...usd, currency: "EUR" }, false).fxOverrideRate).toBeUndefined();
    expect(toInvoicePayload(invoiceDraft(), false).fxOverrideRate).toBeUndefined();
    expect(createInvoiceSchema.parse({ ...toInvoicePayload({ ...usd, language: "en" }, false) }).fxOverrideRate).toBe(1_250_000);
    const doc = { ...emptyDraft("DOCUMENT"), customerId: "c1", language: "en" as const };
    expect(toDocumentPayload(doc, false).language).toBe("en");
    expect(toDeliveryNotePayload({ ...emptyDraft("DELIVERY_NOTE"), customerId: "c1", language: "en" as const }).language).toBe("en");
  });
  it("OSS-Kategorie: Bearbeiten behaelt sie im Payload, Produktwahl entfernt sie", () => {
    const base = invoiceDraft();
    const initial = {
      id: "i1", customerId: "c1", taxScheme: "REGULAR", subject: "", orderNumber: "", internalReference: "", buyerReference: "",
      contactPersonId: "", billingAddressId: "", shippingAddressId: "", issueDate: "2119-06-01", deliveryStart: "", deliveryEnd: "", deliveryDate: "",
      dueDate: "", notes: "", internalNotes: "", consumerRetentionHint: false, paymentTerms: "",
      documentDiscountPercent: "0", documentDiscountAmount: "0", documentChargePercent: "0", documentChargeAmount: "0", documentChargeReason: "",
      skonto1Percent: "", skonto1Days: "", skonto2Percent: "", skonto2Days: "",
      lines: [{ lineType: "ITEM" as const, description: "Ware", descriptionLong: "", articleNumber: "", quantity: "1", unit: "C62", price: "10.00", taxRate: 19, discountPercent: "0", discountAmount: "0.00", ossCategory: "GOODS_DISTANCE" }],
    } as unknown as Parameters<typeof draftFromInvoice>[0];
    let s = draftFromInvoice(initial);
    expect(s.lines[0]!.ossCategory).toBe("GOODS_DISTANCE");
    const lines = (toInvoicePayload(s, true).lines as { ossCategory?: string }[]);
    expect(lines[0]!.ossCategory).toBe("GOODS_DISTANCE");
    s = draftReducer(s, { type: "applyProduct", key: s.lines[0]!.key, product: { id: "p1", name: "P", netPriceCents: 1000, unit: "C62", taxRate: 19, articleNumber: null } } as Parameters<typeof draftReducer>[1]);
    expect(s.lines[0]!.ossCategory).toBeUndefined();
    expect((toInvoicePayload(s, true).lines as { ossCategory?: string }[])[0]!.ossCategory).toBeUndefined();
    expect(base.lines[0]!.ossCategory).toBeUndefined();
  });
});

describe("draftLacksDeliveryInfo (Vorabwarnung Leistungszeitpunkt)", () => {
  const base = { deliveryDate: "", deliveryStart: "", deliveryEnd: "", deliveryDateFollowsIssue: false, notes: "" };
  it("warnt ohne Datum, Zeitraum und Freitext-Datum", () => {
    expect(draftLacksDeliveryInfo(base)).toBe(true);
    expect(draftLacksDeliveryInfo({ ...base, notes: "Danke 2311", deliveryStart: "2311-06-01" })).toBe(true);
  });
  it("warnt nicht bei Datum, Zeitraum, Folgen des Belegdatums oder Datum im Freitext", () => {
    expect(draftLacksDeliveryInfo({ ...base, deliveryDate: "2311-06-01" })).toBe(false);
    expect(draftLacksDeliveryInfo({ ...base, deliveryStart: "2311-06-01", deliveryEnd: "2311-06-30" })).toBe(false);
    expect(draftLacksDeliveryInfo({ ...base, deliveryDateFollowsIssue: true })).toBe(false);
    expect(draftLacksDeliveryInfo({ ...base, notes: "Leistung im June 2311" })).toBe(false);
  });
});

describe("shouldSkipQuickSave", () => {
  it("speichert nicht, wenn ein gespeicherter Beleg unveraendert ist", () => {
    expect(shouldSkipQuickSave({ id: "x", dirty: false })).toBe(true);
    expect(shouldSkipQuickSave({ id: "x", dirty: true })).toBe(false);
    expect(shouldSkipQuickSave({ id: null, dirty: false })).toBe(false);
  });
});
