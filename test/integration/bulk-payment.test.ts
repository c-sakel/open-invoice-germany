/** Mehrere Rechnungen als bezahlt markieren: je Rechnung eine eigene Zahlung und ein eigenes Ergebnis. Testjahr 2474, erfundene Werte. */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { payInvoicesBulk } from "@/domain/invoice/bulk-payment";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { recordPayment } from "@/domain/invoice/payment";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { recordPaymentSchema, type CreateInvoiceInput } from "@/schemas";

const NOW = new Date("2474-03-02T10:00:00.000Z");
const PAY = { paidOn: "2474-03-05", method: "TRANSFER" };
const org: Record<"eigene" | "fremde", { id: string; customerId: string }> = {} as never;

async function mkOrg(name: string, prefix: string) {
  const o = await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Musterweg 1", postalCode: "12345", city: "Musterstadt", vatId: "DE123456789", taxNumber: "33/123/45678" } });
  const c = await dbInternal.customer.create({ data: { orgId: o.id, name: "Kunde Muster", addressLine1: "Musterweg 2", postalCode: "12345", city: "Musterstadt", type: "BUSINESS" } });
  await ensureOrgMasterdata(dbInternal, o.id);
  for (const t of ["INVOICE", "CREDIT_NOTE"]) await updateNumberRange(o.id, t, { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: `${prefix}${t[0]}-`, seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", NOW);
  return { id: o.id, customerId: c.id };
}
async function draft(o: { id: string; customerId: string }): Promise<string> {
  const input = {
    customerId: o.customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: NOW, deliveryDate: NOW,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10_000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as unknown as CreateInvoiceInput;
  return (await createDraftInvoice(o.id, input, { now: NOW })).id;
}
async function final(o: { id: string; customerId: string }): Promise<string> {
  return (await finalizeInvoice(await draft(o), { now: NOW })).id;
}
const state = (id: string) => dbInternal.invoice.findUniqueOrThrow({ where: { id }, select: { status: true, paidAmountCents: true, payments: { select: { amountCents: true, method: true } } } });

beforeAll(async () => {
  org.eigene = await mkOrg("Sammelzahlung Test GmbH", "SZA");
  org.fremde = await mkOrg("Fremde Test GmbH", "SZB");
});

describe("payInvoicesBulk", () => {
  it("bucht je Rechnung den offenen Rest; ein zweiter Lauf bucht nichts doppelt", async () => {
    const [full, part] = [await final(org.eigene), await final(org.eigene)];
    await recordPayment(part, recordPaymentSchema.parse({ amountCents: 1_900, method: "TRANSFER", paidAt: "2474-03-03" }), { orgId: org.eigene.id });
    const r = await payInvoicesBulk(org.eigene.id, { ...PAY, ids: [full, part, full] }, { actor: "test" });
    expect(r.map((i) => [i.id, i.ok, i.amountCents])).toEqual([[full, true, 11_900], [part, true, 10_000]]);
    expect(await state(full)).toEqual({ status: "PAID", paidAmountCents: 11_900, payments: [{ amountCents: 11_900, method: "TRANSFER" }] });
    expect((await state(part)).status).toBe("PAID");
    const again = await payInvoicesBulk(org.eigene.id, { ...PAY, ids: [full, part] }, { actor: "test" });
    expect(again.map((i) => [i.ok, i.text])).toEqual([[false, "War schon bezahlt."], [false, "War schon bezahlt."]]);
    expect((await state(part)).payments).toHaveLength(2);
  });

  it("Entwurf, storniert und fremd werden übersprungen, die übrige Rechnung wird gebucht", async () => {
    const [entwurf, storniert, fremd, offen] = [await draft(org.eigene), await final(org.eigene), await final(org.fremde), await final(org.eigene)];
    await cancelInvoice(storniert, { orgId: org.eigene.id, now: NOW, actor: "test" } as Parameters<typeof cancelInvoice>[1]);
    const r = await payInvoicesBulk(org.eigene.id, { ...PAY, ids: [entwurf, storniert, fremd, offen] }, { actor: "test" });
    expect(r.map((i) => i.ok)).toEqual([false, false, false, true]);
    expect(r[2]).toMatchObject({ number: null, text: "Rechnung nicht gefunden." });
    expect(await state(fremd)).toMatchObject({ status: "FINALIZED", paidAmountCents: 0, payments: [] });
    expect((await state(entwurf)).payments).toEqual([]);
  });

  it("lehnt leere Auswahl und falsches Datum ab", async () => {
    await expect(payInvoicesBulk(org.eigene.id, { ...PAY, ids: [] }, { actor: "test" })).rejects.toThrow();
    await expect(payInvoicesBulk(org.eigene.id, { ids: ["x"], paidOn: "05.03.2474", method: "TRANSFER" }, { actor: "test" })).rejects.toThrow();
  });
});
