/**
 * Geldvorschau: Kontostand (Auszug, spaetere Umsaetze, von Hand, unbekannt), offene Rechnungen, Abos, Belege, regelmaessige
 * Ausgaben ohne Doppelzaehlung, Umsatzsteuer, Mandantentrennung. Testjahr 2475.
 */
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { createExpense } from "@/domain/expense/manage";
import { setManualBalance } from "@/domain/forecast/balance";
import { cashForecast } from "@/domain/forecast/forecast";
import { createRecurring } from "@/domain/recurring/create";
import { prepareOrder } from "@/domain/transfer/orders";
import { mkIncoming } from "../helpers/accounting-incoming";
import { bookSale19, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx, TEST_IBANS } from "../helpers/bank-accounting";
import { mkPostingInvoice } from "../helpers/posting-fixtures";

const NOW = new Date("2475-05-08T09:00:00.000Z"); // Mittwoch
const at = (day: string) => new Date(`${day}T10:00:00.000Z`);
const org = () => mkReportOrg({ year: 2475, now: NOW });
/** Ohne Umsatzsteuer, damit nur der gepruefte Posten zaehlt. */
const plain = async () => {
  const o = await org();
  await setFiscalYearVat(o.orgId, 2475, { vatPeriod: "NONE", permanentExtension: false }, "test", { now: NOW });
  return o;
};
async function statement(o: ReportTestOrg, day: string, amountCents: number, iban: string = TEST_IBANS.A) {
  await dbInternal.bankStatementImport.update({ where: { id: o.importId }, data: { debitsIncluded: true } });
  await dbInternal.bankStatementBalance.create({ data: { orgId: o.orgId, importId: o.importId, accountIban: iban, statementRef: day, code: "CLBD", balanceDate: new Date(`${day}T00:00:00.000Z`), amountCents, currency: "EUR" } });
}
const items = async (o: ReportTestOrg, now = NOW) => (await cashForecast(o.orgId, now)).weeks.flatMap((w) => w.items);

