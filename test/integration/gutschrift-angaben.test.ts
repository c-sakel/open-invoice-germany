/**
 * Teilgutschrift und Storno uebernehmen Steuerkategorie, Preise, Rabatte und Belegangaben der Rechnung; die Umwandlung
 * eines Angebots in eine Auftragsbestaetigung behaelt die Druckoptionen.
 *
 * Eigenes Jahr 2269 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument } from "@/domain/document/convert";
import { setQuoteStatus } from "@/domain/document/status";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote, CreditError } from "@/domain/invoice/credit";
import { creditLineFromItem, creditLinePayload, creditTotals, withQuantity } from "@/lib/editor/credit-lines";
import { partialCreditSchema, type CreateInvoiceInput } from "@/schemas";
import type { TaxBreakdownEntry } from "@/lib/tax";

const FIX = new Date("2269-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;
let productId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 2000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
async function invoice(lines: Record<string, unknown>[] = [item()], over: Record<string, unknown> = {}) {
  const draft = await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines, ...over } as unknown as CreateInvoiceInput, opts);
  await finalizeInvoice(draft.id, opts);
  return dbInternal.invoice.findUniqueOrThrow({ where: { id: draft.id }, include: { lines: { orderBy: { position: "asc" } } } });
}
const credit = (id: string, lines: Record<string, unknown>[], notes?: string) => createPartialCreditNote(id, partialCreditSchema.parse({ lines, notes }), { orgId, now: FIX });
const breakdown = (inv: { taxBreakdownJson: string }) => JSON.parse(inv.taxBreakdownJson) as TaxBreakdownEntry[];
const adjustmentsOf = (inv: Awaited<ReturnType<typeof invoice>>) => ({
  lineNetCents: inv.lines.reduce((s, l) => s + l.lineNetCents, 0),
  discountPermille: inv.documentDiscountPermille,
  discountCents: inv.documentDiscountCents,
  chargePermille: inv.documentChargePermille,
  chargeCents: inv.documentChargeCents,
});

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Gutschrift Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  customerId = (await dbInternal.customer.create({
    data: { orgId, name: "Muster Kunde AG", addressLine1: "Marktplatz 2", postalCode: "75001", city: "Musterstadt", type: "BUSINESS", countryCode: "FR", vatId: "FR12345678901" },
  })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await dbInternal.documentSettings.create({ data: { orgId, taxRatesJson: "[0,7,19,25.5]" } });
  productId = (await dbInternal.product.create({ data: { orgId, name: "Montage", netPriceCents: 10_000, taxRate: 19 } })).id;
});

describe("Steuerkategorie der Teilgutschrift", () => {
  const reverseCharge = () => invoice([item({ taxRate: 0, taxCategory: "AE" })], { taxScheme: "REVERSE_CHARGE", notes: "Steuerschuldnerschaft des Leistungsempfängers" });

  it("kommt ohne Angabe aus der Rechnung", async () => {
    const inv = await reverseCharge();
    const res = await credit(inv.id, [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 5_000, taxRate: 0 }]);
    expect(breakdown(res.creditNote)).toMatchObject([{ taxCategory: "AE", taxRate: 0, netCents: -5_000, taxCents: 0 }]);
  });

  it("die nicht auf der Rechnung steht, wird abgelehnt; ebenso ein fremder Satz", async () => {
    const inv = await reverseCharge();
    const line = { description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 5_000 };
    await expect(credit(inv.id, [{ ...line, taxRate: 0, taxCategory: "S" }])).rejects.toThrow(/Steuerkategorie AE/);
    await expect(credit(inv.id, [{ ...line, taxRate: 19 }])).rejects.toThrow(/keinen Steuersatz 19/);
    await expect(credit(inv.id, [{ ...line, taxRate: 0, sourceLineId: "unbekannt" }])).rejects.toBeInstanceOf(CreditError);
  });

  it("je Steuersatz hoechstens der berechnete Betrag", async () => {
    const inv = await invoice([item(), item({ description: "Buch", unitNetPriceCents: 1_000, taxRate: 7 })]);
    await expect(credit(inv.id, [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 2_100, taxRate: 7 }])).rejects.toThrow(/zum Steuersatz 7/);
    await credit(inv.id, [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 2_000, taxRate: 7 }]);
  });
});

describe("Vorbelegung des Formulars", () => {
  it("schreibt genau den Rechnungsbetrag gut: Rabatte, Sub-Cent-Preis, 25,5 %, Belegrabatt und -aufschlag", async () => {
    const inv = await invoice(
      [
        item({ quantityMilli: 3_333, discountPermille: 125, discountCents: 77 }),
        item({ description: "API-Aufrufe", quantityMilli: 12_345_000, unit: "C62", unitNetPriceCents: 0, unitNetPriceMilliCents: 234, taxRate: 25.5 }),
        item({ description: "Buch", unitNetPriceCents: 1_999, taxRate: 7 }),
      ],
      { documentDiscountPermille: 30, documentDiscountCents: 111, documentChargeCents: 499, documentChargeReason: "Versand" },
    );
    const states = inv.lines.map(creditLineFromItem);
    expect(states[1].price).toBe("0,00234");
    const totals = creditTotals(states, adjustmentsOf(inv));
    expect(totals).toEqual({ netCents: inv.netTotalCents, taxCents: inv.taxTotalCents, grossCents: inv.grossTotalCents });
    const res = await credit(inv.id, states.map(creditLinePayload));
    expect(res.creditNote.grossTotalCents).toBe(-inv.grossTotalCents);
    expect(breakdown(res.creditNote).map((e) => -e.netCents)).toEqual(breakdown(inv).map((e) => e.netCents));
  });

  it("Teilmenge: fester Rabatt anteilig, Vorschau gleich dem Beleg", async () => {
    const inv = await invoice([item({ quantityMilli: 4000, discountCents: 1_001 }), item({ description: "Buch", taxRate: 7 })], { documentDiscountCents: 999 });
    const line = withQuantity(creditLineFromItem(inv.lines[0]), "1", inv.lines[0]);
    expect(line.discountAmount).toBe("2,50");
    const totals = creditTotals([line], adjustmentsOf(inv));
    const res = await credit(inv.id, [creditLinePayload(line)]);
    expect(res.creditNote.grossTotalCents).toBe(-totals!.grossCents);
  });
});

describe("Druckoptionen Angebot -> Auftragsbestaetigung", () => {
  const convert = async (status: "DRAFT" | "SENT") => {
    const q = await createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines: [item()] }, opts);
    await dbInternal.quote.update({ where: { id: q.id }, data: { printOptionsJson: JSON.stringify({ showFooter: false, layoutId: "schlicht" }) } });
    if (status === "SENT") await setQuoteStatus(orgId, q.id, "SENT", opts);
    const ab = await convertDocument(orgId, { fromType: "QUOTE", fromId: q.id, toKind: "AUFTRAGSBESTAETIGUNG" }, opts);
    return JSON.parse((await dbInternal.quote.findUniqueOrThrow({ where: { id: ab.id } })).printOptionsJson ?? "{}") as Record<string, unknown>;
  };

  it("Entwurf: die Vorgabe geht vollstaendig mit", async () => {
    expect(await convert("DRAFT")).toEqual({ showFooter: false, layoutId: "schlicht" });
  });

  it("versendet: Schalter gehen mit, das eingefrorene Layout nicht", async () => {
    const options = await convert("SENT");
    expect(options.showFooter).toBe(false);
    expect(options).not.toHaveProperty("layoutId");
  });
});

describe("Angaben der Rechnung auf Korrekturbelegen", () => {
  const header = { buyerReference: "04011000-12345-67", orderNumber: "PO-4711", subject: "Wartung Mai", internalReference: "KST 7" };
  const period = { servicePeriodStart: new Date("2269-04-01T00:00:00.000Z"), servicePeriodEnd: new Date("2269-04-30T00:00:00.000Z") };
  const full = () =>
    invoice([item({ productId, articleNumber: "A-100", descriptionLong: "Vor Ort", ossCategory: "NONE", ...period })], {
      ...header, consumerRetentionHint: true, deliveryDate: undefined, deliveryStart: period.servicePeriodStart, deliveryEnd: period.servicePeriodEnd,
    });

  it("Teilgutschrift: Kopf, Zeitraum und Zeilenangaben", async () => {
    const inv = await full();
    const res = await credit(inv.id, [{ description: "Montage", quantityMilli: 1000, unitNetPriceCents: 10_000, taxRate: 19 }]);
    expect(res.creditNote).toMatchObject({
      buyerReference: header.buyerReference, orderNumber: header.orderNumber, subject: header.subject, deliveryDate: null, deliveryStart: period.servicePeriodStart, deliveryEnd: period.servicePeriodEnd,
    });
    expect(res.creditNote.lines[0]).toMatchObject({ productId, articleNumber: "A-100", descriptionLong: "Vor Ort", ossCategory: "NONE", ...period });
  });

  it("freie Position ohne Bezug traegt keine fremden Zeilenangaben", async () => {
    const inv = await full();
    const res = await credit(inv.id, [{ description: "Kulanz", quantityMilli: 1000, unitNetPriceCents: 1_000, taxRate: 19 }]);
    expect(res.creditNote.lines[0]).toMatchObject({ productId: null, articleNumber: null, descriptionLong: null, servicePeriodStart: null });
  });

  it("Storno: Bestellnummer, Betreff, interne Referenz, Aufbewahrungshinweis", async () => {
    const inv = await full();
    const { creditNote } = await cancelInvoice(inv.id, { orgId, now: FIX });
    expect(creditNote).toMatchObject({ ...header, consumerRetentionHint: true });
  });

  it("englische Belege tragen englische Texte, deutsche bleiben unveraendert", async () => {
    const en = await invoice(undefined, { language: "en", notes: "Thank you." });
    const part = await credit(en.id, [{ description: "Rebate", quantityMilli: 1000, unitNetPriceCents: 1_000, taxRate: 19 }]);
    expect(part.creditNote.notes).toBe(`Partial credit note for invoice ${en.number}.`);
    const storno = (await cancelInvoice(en.id, { orgId, now: FIX, reason: "wrong address" })).creditNote;
    expect(storno.notes).toBe(`Cancellation of invoice ${en.number} (remaining amount after partial credit note ${part.creditNote.number}). Reason: wrong address Thank you.`);
    expect(storno.lines[0].description).toBe(`Cancellation of invoice ${en.number} – remaining amount after partial credit note`);

    const de = await invoice(undefined, { notes: "Vielen Dank." });
    const p2 = await credit(de.id, [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 1_000, taxRate: 19 }]);
    const s2 = (await cancelInvoice(de.id, { orgId, now: FIX, reason: "Tippfehler" })).creditNote;
    expect(s2.notes).toBe(`Storno zu Rechnung ${de.number} (Restbetrag nach Teilgutschrift ${p2.creditNote.number}). Grund: Tippfehler Vielen Dank.`);
    expect(s2.lines[0].description).toBe(`Storno Rechnung ${de.number} – Restbetrag nach Teilgutschrift`);
  });
});
