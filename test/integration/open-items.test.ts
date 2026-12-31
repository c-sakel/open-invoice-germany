import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { ageBucket, openItems, openItemsCsv } from "@/domain/reporting/open-items";
import { contactTotals } from "@/domain/reporting/contact-totals";
import { mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { bankIncomingPayment, incomingOpen, mkReportOrg } from "../helpers/accounting-report";
import { mkPostingInvoice, pay } from "../helpers/posting-fixtures";

const NOW = new Date("2041-08-15T10:00:00.000Z");
let orgId: string;
let otherId: string;
let anna: string;
let bert: string;
let n = 0;

const org = async (legalName: string): Promise<string> => (await dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
const customer = async (owner: string, name: string): Promise<string> =>
  (await dbInternal.customer.create({ data: { orgId: owner, name, addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" } as never, select: { id: true } })).id;

async function invoice(customerId: string, over: Record<string, unknown> = {}, owner = orgId): Promise<string> {
  const i = await dbInternal.invoice.create({
    data: { orgId: owner, customerId, number: `OP-${++n}`, status: "SENT", issueDate: new Date("2041-05-01T00:00:00Z"), dueDate: new Date("2041-05-15T00:00:00Z"), netTotalCents: 10000, taxTotalCents: 1900, grossTotalCents: 11900, ...over } as never,
    select: { id: true },
  });
  return i.id;
}
/** Zahlung mit nachgeführtem Stand, wie es die Zahlungserfassung hinterlässt. */
async function paid(invoiceId: string, amountCents: number, paidAt: string, over: Record<string, unknown> = {}): Promise<void> {
  await dbInternal.payment.create({ data: { invoiceId, amountCents, paidAt: new Date(paidAt), ...over } as never });
  const i = await dbInternal.invoice.update({ where: { id: invoiceId }, data: { paidAmountCents: { increment: amountCents } }, select: { paidAmountCents: true, grossTotalCents: true, payableCents: true } });
  await dbInternal.invoice.update({ where: { id: invoiceId }, data: { status: i.paidAmountCents >= (i.payableCents ?? i.grossTotalCents) ? "PAID" : i.paidAmountCents > 0 ? "PARTIALLY_PAID" : "SENT" } });
}

beforeAll(async () => {
  orgId = await org("Posten Test");
  otherId = await org("Posten Fremd");
  anna = await customer(orgId, "Anna Muster");
  bert = await customer(orgId, "Bert Beispiel");
});
afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Altersstufen", () => {
  it("wechselt genau nach 30, 60 und 90 Tagen", () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(ageBucket)).toEqual(["NOT_DUE", "D1_30", "D1_30", "D31_60", "D31_60", "D61_90", "D61_90", "D90_PLUS"]);
  });
});

describe("Kunden schulden mir", () => {
  it("zählt Reste je Währung, trennt Gutschriften ab und rechnet einen vergangenen Stichtag zurück", async () => {
    const partial = await invoice(anna);
    await paid(partial, 4000, "2041-06-10T09:00:00Z");
    await paid(partial, 2000, "2041-08-01T09:00:00Z");
    const done = await invoice(anna, { issueDate: new Date("2041-06-01T00:00:00Z"), dueDate: new Date("2041-06-30T00:00:00Z") });
    await paid(done, 11900, "2041-07-20T09:00:00Z");
    // Rücknahme einer Zahlung nach dem Stichtag: damals galt die Zahlung noch.
    const reversed = await invoice(anna, { grossTotalCents: 5000, dueDate: new Date("2041-08-14T00:00:00Z") });
    await paid(reversed, 5000, "2041-05-20T09:00:00Z");
    await paid(reversed, -5000, "2041-08-02T09:00:00Z", { kind: "REVERSAL" });
    // Schlussrechnung: nur der Rest nach Abschlägen. Fremdwährung getrennt. Ohne Fälligkeit nie überfällig.
    await invoice(anna, { type: "FINAL", payableCents: 2000, dueDate: new Date("2041-08-15T00:00:00Z") });
    await invoice(anna, { currency: "CHF", dueDate: null });
    // Fällig heute, Silvesterrechnung mit Uhrzeit, Entwurf und Zukunft zählen nicht falsch mit.
    await invoice(bert, { issueDate: new Date("2041-08-15T09:59:00Z"), dueDate: new Date("2041-08-29T00:00:00Z") });
    await invoice(bert, { status: "DRAFT", number: null });
    await invoice(bert, { issueDate: new Date("2041-08-16T00:00:00Z") });
    // Freistehende Gutschrift: getrennt, mindert nichts.
    await invoice(bert, { type: "CREDIT_NOTE", status: "FINALIZED", grossTotalCents: -3000, netTotalCents: -3000 });
    await invoice(await customer(otherId, "Fremd"), {}, otherId);

    const r = await openItems(orgId, {}, { now: NOW });
    expect(r).toMatchObject({ asOf: "2041-08-15", today: "2041-08-15", groupCount: 2, itemCount: 5 });
    expect(r.totals.map((t) => [t.currency, t.openCents, t.overdueCents])).toEqual([["EUR", 5900 + 5000 + 2000 + 11900, 10900], ["CHF", 11900, 0]]);
    expect(r.totals[0].buckets).toEqual({ NOT_DUE: 13900, D1_30: 5000, D31_60: 0, D61_90: 0, D90_PLUS: 5900 });
    expect(r.groups.map((g) => g.name)).toEqual(["Anna Muster", "Bert Beispiel"]);
    expect(r.groups[0].items.map((i) => [i.openCents, i.overdueDays])).toEqual([[5900, 92], [5000, 1], [2000, 0], [11900, 0]]);
    expect(r.credits).toEqual([{ currency: "EUR", cents: 3000, count: 1 }]);
    expect(r.groups[1]).toMatchObject({ totals: [{ openCents: 11900 }], credits: [{ cents: 3000 }] });

    const past = await openItems(orgId, { asOf: "2041-07-15" }, { now: NOW });
    expect(past.totals.map((t) => [t.currency, t.openCents])).toEqual([["EUR", 7900 + 11900 + 2000], ["CHF", 11900]]);
    // Ein Tag in der Zukunft wird zu heute.
    expect((await openItems(orgId, { asOf: "2042-01-01" }, { now: NOW })).asOf).toBe("2041-08-15");
    expect((await openItems(orgId, { asOf: "2041-04-30" }, { now: NOW })).groupCount).toBe(0);
  });

  it("sucht nach Name und Nummer, blättert und summiert trotzdem alles", async () => {
    expect((await openItems(orgId, { q: "bert" }, { now: NOW })).groups.map((g) => g.name)).toEqual(["Bert Beispiel"]);
    const page = await openItems(orgId, { limit: 1, offset: 1, sort: "name" }, { now: NOW });
    expect(page.groups.map((g) => g.name)).toEqual(["Bert Beispiel"]);
    expect(page.groupCount).toBe(2);
    expect(page.totals[0].count).toBe(4);
    expect((await openItems(orgId, { limit: 1 }, { now: NOW, all: true })).groups).toHaveLength(2);
  });

  it("schreibt eine CSV-Datei mit Guthaben in eigener Spalte", async () => {
    const { csv } = await openItemsCsv(orgId, {}, NOW);
    expect(csv.split("\r\n")[0]).toBe("Kunde;Art;Nummer;Datum;Fällig am;Tage überfällig;Alter;Währung;Betrag;Offen;Guthaben;Stichtag");
    expect(csv).toContain("Anna Muster;Rechnung;OP-1;01.05.2041;15.05.2041;92;Über 90 Tage;EUR;119,00;59,00;;15.08.2041");
    expect(csv).toMatch(/Bert Beispiel;Gutschrift;OP-\d+;01\.05\.2041;;;;EUR;;;30,00;15\.08\.2041/);
  });

  it("zeigt eine stornierte Rechnung bis zum Storno und danach nur eine nötige Erstattung", async () => {
    const o = await mkReportOrg({ year: 2041, name: "Posten Storno", now: NOW });
    const inv = await mkPostingInvoice(o, new Date("2041-05-02T00:00:00Z"), { netCents: 10000 });
    await pay(o, inv.id, 4000, new Date("2041-05-10T00:00:00Z"));
    await cancelInvoice(inv.id, { orgId: o.orgId, now: new Date("2041-06-20T10:00:00Z") });
    expect((await openItems(o.orgId, { asOf: "2041-06-19" }, { now: NOW })).totals).toMatchObject([{ currency: "EUR", openCents: 7900 }]);
    const today = await openItems(o.orgId, {}, { now: NOW });
    expect(today.totals).toEqual([]);
    expect(today.credits).toEqual([{ currency: "EUR", cents: 4000, count: 1 }]);
  });
});

describe("Ich schulde Lieferanten", () => {
  it("nimmt ungebuchte Rechnungen brutto, offen gebuchte mit dem Rest und trennt Währungen", async () => {
    const o = await mkReportOrg({ year: 2041, name: "Posten Lieferant", now: NOW });
    const supplier = await mkSupplier(o.orgId, "Papier Muster GmbH");
    const mk = (over: Record<string, unknown>) => mkIncoming(o.orgId, { issueDate: new Date("2041-06-01T00:00:00Z"), grossCents: 5000 } as never).then((id) => dbInternal.incomingInvoice.update({ where: { id }, data: { supplierName: "Lose Rechnung", ...over } as never }));
    await mk({ supplierContactId: supplier, dueAt: new Date("2041-06-15T00:00:00Z") });
    await mk({ status: "PAID", paidMarkedAt: new Date("2041-07-10T00:00:00Z") });
    await mk({ docType: "RECEIPT" });
    await mk({ status: "REJECTED" });
    await mk({ docType: "CREDIT_NOTE", grossCents: 700, supplierContactId: supplier });
    await mk({ currency: "USD" });
    await mk({ issueDate: null, grossCents: null, manualJson: null });
    const booked = await incomingOpen(o, "2041-06-03", [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }] as never);
    await bankIncomingPayment(o, "2041-07-05", booked.incomingId, 4000);

    const r = await openItems(o.orgId, { side: "PAYABLE" }, { now: NOW });
    expect(r.totals.map((t) => [t.currency, t.openCents])).toEqual([["EUR", 5000 + booked.grossCents - 4000], ["USD", 5000]]);
    expect(r.credits).toEqual([{ currency: "EUR", cents: 700, count: 1 }]);
    expect(r.withoutData).toBe(1);
    const july = await openItems(o.orgId, { side: "PAYABLE", asOf: "2041-07-04" }, { now: NOW });
    expect(july.totals[0].openCents).toBe(5000 + 5000 + booked.grossCents);
    // Fremde Firma sieht nichts davon.
    expect((await openItems(otherId, { side: "PAYABLE" }, { now: NOW })).groupCount).toBe(0);

    const t = (await contactTotals(o.orgId, [supplier], NOW)).get(supplier)!;
    expect(t).toMatchObject([{ currency: "EUR", openPayableCents: 5000 }]);
  });
});

describe("contactTotals", () => {
  it("liefert Umsatz, letzte 12 Monate und offene Beträge je Währung, getrennt nach Firma", async () => {
    await invoice(bert, { issueDate: new Date("2040-08-15T00:00:00Z"), status: "PAID", paidAmountCents: 11900 });
    const totals = await contactTotals(orgId, [anna, bert, "gibt-es-nicht"], NOW);
    expect(totals.get("gibt-es-nicht")).toEqual([]);
    expect(totals.get(anna)!.map((t) => t.currency)).toEqual(["EUR", "CHF"]);
    expect(totals.get(anna)![0]).toMatchObject({ openReceivableCents: 12900, overdueReceivableCents: 10900, openPayableCents: 0 });
    // Bert: 3 Rechnungen zu 100 € netto minus Gutschrift 30 €; die vom gleichen Tag im Vorjahr liegt außerhalb der 12 Monate.
    expect(totals.get(bert)![0]).toMatchObject({ revenueCents: 27000, revenue12Cents: 17000 });
    const foreign = await contactTotals(otherId, [anna], NOW);
    expect(foreign.get(anna)).toEqual([]);
    expect(await contactTotals(orgId, [], NOW)).toEqual(new Map());
  });
});