describe("Geldvorschau", () => {
  it("fragt nach dem Kontostand, statt null anzunehmen", async () => {
    const o = await plain();
    const other = await plain();
    await mkAccountingTx(o, { day: "2475-05-02", direction: "CRDT", amountCents: 500 });
    expect(await cashForecast(o.orgId, NOW)).toMatchObject({ balance: null, weeks: [] });
    await setManualBalance(o.orgId, -30_000, "test", NOW);
    const f = await cashForecast(o.orgId, NOW);
    expect(f.balance).toMatchObject({ totalCents: -30_000, asOf: "2475-05-08", parts: [{ kind: "MANUAL" }] });
    expect(f.weeks.at(-1)!.endCents).toBe(-30_000);
    expect((await cashForecast(other.orgId, NOW)).balance).toBeNull();
  });

  it("nimmt den juengsten Auszugssaldo plus spaetere Umsaetze; ein neuerer Stand von Hand geht vor", async () => {
    const o = await plain();
    await statement(o, "2475-04-30", 100_000);
    await statement(o, "2475-05-05", 200_000);
    await mkAccountingTx(o, { day: "2475-05-05", direction: "DBIT", amountCents: 7 }); // schon im Saldo
    await mkAccountingTx(o, { day: "2475-05-06", direction: "DBIT", amountCents: 30_000 });
    await mkAccountingTx(o, { day: "2475-05-07", direction: "CRDT", amountCents: 5_000 });
    await mkAccountingTx(o, { day: "2475-05-07", direction: "CRDT", amountCents: 5_000, accountIban: TEST_IBANS.B });
    const f = await cashForecast(o.orgId, NOW);
    expect(f.balance).toMatchObject({ totalCents: 175_000, asOf: "2475-05-07" });
    expect(f.hints.join(" ")).toMatch(/Ohne Kontostand und deshalb nicht enthalten: DE02/);
    expect(f.hints.join(" ")).toMatch(/4 Zahlungen sind noch nicht zugeordnet/);
    await setManualBalance(o.orgId, 1_000, "test", NOW);
    expect((await cashForecast(o.orgId, NOW)).balance).toMatchObject({ totalCents: 1_000, parts: [{ kind: "MANUAL" }] });
    await statement(o, "2475-05-09", 250_000);
    expect((await cashForecast(o.orgId, new Date("2475-05-20T09:00:00.000Z"))).hints[0]).toMatch(/11 Tage alt/);
  });

  it("offene Rechnungen zur Faelligkeit; Ueberfaelliges getrennt und nicht eingerechnet", async () => {
    const o = await plain();
    await setManualBalance(o.orgId, 0, "test", NOW);
    const late = await mkPostingInvoice(o, at("2475-03-01"), { netCents: 10_000 });
    const due = await mkPostingInvoice(o, at("2475-05-02"), { netCents: 20_000 });
    const f = await cashForecast(o.orgId, NOW);
    expect(f.overdueInvoices.map((i) => [i.href, i.cents])).toEqual([[`/rechnungen/${late.id}`, 11_900]]);
    expect(f.weeks.flatMap((w) => w.items).map((i) => [i.kind, i.href, i.cents])).toEqual([["INVOICE", `/rechnungen/${due.id}`, 23_800]]);
    expect(f.weeks.at(-1)!.endCents).toBe(23_800);
  });

  it("Abos: Lauf plus Zahlungsziel, brutto, bis zum Ende des Abos", async () => {
    const o = await plain();
    await setManualBalance(o.orgId, 0, "test", NOW);
    await createRecurring(o.orgId, { customerId: o.customerId, title: "Wartung", interval: "MONTHLY", intervalCount: 1, startDate: new Date("2475-05-15"), endDate: new Date("2475-06-20"), paymentTermsDays: 10, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Wartung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 5000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] });
    expect((await items(o)).map((i) => [i.kind, i.day, i.cents])).toEqual([["SUBSCRIPTION", "2475-05-25", 5950], ["SUBSCRIPTION", "2475-06-25", 5950]]);
  });

  it("offene Belege: Ueberfaelliges diese Woche, vorbereitete Ueberweisung am Ausfuehrungstag, Gutschrift und Bezahltes nicht", async () => {
    const o = await plain();
    await setManualBalance(o.orgId, 0, "test", NOW);
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { iban: TEST_IBANS.A } });
    const mk = async (grossCents: number, dueAt: string | null, more: object = {}) => {
      const id = await mkIncoming(o.orgId, { issueDate: at("2475-05-01"), grossCents, ...more });
      if (dueAt) await dbInternal.incomingInvoice.update({ where: { id }, data: { dueAt: new Date(`${dueAt}T00:00:00.000Z`) } });
      return id;
    };
    await mk(100, "2475-04-20");
    await mk(200, null);
    await mk(300, "2475-06-01", { status: "PAID" });
    await mk(400, "2475-06-01", { docType: "CREDIT_NOTE" });
    const manual = { supplierName: "Papier KG", number: "P-1", issueDate: "2475-05-01", currency: "EUR", grossCents: 500, iban: TEST_IBANS.B, ibanConfirmed: true };
    const wired = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, currency: null, number: null, supplierName: null, manualJson: JSON.stringify(manual) });
    await prepareOrder(o.orgId, { requestKey: randomUUID(), executionDay: "2475-05-28", expectedTotalCents: 500, items: [{ incomingInvoiceId: wired, skonto: false, ibanConfirmed: false }] }, "test", NOW);
    expect((await items(o)).map((i) => [i.day, i.cents, i.note])).toEqual([
      ["2475-05-08", -100, "fällig seit 20.04.2475"],
      ["2475-05-15", -200, "ohne Fälligkeit, gerechnet mit 14 Tagen"],
      ["2475-05-28", -500, "Überweisung vorbereitet"],
    ]);
  });

  it("regelmaessige Ausgabe zaehlt nicht doppelt, wenn ihr Beleg da ist", async () => {
    const o = await plain();
    await setManualBalance(o.orgId, 0, "test", NOW);
    await createExpense(o.orgId, { name: "Hosting Muster GmbH", interval: "MONTHLY", amountCents: 4900, nextDue: "2475-05-10" }, null, "test", NOW);
    expect((await items(o)).map((i) => [i.kind, i.day, i.cents])).toEqual([["EXPENSE", "2475-05-10", -4900], ["EXPENSE", "2475-06-10", -4900], ["EXPENSE", "2475-07-10", -4900], ["EXPENSE", "2475-08-10", -4900]]);
    const id = await mkIncoming(o.orgId, { issueDate: at("2475-05-08"), grossCents: 5000, supplierName: "Hosting Muster GmbH" });
    await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: NOW } });
    expect((await items(o)).map((i) => [i.kind, i.day, i.cents])).toEqual([["RECEIPT", "2475-05-22", -5000], ["EXPENSE", "2475-06-10", -4900], ["EXPENSE", "2475-07-10", -4900], ["EXPENSE", "2475-08-10", -4900]]);
  });

  it("Umsatzsteuer: abgelaufener Zeitraum mit Buchungswert, kuenftige mit dem Mittel; ohne Buchhaltung nur ein Hinweis", async () => {
    const o = await org();
    await setFiscalYearVat(o.orgId, 2475, { vatPeriod: "MONTH", permanentExtension: false }, "test", { now: NOW });
    await setManualBalance(o.orgId, 0, "test", NOW);
    await bookSale19(o, "2475-02-10", 100_000);
    await bookSale19(o, "2475-04-10", 200_000);
    // Mittel aus Februar bis April: (190 + 0 + 380) / 3 = 190 Euro.
    const vat = (await items(o)).filter((i) => i.kind === "VAT");
    expect(vat.map((i) => [i.label, i.cents])).toEqual([["Umsatzsteuer 04/2475", -38_000], ["Umsatzsteuer 05/2475", -19_000], ["Umsatzsteuer 06/2475", -19_000]]);
    expect(vat[1]!.note).toMatch(/geschätzt, Mittel aus 3 Zeiträumen/);
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    const off = await cashForecast(o.orgId, NOW);
    expect(off.weeks.flatMap((w) => w.items)).toEqual([]);
    expect(off.hints.join(" ")).toMatch(/Umsatzsteuer ist nicht enthalten/);
  });
});
