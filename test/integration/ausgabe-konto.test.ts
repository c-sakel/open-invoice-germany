/** Zahlungsmethode mit eigenem Konto: Rechnung (Entwurf und festgeschrieben), Mail und Mahnung nennen dasselbe Konto. */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createDunning } from "@/domain/dunning/create";
import { buildTemplateContext } from "@/domain/email/context";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { buildDunningPdfData } from "@/lib/pdf/dunning-data";
import type { CreateInvoiceInput } from "@/schemas";

const NOW = new Date("2058-03-10T10:00:00.000Z");
const DUE = new Date("2058-03-20T00:00:00.000Z");
const FIRM_IBAN = "DE02120300000000202051";
const OWN = { iban: "DE89370400440532013000", bic: "COBADEFFXXX" };
let orgId: string;
let customerId: string;
let methodId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Kontotest GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE111222333", taxNumber: "1", iban: FIRM_IBAN, bic: "BYLADEM1001", bankName: "Firmenbank" },
  });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  for (const [type, prefix] of [["INVOICE", "AKT-"], ["DUNNING", "AKTM-"]] as const) {
    await updateNumberRange(orgId, type, { pattern: "{PREFIX}{SEQ:5}", prefix, seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  }
  methodId = (
    await dbInternal.paymentMethod.create({
      data: { orgId, code: "ZWEITKONTO", name: "Überweisung Zweitkonto", untdidCode: "58", bankIban: OWN.iban, bankBic: OWN.bic, bankName: "Zweitbank" },
    })
  ).id;
  const c = await dbInternal.customer.create({
    data: { orgId, name: "Kunde GmbH", addressLine1: "Marktplatz 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org" },
  });
  customerId = c.id;
});

const draft = (paymentMethodId: string | undefined) =>
  createDraftInvoice(orgId, {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: NOW, deliveryDate: NOW, dueDate: DUE, paymentMethodId,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as CreateInvoiceInput);

describe("Platzhalter in Zahlungsbedingungen", () => {
  it("werden an der Rechnung wie am Angebot aufgeloest, in PDF-Text und BT-20, auch vor den Skonto-Zeilen", async () => {
    const terms = "Zahlbar bis {{document.dueDate}} auf {{payment.iban}}, {{customer.name}}.";
    const resolved = `Zahlbar bis ${DUE.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })} auf ${OWN.iban}, Kunde GmbH.`;
    const inv = await createDraftInvoice(orgId, {
      customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: NOW, deliveryDate: NOW, dueDate: DUE, paymentMethodId: methodId, paymentTerms: terms, skonto1Permille: 20, skonto1Days: 7,
      lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    } as CreateInvoiceInput);
    await finalizeInvoice(inv.id, { now: NOW });
    const data = (await loadEInvoiceData(inv.id, orgId))!.data;
    expect(data.paymentTerms).toBe(resolved);
    expect(data.paymentTermsHuman).toMatch(new RegExp(`^${resolved.replace(/[.]/g, "\\.")}\n`));
    expect(data.paymentTermsNote).toContain(`#SKONTO#TAGE=7#PROZENT=2.00#\n${resolved}`);
    // Der gespeicherte Text bleibt die Vorlage.
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).paymentTerms).toBe(terms);
  });
});

describe("Konto der Zahlungsmethode", () => {
  it("steht in Entwurf, Rechnung, Mail und Mahnung", async () => {
    const inv = await draft(methodId);
    expect((await loadEInvoiceData(inv.id, orgId))?.data).toMatchObject({ ...OWN, bankName: "Zweitbank", paymentMeans: OWN });
    await finalizeInvoice(inv.id, { now: NOW });
    expect((await loadEInvoiceData(inv.id, orgId))?.data).toMatchObject({ ...OWN, bankName: "Zweitbank", paymentMeans: OWN });
    expect((await buildTemplateContext(orgId, "INVOICE", inv.id)).ctx).toMatchObject({ payment: OWN, company: { iban: FIRM_IBAN } });

    const dunningId = (await createDunning(inv.id, { now: new Date("2058-05-10T10:00:00.000Z"), force: true })).dunning.id;
    expect((await buildTemplateContext(orgId, "DUNNING", dunningId)).ctx).toMatchObject({ payment: OWN });
    const d = await dbInternal.dunning.findUniqueOrThrow({ where: { id: dunningId }, include: { stage: true, invoice: { include: { org: true, customer: true } } } });
    expect(buildDunningPdfData(d, d.invoice).seller).toMatchObject({ ...OWN, bankName: "Zweitbank" });
  });

  it("ohne eigenes Konto bleibt das Firmenkonto", async () => {
    const inv = await draft(undefined);
    await finalizeInvoice(inv.id, { now: NOW });
    expect((await loadEInvoiceData(inv.id, orgId))?.data).toMatchObject({ iban: FIRM_IBAN, bankName: "Firmenbank" });
    expect((await buildTemplateContext(orgId, "INVOICE", inv.id)).ctx).toMatchObject({ payment: { iban: FIRM_IBAN } });
  });
});
