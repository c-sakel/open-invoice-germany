/**
 * Rundungsbetrag (EN 16931 BT-114) aus der Brutto-Eingabe: Zahlbetrag BT-115 = BT-112 - BT-113 + BT-114.
 * Testjahr 2239, Praefix R114-. Domainebene (Anlegen, Zahlung, Storno, E-Rechnung) ohne HTTP.
 */
import { describe, it, expect } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { saveDocumentSettings } from "@/domain/document/settings";
import { createDraftInvoice } from "@/domain/invoice/create";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { recordPayment } from "@/domain/invoice/payment";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { getCancelPreview } from "@/domain/invoice/cancel-preview";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { buildXRechnungUBL } from "@/lib/einvoice/xrechnung";
import { buildFacturXCII } from "@/lib/einvoice/cii";
import { resolvePriceInput, grossTargetOf, GrossDeviationError } from "@/domain/document/price-input";
import { netShareCents } from "@/domain/reporting/revenue";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { realValidatorEngine } from "../helpers/real-validator";
import { createInvoiceSchema, type CreateInvoiceInput } from "@/schemas";

const NOW = new Date("2239-04-10T10:00:00.000Z");

async function makeOrg(name: string) {
  const org = await dbInternal.organization.create({
    data: { legalName: name, addressLine1: "Teststr. 1", postalCode: "10115", city: "Berlin", vatId: "DE777888999", taxNumber: "44/444/44444", iban: "DE89370400440532013000", email: "rechnung@beispiel.example", phone: "030 1234567" },
  });
  const prefix = `R114-${org.id.slice(-6)}-`;
  await ensureOrgMasterdata(dbInternal, org.id);
  await saveDocumentSettings(org.id, { viesCheckEnabled: false });
  for (const docType of ["INVOICE", "CREDIT_NOTE"]) {
    await dbInternal.numberRange.upsert({
      where: { orgId_docType_year: { orgId: org.id, docType, year: 0 } },
      create: { orgId: org.id, docType, year: 0, currentValue: 0, prefix: `${prefix}${docType[0]}`, pattern: "{PREFIX}{SEQ}", seqPadding: 4, isActive: true },
      update: { currentValue: 0, isActive: true },
    });
    await dbInternal.numberRange.updateMany({ where: { orgId: org.id, docType, year: { not: 0 } }, data: { isActive: false } });
  }
  const customer = await dbInternal.customer.create({
    data: { orgId: org.id, name: "Shop Kunde GmbH", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "einkauf@kunde.example" },
  });
  return { orgId: org.id, customerId: customer.id };
}

/** Wie die REST-Route: Bruttozeilen je Steuersatz in Netto umrechnen, Ziel merken. */
function grossInput(customerId: string, lines: Record<string, unknown>[], type = "INVOICE"): { input: CreateInvoiceInput; grossTargetCents: number | undefined } {
  const priced = resolvePriceInput({
    customerId,
    type,
    issueDate: NOW,
    deliveryDate: new Date("2239-04-05"),
    lines: lines.map((l) => ({ description: "Guthaben", quantityMilli: 1000, unit: "C62", taxRate: 19, taxCategory: "S", ...l })),
  });
  return { input: createInvoiceSchema.parse(priced.body), grossTargetCents: grossTargetOf(priced) };
}

const base = { actor: "test", createdBy: "api" as const, now: NOW };

