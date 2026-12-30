/** Lieferschein aus einem Fremdwaehrungsangebot: Quellwaehrung und Hinweis im PDF, interne Notiz nie. */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { loadDeliveryNoteSource } from "@/domain/delivery-note/source";
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import { getDocumentFile } from "@/api/files";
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
  });

  it("ohne Quelle EUR; Quelle einer fremden Organisation wird nicht gelesen", async () => {
    const dn = await createDeliveryNote(orgId, { customerId, showPrices: true, lines: [{ description: "Gerät", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 50000, taxRate: 19 }] }, { now: NOW });
    expect(await textOf("DELIVERY_NOTE", dn.id)).toContain("500,00 €");
    const q = await quote();
    expect(await loadDeliveryNoteSource("andere-org", { sourceType: "QUOTE", sourceId: q.id })).toBeNull();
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
