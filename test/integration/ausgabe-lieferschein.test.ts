/** Lieferschein aus einem Fremdwaehrungsangebot: Quellwaehrung und Hinweis im PDF, interne Notiz nie. */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { loadDeliveryNoteSource } from "@/domain/delivery-note/source";
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import { getDocumentFile } from "@/api/files";
import { buildStandardAttachments } from "@/domain/email/attachments";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { deductionsNoteText } from "@/lib/einvoice/deduction-note";
import { parsePdf } from "../helpers/pdf-theme";

const NOW = new Date("2059-03-10T10:00:00.000Z");
let orgId: string;
let customerId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Liefertest GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE111222333", taxNumber: "1" } });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  const c = await dbInternal.customer.create({ data: { orgId, name: "Kunde GmbH", addressLine1: "Marktplatz 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } });
  customerId = c.id;
});

const quote = () =>
  createBusinessDocument(orgId, {
    kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "USD", paymentTerms: "Zahlbar 14 Tage netto.", deliveryTerms: "frei Haus", customerReference: "PROJEKT-7",
    lines: [{ lineType: "ITEM", description: "Gerät", quantityMilli: 2000, unit: "C62", unitNetPriceCents: 50000, taxRate: 19, taxCategory: "S", discountPermille: 100, discountCents: 0 }],
  }, { now: NOW });
const textOf = async (kind: "DELIVERY_NOTE" | "QUOTE", id: string) => (await parsePdf((await getDocumentFile(orgId, kind as never, id)).buffer)).text;

describe("Lieferschein-PDF", () => {
  it("Preise in der Waehrung des Angebots, Hinweis gedruckt, interne Notiz nicht", async () => {
    const q = await quote();
    const line = await dbInternal.quoteLine.findFirstOrThrow({ where: { quoteId: q.id } });
    const dn = await createDeliveryNote(orgId, {
      customerId, sourceType: "QUOTE", sourceId: q.id, showPrices: true, notes: "Bitte an Rampe 3 anliefern.", internalNotes: "NUR-INTERN",
      lines: [{ description: "Gerät", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 50000, taxRate: 19, sourceType: "QUOTE", sourceId: q.id, sourceLineId: line.id }],
    }, { now: NOW });
    const text = await textOf("DELIVERY_NOTE", dn.id);
    expect(text).toContain("500,00 $");
    expect(text).not.toContain("€");
    expect(text).toContain("Bitte an Rampe 3 anliefern.");
    expect(text).not.toContain("NUR-INTERN");
    expect(text).toContain(q.number!);
    // Der Mailanhang ist derselbe Beleg wie der Download, samt Bezug.
    const [mail] = await buildStandardAttachments(orgId, "DELIVERY_NOTE", dn.id);
    expect((await parsePdf(mail.content)).text).toContain(q.number!);
  });

  it("ohne Quelle EUR; Quelle einer fremden Organisation wird nicht gelesen", async () => {
    const dn = await createDeliveryNote(orgId, { customerId, showPrices: true, lines: [{ description: "Gerät", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 50000, taxRate: 19 }] }, { now: NOW });
    expect(await textOf("DELIVERY_NOTE", dn.id)).toContain("500,00 €");
    const q = await quote();
    expect(await loadDeliveryNoteSource("andere-org", { sourceType: "QUOTE", sourceId: q.id })).toBeNull();
  });
});

describe("Beschriftung und Anteile je Belegart und Sprache", () => {
  const doc = (kind: string, language: "de" | "en") =>
    createBusinessDocument(orgId, { kind, customerId, language, taxScheme: "REGULAR", currency: "USD", lines: [{ lineType: "ITEM", description: "Gerät", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] }, { now: NOW });

  it("Angebot, Auftragsbestaetigung und Proforma nennen kein Rechnungsdatum", async () => {
    for (const [kind, language, label] of [
      ["ANGEBOT", "de", "Angebotsdatum"], ["ANGEBOT", "en", "Quotation date"], ["AUFTRAGSBESTAETIGUNG", "de", "Datum"], ["AUFTRAGSBESTAETIGUNG", "en", "Date"], ["PROFORMA", "de", "Datum"], ["PROFORMA", "en", "Date"],
    ] as const) {
      const text = await textOf("QUOTE", (await doc(kind, language)).id);
      expect(text, `${kind} ${language}`).toContain(label);
      expect(text, `${kind} ${language}`).not.toMatch(/Rechnungsdatum|Invoice date/);
    }
  });

  it("Teilleistung und Abschlag in Belegsprache und Belegwaehrung", async () => {
    const en = await doc("ANGEBOT", "en");
    const partial = await createPartialInvoice(orgId, { sourceType: "QUOTE", sourceId: en.id, mode: "PERCENT", permille: 335 }, { now: NOW });
    expect(partial.lines[0].description).toBe(`Partial supply 33.5 % of ${en.number}`);
    const en2 = await doc("ANGEBOT", "en");
    const down = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: en2.id, mode: "AMOUNT", amountCents: 50000, amountIsGross: true }, { now: NOW });
    expect(down.lines[0].description).toBe(`Down payment US$500.00 gross on ${en2.number}`);
    const de = await doc("ANGEBOT", "de");
    const abschlag = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: de.id, mode: "PERCENT", permille: 300 }, { now: NOW });
    expect(abschlag.lines[0].description).toBe(`Abschlag 30 % auf ${de.number}`);
  });

  it("Schlussrechnung nennt die Gutschrift, um die der Abschlag gemindert ist", async () => {
    for (const [language, words] of [["de", "gemindert um Gutschrift"], ["en", "reduced by credit note"]] as const) {
      const q = await createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, language, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Gerät", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] }, { now: NOW });
      const down = await finalizeInvoice((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 500 }, { now: NOW })).id, { now: NOW });
      const other = await finalizeInvoice((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 100 }, { now: NOW })).id, { now: NOW });
      const credit = await createPartialCreditNote(down.id, { lines: [{ description: "Minderung", quantityMilli: 1000, unitNetPriceCents: 10000, taxRate: 19 }] }, { orgId, now: NOW });
      const creditNumber = credit.creditNote.number!;
      const final = await finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, { now: NOW })).id, { now: NOW });
      const data = (await loadEInvoiceData(final.id, orgId))!.data;
      expect(data.deductions!.map((d) => [d.number, d.grossCents, d.creditNumbers])).toEqual([[down.number, 47600, [creditNumber]], [other.number, 11900, undefined]]);
      expect(deductionsNoteText(data.deductions!, language)).toContain(`(${words} ${creditNumber})`);
      const text = (await parsePdf((await getDocumentFile(orgId, "INVOICE" as never, final.id)).buffer)).text.replace(/\s+/g, " ");
      expect(text).toContain(`${words} ${creditNumber}`);
    }
  });
});

describe("Angebots-PDF aus der Datenbank", () => {
  it("traegt Bedingungen, Referenz und Positionsrabatt", async () => {
    const q = await dbInternal.quote.findUniqueOrThrow({ where: { id: (await quote()).id }, include: { lines: true, org: true, customer: true } });
    expect(buildDocEInvoiceData(q)).toMatchObject({
      paymentTerms: "Zahlbar 14 Tage netto.", deliveryTerms: "frei Haus", customerReference: "PROJEKT-7",
      lines: [{ grossLineCents: 100000, discountCents: 10000, discountPermille: 100, lineNetCents: 90000 }],
    });
  });
});