describe("Rundungsbetrag BT-114", () => {
  it("1 x 9,99 brutto: Gesamtbetrag 9,98, Rundungsbetrag +0,01, Zahlbetrag 9,99; Zahlung 9,99 -> PAID", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Eins GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    expect(grossTargetCents).toBe(999);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents, payment: { method: "TRANSFER", amountCents: 999 } });
    expect(r.invoice.grossTotalCents).toBe(998);
    expect(r.invoice.roundingCents).toBe(1);
    expect(r.invoice.payableCents).toBe(999);
    expect(r.invoice.status).toBe("PAID");
    expect(r.invoice.paidAmountCents).toBe(999);
    // Umsatzanteil: der Rundungsbetrag ist kein Entgelt.
    expect(netShareCents(r.invoice)).toBe(r.invoice.netTotalCents);

    // Festschreiben protokolliert den Rundungsbetrag.
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity: "INVOICE", entityId: r.invoice.id, action: "FINALIZE" } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ roundingCents: 1, payableCents: 999 });

    // E-Rechnung der bezahlten Rechnung: BT-113 9,99, BT-114 0,01, BT-115 = 9,98 - 9,99 + 0,01 = 0 (BR-CO-16).
    const loaded = await loadEInvoiceData(r.invoice.id, orgId);
    expect(loaded!.data.roundingCents).toBe(1);
    expect(loaded!.data.payableCents).toBe(0);
    const ubl = buildXRechnungUBL(loaded!.data);
    expect(ubl).toContain('<cbc:PrepaidAmount currencyID="EUR">9.99</cbc:PrepaidAmount>');
    expect(ubl).toContain('<cbc:PayableRoundingAmount currencyID="EUR">0.01</cbc:PayableRoundingAmount>');
    expect(ubl).toContain('<cbc:PayableAmount currencyID="EUR">0.00</cbc:PayableAmount>');
    expect(ubl).toContain('<cbc:TaxInclusiveAmount currencyID="EUR">9.98</cbc:TaxInclusiveAmount>');
    const cii = buildFacturXCII(loaded!.data);
    expect(cii).toContain("<ram:RoundingAmount>0.01</ram:RoundingAmount>");
    expect(cii).toContain("<ram:DuePayableAmount>0.00</ram:DuePayableAmount>");
  });

  it("Zahlung erst nach dem Festschreiben: 9,98 bleibt teilbezahlt, der Rest 0,01 macht PAID", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Zahlung GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    const draft = await createDraftInvoice(orgId, input, { actor: "test", grossTargetCents });
    expect(draft.payableCents).toBe(999);
    await finalizeInvoice(draft.id, { actor: "test", now: NOW });
    const part = await recordPayment(draft.id, { amountCents: 998, method: "TRANSFER", isSkonto: false, applySkonto: false, paidAt: NOW }, { orgId, now: NOW });
    expect(part.payment.status).toBe("PARTIALLY_PAID");
    const rest = await recordPayment(draft.id, { amountCents: 1, method: "TRANSFER", isSkonto: false, applySkonto: false, paidAt: NOW }, { orgId, now: NOW });
    expect(rest.payment.status).toBe("PAID");
  });

  it("2 x 9,99 brutto: kein Rundungsbetrag", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Zwei GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999, quantityMilli: 2000 }]);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents, payment: { method: "TRANSFER", amountCents: 1998 } });
    expect(r.invoice.grossTotalCents).toBe(1998);
    expect(r.invoice.roundingCents).toBe(0);
    expect(r.invoice.payableCents).toBeNull();
    expect(r.invoice.status).toBe("PAID");
    const loaded = await loadEInvoiceData(r.invoice.id, orgId);
    expect(buildXRechnungUBL(loaded!.data)).not.toContain("PayableRoundingAmount");
    expect(buildFacturXCII(loaded!.data)).not.toContain("RoundingAmount");
  });

  it("Nettorechnung: unveraendert ohne Rundungsbetrag", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Netto GmbH");
    const input = createInvoiceSchema.parse({
      customerId,
      issueDate: NOW,
      deliveryDate: new Date("2239-04-05"),
      lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 839, taxRate: 19, taxCategory: "S" }],
    });
    const r = await createInvoiceComplete(orgId, input, base);
    expect(r.invoice.grossTotalCents).toBe(998);
    expect(r.invoice.roundingCents).toBe(0);
    expect(r.invoice.payableCents).toBeNull();
  });

  it("Storno einer Rechnung mit Rundungsbetrag: Gutschrift traegt -0,01, Zahlbetrag -9,99", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Storno GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents });
    // Offene Rechnung: BT-115 = 9,99.
    const open = await loadEInvoiceData(r.invoice.id, orgId);
    expect(open!.data.payableCents).toBe(999);
    expect(buildXRechnungUBL(open!.data)).toContain('<cbc:PayableAmount currencyID="EUR">9.99</cbc:PayableAmount>');
    expect(buildFacturXCII(open!.data)).toContain("<ram:DuePayableAmount>9.99</ram:DuePayableAmount>");
    const preview = await getCancelPreview(r.invoice.id, orgId);
    expect(preview.stornoCents).toBe(999);
    await cancelInvoice(r.invoice.id, { orgId, actor: "test", now: NOW });
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { orgId, correctsInvoiceId: r.invoice.id } });
    expect(credit.type).toBe("CREDIT_NOTE");
    expect(credit.grossTotalCents).toBe(-998);
    expect(credit.roundingCents).toBe(-1);
    expect(credit.payableCents).toBe(-999);
    expect(credit.status).not.toBe("DRAFT");
    // Gutschrift: Betraege positiv, Rundungsbetrag gespiegelt.
    const loaded = await loadEInvoiceData(credit.id, orgId);
    const ubl = buildXRechnungUBL(loaded!.data);
    expect(ubl).toContain('<cbc:PayableRoundingAmount currencyID="EUR">0.01</cbc:PayableRoundingAmount>');
    expect(ubl).toContain('<cbc:PayableAmount currencyID="EUR">9.99</cbc:PayableAmount>');
  });

  it("Entwurf: Nettozeilen heben den Rundungsbetrag auf; Abweichung ueber 1 Cent je Satz wird abgelehnt", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Entwurf GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    const draft = await createDraftInvoice(orgId, input, { actor: "test", grossTargetCents });
    expect(draft.roundingCents).toBe(1);
    const updated = await updateDraftInvoice(orgId, draft.id, { lines: [{ description: "Netto", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1000, taxRate: 19, taxCategory: "S" }] }, "test");
    expect(updated.roundingCents).toBe(0);
    expect(updated.payableCents).toBeNull();
    await expect(createDraftInvoice(orgId, input, { actor: "test", grossTargetCents: 1001 })).rejects.toBeInstanceOf(GrossDeviationError);
  });
});

