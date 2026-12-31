import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { financeOverview, financeYears, findReceiptGaps } from "@/domain/reporting/finance-overview";
import { financeCsv } from "@/components/finance/finance-ui";

const NOW = new Date("2041-08-15T10:00:00.000Z");
let orgId: string;
let otherId: string;
let customerId: string;
let n = 0;

async function org(name: string, smallBusiness = false): Promise<string> {
  const o = await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", smallBusiness }, select: { id: true } });
  return o.id;
}

async function invoice(over: Record<string, unknown> = {}): Promise<string> {
  const i = await dbInternal.invoice.create({
    data: { orgId, customerId, number: `FIN-${++n}`, status: "FINALIZED", issueDate: new Date("2041-01-20T00:00:00Z"), netTotalCents: 10000, taxTotalCents: 1900, grossTotalCents: 11900, ...over } as never,
    select: { id: true },
  });
  return i.id;
}

async function pay(invoiceId: string, amountCents: number, paidAt: string, over: Record<string, unknown> = {}): Promise<void> {
  await dbInternal.payment.create({ data: { invoiceId, amountCents, paidAt: new Date(paidAt), ...over } as never });
}

async function receipt(over: Record<string, unknown> = {}, owner = orgId): Promise<string> {
  const r = await dbInternal.incomingInvoice.create({
    data: {
      orgId: owner, receivedAt: new Date("2041-03-05T00:00:00Z"), channel: "UPLOAD", originalFileName: `b${++n}.pdf`, originalMime: "application/pdf", originalSize: 1, originalSha256: `fin-${n}`,
      originalPath: "x", kind: "OTHER", issueDate: new Date("2041-03-04T00:00:00Z"), currency: "EUR", netCents: 5000, taxCents: 950, grossCents: 5950, supplierName: "Lieferant A", status: "CHECKED", createdBy: "test", ...over,
    } as never,
    select: { id: true },
  });
  return r.id;
}

beforeAll(async () => {
  orgId = await org("Finanz Test");
  otherId = await org("Finanz Fremd");
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" } as never, select: { id: true } })).id;
});

afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Finanzübersicht", () => {
  it("rechnet Einnahmen nach Zahltag, Ausgaben nach Belegdatum und die Steuer nach Ist und Soll", async () => {
    const a = await invoice();
    await pay(a, 11900, "2041-04-02T10:00:00Z");
    // Skonto und Verrechnung sind kein Geldeingang.
    await pay(a, 100, "2041-04-02T10:00:00Z", { isSkonto: true, method: "SKONTO" });
    await pay(a, 200, "2041-04-02T10:00:00Z", { method: "CREDIT_NOTE" });
    // Silvester 23:30 Berliner Zeit zählt noch in das Jahr, 00:30 danach nicht mehr.
    const b = await invoice({ issueDate: new Date("2041-12-01T00:00:00Z") });
    await pay(b, 5950, "2041-12-31T22:30:00Z");
    await pay(b, 5950, "2041-12-31T23:30:00Z");
    await receipt();
    await receipt({ docType: "CREDIT_NOTE", netCents: 1000, taxCents: 190, grossCents: 1190 });
    await receipt({ status: "REJECTED" });
    await receipt({}, otherId);

    const ist = await financeOverview(orgId, { year: 2041, basis: "IST" }, NOW);
    expect(ist.months[3]).toMatchObject({ incomeNetCents: 10000, outputVatCents: 1900 });
    expect(ist.months[11]).toMatchObject({ incomeNetCents: 5000, outputVatCents: 950 });
    expect(ist.months[2]).toMatchObject({ expenseNetCents: 4000, inputVatCents: 760, receiptCount: 2, resultCents: -4000 });
    expect(ist.totals).toMatchObject({ incomeNetCents: 15000, expenseNetCents: 4000, resultCents: 11000 });
    expect(ist.vat.map((v) => [v.period, v.balanceCents, v.ended])).toEqual([["Q1", -760, true], ["Q2", 1900, true], ["Q3", 0, false], ["Q4", 950, false]]);

    const soll = await financeOverview(orgId, { year: 2041 }, NOW);
    expect(soll.basis).toBe("SOLL");
    expect(soll.vat.map((v) => v.outputVatCents)).toEqual([1900, 0, 0, 1900]);
    expect(soll.vat[1].dueDate.toISOString().slice(0, 10)).toBe("2041-07-10");
    const csv = financeCsv(soll);
    expect(csv).toContain("April 2041;100,00;0,00;100,00;");
    expect(csv).toContain("Summe 2041;150,00;40,00;110,00;");
  });

  it("zählt Unklares nicht mit, sondern nennt es in der Vorbereitungsliste", async () => {
    const year = 2042;
    const now = new Date("2042-12-20T10:00:00Z");
    const d = (m: string) => new Date(`2042-${m}T00:00:00Z`);
    const base = { receivedAt: d("02-01"), issueDate: d("02-01"), supplierName: "B" };
    const noData = await receipt({ ...base, issueDate: null, netCents: null, taxCents: null, grossCents: null, supplierName: null, status: "NEW", originalFileName: "scan.pdf" });
    await receipt({ ...base, netCents: null, taxCents: null, status: "APPROVED" });
    await receipt({ ...base, currency: "USD" });
    const orig = await receipt({ ...base });
    await receipt({ ...base, duplicateOfId: orig });
    // Kopfdaten von Hand: Datum, Betrag und Steuer zählen.
    await receipt({ ...base, issueDate: null, currency: null, netCents: null, taxCents: null, grossCents: null, supplierName: null, manualJson: JSON.stringify({ supplierName: "Hand", issueDate: "2042-05-03", grossCents: 1190, netCents: 1000, currency: "EUR" }) });
    await invoice({ status: "DRAFT", number: null, issueDate: d("06-01") });
    await invoice({ status: "PARTIALLY_PAID", paidAmountCents: 900, issueDate: d("06-01") });
    const usd = await invoice({ status: "PAID", currency: "USD", issueDate: d("06-01"), fxRateMicros: null });
    await pay(usd, 11900, "2042-06-02T00:00:00Z");
    const usdRate = await invoice({ status: "PAID", currency: "USD", issueDate: d("06-01"), fxRateMicros: 2_000_000 });
    await pay(usdRate, 11900, "2042-06-02T00:00:00Z");

    const o = await financeOverview(orgId, { year, basis: "IST" }, now);
    expect(Object.fromEntries(o.tasks.map((t) => [t.key, [t.count, t.cents]]))).toEqual({
      RECEIPTS_WITHOUT_DATA: [1, null],
      RECEIPTS_UNCHECKED: [1, null],
      RECEIPTS_DUPLICATE: [1, null],
      RECEIPTS_WITHOUT_TAX: [1, 5950],
      RECEIPTS_FOREIGN_CURRENCY: [1, null],
      RECEIPTS_UNPAID: [1, 5950],
      INVOICE_DRAFTS: [1, null],
      INVOICES_OPEN: [1, 11000],
      PAYMENTS_WITHOUT_RATE: [1, null],
    });
    expect(o.tasks[0].examples).toEqual([{ id: noData, label: "scan.pdf", month: null }]);
    // 59,50 brutto ohne Steuerangabe + 50,00 netto.
    expect(o.months[1]).toMatchObject({ expenseNetCents: 10950, inputVatCents: 950 });
    expect(o.months[4]).toMatchObject({ expenseNetCents: 1000, inputVatCents: 190 });
    expect(o.months[5]).toMatchObject({ incomeNetCents: 5000, outputVatCents: 950 });
  });

  it("Beleg in Fremdwährung zählt mit dem gespeicherten Kurs in Euro", async () => {
    const eu = await org("Finanz Kurs");
    await receipt({ currency: "USD", netCents: 4000, taxCents: 760, grossCents: 4760, fxCurrency: "USD", fxRateMicros: 1_100_000 }, eu);
    // Kurs einer anderen Währung gilt nicht.
    await receipt({ currency: "USD", fxCurrency: "CHF", fxRateMicros: 1_000_000 }, eu);
    const o = await financeOverview(eu, { year: 2041 }, NOW);
    // 47,60 USD = 43,27 €, davon Steuer 7,60 USD = 6,91 €.
    expect(o.months[2]).toMatchObject({ expenseNetCents: 3636, inputVatCents: 691, receiptCount: 2 });
    expect(o.tasks.filter((t) => t.key === "RECEIPTS_FOREIGN_CURRENCY").map((t) => t.count)).toEqual([1]);
  });

  it("Kleinunternehmer: Ausgaben brutto, keine Umsatzsteuertabelle", async () => {
    const small = await org("Finanz Klein", true);
    await receipt({}, small);
    const o = await financeOverview(small, { year: 2041 }, NOW);
    expect(o.vat).toEqual([]);
    expect(o.months[2]).toMatchObject({ expenseNetCents: 5950, inputVatCents: 0 });
    expect(o.tasks).toEqual([]);
  });

  it("Jahre: vom ersten Beleg bis heute, ohne Daten nur das laufende Jahr", async () => {
    expect(await financeYears(orgId, new Date("2042-12-20T10:00:00Z"))).toEqual([2041, 2042]);
    expect(await financeYears(await org("Finanz Leer"), NOW)).toEqual([2041]);
  });
});

describe("findReceiptGaps", () => {
  const gaps = (months: number[], last: number) => findReceiptGaps(new Map([["X", new Set(months)]]), last);
  it("nennt Lücken nur bei regelmäßigen Lieferanten und nur in abgelaufenen Monaten", () => {
    expect(gaps([1, 2, 4, 5], 6)).toEqual([{ supplier: "X", months: [3, 6] }]);
    expect(gaps([1, 2, 3, 4], 4)).toEqual([]);
    expect(gaps([1, 12], 12)).toEqual([]);
    expect(gaps([1, 4, 7, 10], 12)).toEqual([]);
    // Erst seit September Kunde: davor fehlt nichts.
    expect(gaps([9, 10, 11], 12)).toEqual([{ supplier: "X", months: [12] }]);
  });
});
