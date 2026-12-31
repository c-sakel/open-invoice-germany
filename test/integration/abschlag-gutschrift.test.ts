/**
 * Gutschriften auf Abschlagsrechnungen in der Schlussrechnung, Erstattung beim Storno nach einer Teilgutschrift und
 * Umsatzgrenzen bei Schlussrechnungen.
 *
 * Eigenes Jahr 2279 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { getCancelPreview } from "@/domain/invoice/cancel-preview";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createDraftInvoice } from "@/domain/invoice/create";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { documentCheckWarnings } from "@/domain/invoice/finalize-warnings";
import { recordPayment } from "@/domain/invoice/payment";
import { ossThreshold } from "@/domain/reporting/oss";
import { loadDeductedTaxEurCents } from "@/domain/fx/snapshot";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { mkPostingOrg, pay as bookPayment, tasksOf } from "../helpers/posting-fixtures";
import type { CreateInvoiceInput } from "@/schemas";

const FIX = new Date("2279-05-01T10:00:00.000Z");
const opts = { now: FIX };

let orgId: string;
let customerId: string;

const item = (over: Record<string, unknown> = {}) => ({
  lineType: "ITEM" as const, description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 1_000_000, taxRate: 19, taxCategory: "S" as const, discountPermille: 0, discountCents: 0, ...over,
});
const makeQuote = (lines: Record<string, unknown>[] = [item()], over: Record<string, unknown> = {}) => createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, ...over }, opts);
const draftDownpayment = (sourceId: string, over: Record<string, unknown> = { mode: "PERCENT", permille: 300 }) => createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId, ...over }, opts);
const downpayment = async (sourceId: string, over?: Record<string, unknown>) => finalizeInvoice((await draftDownpayment(sourceId, over)).id, opts);
const finalOf = async (sourceId: string) => finalizeInvoice((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId }, opts)).id, opts);
const credit = (id: string, netCents: number, over: Record<string, unknown> = {}) =>
  createPartialCreditNote(id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: netCents, taxRate: 19, taxCategory: "S", ...over }] }, { orgId, now: FIX });
const pay = (id: string, amountCents: number) => recordPayment(id, { amountCents, method: "TRANSFER", paidAt: FIX, isSkonto: false, applySkonto: false }, opts);

async function makeOrg(legalName: string, countryCode = "DE") {
  const org = await dbInternal.organization.create({
    data: { legalName, addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  const customer = await dbInternal.customer.create({
    data: { orgId: org.id, name: "Muster Kunde", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Musterstadt", type: countryCode === "DE" ? "BUSINESS" : "CONSUMER", countryCode },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  // Belegnummern sind global eindeutig: je Organisation ein eigenes Praefix.
  await dbInternal.numberRange.createMany({
    data: ["INVOICE", "CREDIT_NOTE"].map((docType) => ({ orgId: org.id, docType, year: 2279, prefix: `${legalName.slice(0, 3)}${docType[0]}-`, isActive: true })),
  });
  return { orgId: org.id, customerId: customer.id };
}

beforeAll(async () => {
  ({ orgId, customerId } = await makeOrg("Abschlag Test GmbH"));
});

describe("Schlussrechnung nach Gutschrift auf den Abschlag", () => {
  it("zieht nur den Rest des Abschlags ab", async () => {
    const q = await makeQuote();
    const dp = await downpayment(q.id);
    expect(dp.grossTotalCents).toBe(357_000);
    await credit(dp.id, 100_000);
    const f = await finalOf(q.id);
    expect(f).toMatchObject({ grossTotalCents: 1_190_000, prepaidCents: 238_000, payableCents: 952_000, status: "FINALIZED" });
    const rows = await dbInternal.finalInvoiceDeduction.findMany({ where: { finalInvoiceId: f.id } });
    expect(rows.map((r) => [r.netCents, r.taxCents, r.grossCents])).toEqual([[200_000, 38_000, 238_000]]);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { entityId: f.id, action: "FINALIZE" } });
    expect(log.diffJson).toContain("creditedDownpayments");
  });

  it("voll gutgeschriebener, unbezahlter Abschlag: volle Leistung bleibt zu zahlen", async () => {
    const q = await makeQuote();
    const dp = await downpayment(q.id);
    await credit(dp.id, 300_000);
    const f = await finalOf(q.id);
    expect(f).toMatchObject({ prepaidCents: 0, payableCents: 1_190_000 });
    expect(await dbInternal.finalInvoiceDeduction.count({ where: { finalInvoiceId: f.id } })).toBe(0);
  });

  it("zwei Saetze, zwei Abschlaege, mehrere Gutschriften: Zahlbetrag ist Gesamt minus wirksame Abschlaege", async () => {
    const q = await makeQuote([item({ unitNetPriceCents: 100_005 }), item({ unitNetPriceCents: 50_005, taxRate: 7 })]);
    const [a, b] = [await downpayment(q.id, { mode: "PERCENT", permille: 333 }), await downpayment(q.id, { mode: "PERCENT", permille: 333 })];
    const credits = [await credit(a.id, 3_333), await credit(a.id, 1_111, { taxRate: 7 }), await credit(b.id, 2_222), await credit(b.id, 777)];
    const f = await finalOf(q.id);
    const effective = a.grossTotalCents + b.grossTotalCents + credits.reduce((s, c) => s + c.creditNote.grossTotalCents, 0);
    expect(f.prepaidCents).toBe(effective);
    expect(f.payableCents).toBe(q.grossTotalCents - effective);
  });

  it("nach einer Gutschrift ist der gutgeschriebene Teil wieder als Abschlag moeglich", async () => {
    const q = await makeQuote();
    const dp = await downpayment(q.id, { mode: "PERCENT", permille: 1000 });
    await expect(draftDownpayment(q.id, { mode: "AMOUNT", amountCents: 100_000 })).rejects.toThrow(/uebersteigen/);
    await credit(dp.id, 100_000);
    await downpayment(q.id, { mode: "AMOUNT", amountCents: 100_000 });
    expect(await finalOf(q.id)).toMatchObject({ payableCents: 0, status: "PAID" });
  });

  it("Gutschrift auf einen verrechneten Abschlag wird abgelehnt, nach Storno der Schlussrechnung geht sie", async () => {
    const q = await makeQuote();
    const dp = await downpayment(q.id);
    const f = await finalOf(q.id);
    await expect(credit(dp.id, 100_000)).rejects.toThrow(/Schlussrechnung/);
    await cancelInvoice(f.id, { orgId, now: FIX });
    await credit(dp.id, 100_000);
    expect((await finalOf(q.id)).payableCents).toBe(952_000);
  });

  it("Storno der Schlussrechnung hebt genau den verbliebenen Betrag auf", async () => {
    const q = await makeQuote();
    const dp = await downpayment(q.id);
    await credit(dp.id, 100_000);
    const f = await finalOf(q.id);
    expect((await cancelInvoice(f.id, { orgId, now: FIX })).creditNote.grossTotalCents).toBe(-952_000);
  });

  it("Fremdwaehrung: EUR-Steuer der Abschlaege nur fuer den Rest, zum Kurs des Abschlags", async () => {
    const q = await makeQuote([item()], { currency: "USD" });
    const draft = await draftDownpayment(q.id);
    await dbInternal.invoice.update({ where: { id: draft.id }, data: { fxOverrideMicros: 1_250_000 } });
    const dp = await finalizeInvoice(draft.id, opts);
    await credit(dp.id, 100_000);
    const fd = await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: q.id }, opts);
    await dbInternal.invoice.update({ where: { id: fd.id }, data: { fxOverrideMicros: 1_000_000 } });
    const f = await finalizeInvoice(fd.id, opts);
    expect(f.payableCents).toBe(952_000);
    // 380,00 USD Steuer im Rest des Abschlags zu 1,25 = 304,00 EUR.
    expect(await loadDeductedTaxEurCents(dbInternal, f.id)).toBe(30_400);
  });
});

describe("Erstattung beim Storno nach einer Teilgutschrift", () => {
  const invoice = async () =>
    finalizeInvoice((await createDraftInvoice(orgId, { customerId, issueDate: FIX, deliveryDate: FIX, lines: [item({ unitNetPriceCents: 100_000 })] } as unknown as CreateInvoiceInput)).id, opts);
  const storno = async (id: string) => {
    const preview = await getCancelPreview(id, orgId);
    const res = await cancelInvoice(id, { orgId, now: FIX });
    expect(preview.refundDueCents).toBe(res.refundDueCents);
    return res.refundDueCents;
  };

  it("bezahlt, dann gutgeschrieben: nur noch der Rest", async () => {
    const inv = await invoice();
    await pay(inv.id, 119_000);
    expect((await credit(inv.id, 30_000)).refundDueCents).toBe(35_700);
    expect(await storno(inv.id)).toBe(83_300);
  });

  it("gutgeschrieben, dann den Rest bezahlt: der Rest", async () => {
    const inv = await invoice();
    expect((await credit(inv.id, 30_000)).refundDueCents).toBe(0);
    await pay(inv.id, 83_300);
    expect(await storno(inv.id)).toBe(83_300);
  });

  it("teilbezahlt, Gutschrift teils verrechnet und teils erstattet", async () => {
    const inv = await invoice();
    await pay(inv.id, 100_000);
    expect((await credit(inv.id, 30_000)).refundDueCents).toBe(16_700);
    expect(await storno(inv.id)).toBe(83_300);
  });

  it("wenig bezahlt: hoechstens die Zahlung", async () => {
    const inv = await invoice();
    await pay(inv.id, 50_000);
    await credit(inv.id, 30_000);
    expect(await storno(inv.id)).toBe(50_000);
  });

  it("ohne Teilgutschrift unveraendert die ganze Zahlung", async () => {
    const inv = await invoice();
    await pay(inv.id, 119_000);
    expect(await storno(inv.id)).toBe(119_000);
  });
});

describe("Umsatzgrenzen", () => {
  it("Kleinunternehmer: die Warnung zaehlt bei der Schlussrechnung nur den Rest nach Abschlaegen", async () => {
    const notes = "Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer";
    const own = await makeOrg("Kleinunternehmer Test");
    const q = await createBusinessDocument(own.orgId, { kind: "ANGEBOT", customerId: own.customerId, taxScheme: "KLEINUNTERNEHMER", lines: [item({ unitNetPriceCents: 8_000_000, taxRate: 0, taxCategory: "E" })] }, opts);
    const dp = await createDownpaymentInvoice(own.orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 750 }, opts);
    await dbInternal.invoice.update({ where: { id: dp.id }, data: { notes } });
    await finalizeInvoice(dp.id, opts);
    const f = await createFinalInvoice(own.orgId, { sourceType: "QUOTE", sourceId: q.id }, opts);
    await dbInternal.invoice.update({ where: { id: f.id }, data: { notes } });
    const codes = async (type: string) => (await documentCheckWarnings(own.orgId, { ...f, type }, FIX)).map((w) => w.code);
    expect(await codes("FINAL")).not.toContain("ku-grenze");
    expect(await codes("INVOICE")).toContain("ku-grenze");
    expect(await finalizeInvoice(f.id, opts)).toMatchObject({ payableCents: 2_000_000, taxTotalCents: 0 });
  });

  it("OSS-Schwelle: Gutschrift auf den Abschlag zaehlt genau einmal", async () => {
    const own = await makeOrg("Fernverkauf Test GmbH", "FR");
    await dbInternal.documentSettings.create({ data: { orgId: own.orgId, ossCountMode: "ALL_EU_B2C" } });
    const q = await createBusinessDocument(own.orgId, { kind: "ANGEBOT", customerId: own.customerId, taxScheme: "REGULAR", lines: [item({ unitNetPriceCents: 500_000 })] }, opts);
    const dp = await finalizeInvoice((await createDownpaymentInvoice(own.orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 400 }, opts)).id, opts);
    await createPartialCreditNote(dp.id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 50_000, taxRate: 19, taxCategory: "S" }] }, { orgId: own.orgId, now: FIX });
    await finalizeInvoice((await createFinalInvoice(own.orgId, { sourceType: "QUOTE", sourceId: q.id }, opts)).id, opts);
    expect((await ossThreshold(own.orgId, 2279)).current.netEurCents).toBe(500_000);
  });
});

describe("Buchungen", () => {
  // Eigenes Buchungsjahr 2429, eigene Nummernpraefixe (mkPostingOrg).
  const at = (month: number) => new Date(Date.UTC(2429, month - 1, 4, 10));

  it.each(["SOLL", "IST"] as const)("%s: Abschlag, Gutschrift dazu, Schlussrechnung, alles bezahlt: Umsatz und Steuer genau einmal", async (taxation) => {
    const o = await mkPostingOrg({ year: 2429, taxation });
    const q = await createBusinessDocument(o.orgId, { kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", lines: [item({ unitNetPriceCents: 100_000 })] }, { now: at(3) });
    const dp = await finalizeInvoice((await createDownpaymentInvoice(o.orgId, { sourceType: "QUOTE", sourceId: q.id, mode: "PERCENT", permille: 300 }, { now: at(3) })).id, { now: at(3) });
    await createPartialCreditNote(dp.id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 10_000, taxRate: 19 }] }, { orgId: o.orgId, now: at(3) });
    await bookPayment(o, dp.id, 23_800, at(4));
    const f = await finalizeInvoice((await createFinalInvoice(o.orgId, { sourceType: "QUOTE", sourceId: q.id }, { now: at(5) })).id, { now: at(5) });
    expect(f.payableCents).toBe(95_200);
    await bookPayment(o, f.id, 95_200, at(6));
    await runPostingTasks({ orgId: o.orgId, now: at(7) });

    expect((await tasksOf(o.orgId)).filter((t) => t.status !== "POSTED" && t.status !== "SKIPPED")).toEqual([]);
    const lines = await dbInternal.journalLine.findMany({ where: { orgId: o.orgId }, select: { side: true, amountCents: true, vatKz: true, vatBaseCents: true, accountNumber: true, ledgerAccount: { select: { systemKey: true } } } });
    const balance = new Map<string, number>();
    for (const l of lines) {
      const key = l.ledgerAccount.systemKey ?? String(l.accountNumber);
      balance.set(key, (balance.get(key) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
    }
    expect(Object.fromEntries([...balance].filter(([, v]) => v !== 0))).toEqual({ BANK: 119_000, VAT_OUT_19: -19_000, "8400": -100_000 });
    expect(lines.filter((l) => l.vatKz === "81").reduce((s, l) => s + (l.vatBaseCents ?? 0), 0)).toBe(100_000);
  }, 60_000);
});