const credit1 = (netCents: number) => ({ lines: [{ description: "Guthaben", quantityMilli: 1000, unitNetPriceCents: netCents, taxRate: 19, taxCategory: "S" as const }] });
const openOf = async (id: string) => {
  const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id } });
  return { open: (inv.payableCents ?? inv.grossTotalCents) - inv.paidAmountCents, status: inv.status };
};

describe("Rundungsbetrag BT-114: Belegtyp und Teilgutschrift", () => {
  it("freistehende Gutschrift mit Bruttopreis: kein Rundungsbetrag, Abweichung bleibt; Zahlung = Gesamtbetrag", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Gutschrift GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }], "CREDIT_NOTE");
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents });
    expect(r.invoice.type).toBe("CREDIT_NOTE");
    expect(r.invoice.grossTotalCents).toBe(998);
    expect(r.invoice.roundingCents).toBe(0);
    expect(r.invoice.payableCents).toBeNull();
    const loaded = await loadEInvoiceData(r.invoice.id, orgId);
    expect(buildXRechnungUBL(loaded!.data)).not.toContain("PayableRoundingAmount");
    expect(buildFacturXCII(loaded!.data)).not.toContain("RoundingAmount");
  });

  it("Teilgutschrift ueber den vollen Gesamtbetrag (Rundung +1): uebernimmt -0,01, Rechnung exakt geschlossen, kein Rest-Storno", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Teil Plus GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents });
    expect(r.invoice.roundingCents).toBe(1);
    const c = await createPartialCreditNote(r.invoice.id, credit1(839), { orgId, actor: "test", now: NOW });
    expect(c.creditNote.grossTotalCents).toBe(-998);
    expect(c.creditNote.roundingCents).toBe(-1);
    expect(c.creditNote.payableCents).toBe(-999);
    expect(c.offsetCents).toBe(999);
    expect(c.refundDueCents).toBe(0);
    expect(await openOf(r.invoice.id)).toEqual({ open: 0, status: "PAID" });
    expect((await getCancelPreview(r.invoice.id, orgId)).stornoCents).toBe(0);
    await expect(cancelInvoice(r.invoice.id, { orgId, actor: "test", now: NOW })).rejects.toThrow("vollständig gutgeschrieben");
  });

  it("Teilgutschrift ueber den vollen Gesamtbetrag (Rundung -1): verrechnet 1,03, keine Scheinerstattung", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Teil Minus GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 103 }]);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents });
    expect(r.invoice.grossTotalCents).toBe(104);
    expect(r.invoice.roundingCents).toBe(-1);
    expect(r.invoice.payableCents).toBe(103);
    const c = await createPartialCreditNote(r.invoice.id, credit1(87), { orgId, actor: "test", now: NOW });
    expect(c.creditNote.roundingCents).toBe(1);
    expect(c.creditNote.payableCents).toBe(-103);
    expect(c.offsetCents).toBe(103);
    expect(c.refundDueCents).toBe(0);
    expect(await openOf(r.invoice.id)).toEqual({ open: 0, status: "PAID" });
    expect((await getCancelPreview(r.invoice.id, orgId)).stornoCents).toBe(0);
  });

  it.each([
    { label: "+1", gross: 999, partNet: 400 },
    { label: "-1", gross: 103, partNet: 40 },
  ])("Teilgutschrift, dann Rest-Storno (Rundung $label): Vorschau = Storno, Rechnung exakt geschlossen", async ({ gross, partNet }) => {
    const { orgId, customerId } = await makeOrg(`Rundung Rest ${gross} GmbH`);
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: gross }]);
    const r = await createInvoiceComplete(orgId, input, { ...base, grossTargetCents });
    const c = await createPartialCreditNote(r.invoice.id, credit1(partNet), { orgId, actor: "test", now: NOW });
    expect(c.creditNote.roundingCents).toBe(0);
    const openAfterCredit = (await openOf(r.invoice.id)).open;
    const preview = await getCancelPreview(r.invoice.id, orgId);
    expect(preview.stornoCents).toBe(openAfterCredit);
    await cancelInvoice(r.invoice.id, { orgId, actor: "test", now: NOW });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { orgId, correctsInvoiceId: r.invoice.id, id: { not: c.creditNote.id } } });
    expect(storno.roundingCents).toBe(-r.invoice.roundingCents);
    expect(Math.abs(storno.payableCents ?? storno.grossTotalCents)).toBe(preview.stornoCents);
    // Summe der Zahlbetraege: Rechnung + Gutschrift + Storno = 0.
    expect((r.invoice.payableCents ?? 0) + (c.creditNote.payableCents ?? c.creditNote.grossTotalCents) + (storno.payableCents ?? storno.grossTotalCents)).toBe(0);
  });

  it("Oberflaeche speichert den Entwurf mit unveraenderten Positionen: Rundungsbetrag bleibt; geaenderter Preis hebt ihn auf", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Oberflaeche GmbH");
    const { input, grossTargetCents } = grossInput(customerId, [{ unitGrossPriceCents: 999 }]);
    const draft = await createDraftInvoice(orgId, input, { actor: "test", grossTargetCents });
    const same = [{ description: "Neuer Text", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 839, taxRate: 19, taxCategory: "S" }];
    const kept = await updateDraftInvoice(orgId, draft.id, { lines: same, subject: "Shop" }, "test");
    expect(kept.roundingCents).toBe(1);
    expect(kept.payableCents).toBe(999);
    const changed = await updateDraftInvoice(orgId, draft.id, { lines: [{ ...same[0], unitNetPriceCents: 840 }] }, "test");
    expect(changed.roundingCents).toBe(0);
    expect(changed.payableCents).toBeNull();
  });
});

const real = realValidatorEngine();

describe.skipIf(real === null)("Rundungsbetrag BT-114 mit dem echten Validator", () => {
  const valid = async (xml: string) => {
    const out = await real!.run(xml, { timeoutMs: 120_000 });
    if ("notChecked" in out) throw new Error(`nicht geprueft: ${String(out.notChecked)}`);
    const errors = out.findings.filter((f) => f.level !== "WARNING").map((f) => `${f.ruleId}: ${f.text}`);
    expect({ formatErrors: out.formatErrors, ruleErrors: out.ruleErrors, errors }).toEqual({ formatErrors: 0, ruleErrors: 0, errors: [] });
  };

  it("Rechnung, freistehende Brutto-Gutschrift, Teilgutschrift und Storno mit Rundungsbetrag sind gueltig (UBL und CII)", async () => {
    const { orgId, customerId } = await makeOrg("Rundung Validator GmbH");
    const inv = await createInvoiceComplete(orgId, grossInput(customerId, [{ unitGrossPriceCents: 999 }]).input, { ...base, grossTargetCents: 999 });
    const gs = grossInput(customerId, [{ unitGrossPriceCents: 999 }], "CREDIT_NOTE");
    const free = await createInvoiceComplete(orgId, gs.input, { ...base, grossTargetCents: gs.grossTargetCents });
    const minus = await createInvoiceComplete(orgId, grossInput(customerId, [{ unitGrossPriceCents: 103 }]).input, { ...base, grossTargetCents: 103 });
    const part = await createPartialCreditNote(minus.invoice.id, credit1(87), { orgId, actor: "test", now: NOW });
    await cancelInvoice(inv.invoice.id, { orgId, actor: "test", now: NOW });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { orgId, correctsInvoiceId: inv.invoice.id } });
    for (const id of [inv.invoice.id, free.invoice.id, minus.invoice.id, part.creditNote.id, storno.id]) {
      const data = (await loadEInvoiceData(id, orgId))!.data;
      await valid(buildXRechnungUBL(data));
      await valid(buildFacturXCII(data));
    }
  }, 600_000);
});

