import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { listIncomingInvoices } from "@/domain/incoming/list";
import { incomingReportFilter, isoPrefixes } from "@/domain/incoming/report-filter";
import { listInvoices } from "@/domain/invoice/list";
import { loadIncome, splitByWeight } from "@/domain/reporting/actuals";
import { breakdown, breakdownCsv } from "@/domain/reporting/breakdown";
import { reportPeriod } from "@/domain/reporting/period";
import { mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { bankCategory, bookJournal, incomingOpen, invoiceBooked, mkReportOrg } from "../helpers/accounting-report";

const NOW = new Date("2041-08-15T10:00:00.000Z");
let orgId: string;
let otherId: string;
let anna: string;
let product: string;
let n = 0;

const org = async (legalName: string): Promise<string> => (await dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
const customer = async (owner: string, name: string): Promise<string> =>
  (await dbInternal.customer.create({ data: { orgId: owner, name, addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" } as never, select: { id: true } })).id;
async function invoice(customerId: string, day: string, net: number, over: Record<string, unknown> = {}, productId: string | null = null, owner = orgId): Promise<string> {
  const i = await dbInternal.invoice.create({
    data: {
      orgId: owner, customerId, number: `BD-${++n}`, status: "SENT", issueDate: new Date(day), netTotalCents: net, taxTotalCents: 0, grossTotalCents: net, ...over,
      lines: { create: [{ position: 1, description: productId ? "Beratung" : "Einzelstück", quantityMilli: 2000, unitNetPriceCents: net / 2, taxRate: 0, lineNetCents: net, productId }] },
    } as never,
    select: { id: true },
  });
  return i.id;
}

beforeAll(async () => {
  orgId = await org("Umsatz Test");
  otherId = await org("Umsatz Fremd");
  anna = await customer(orgId, "Anna Muster");
  product = (await dbInternal.product.create({ data: { orgId, name: "Beratung", netPriceCents: 100 }, select: { id: true } })).id;
});
afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Zeiträume", () => {
  it("kürzt das Vorjahr, solange der Zeitraum läuft, und kennt Schaltjahre", () => {
    expect(reportPeriod("year", undefined, undefined, "2041-08-15")).toMatchObject({ fromDay: "2041-01-01", toDay: "2041-12-31", previous: { fromDay: "2040-01-01", toDay: "2040-08-15" }, running: true, prevStart: "2040-01-01", nextStart: null });
    expect(reportPeriod("quarter", "2041-05-20", undefined, "2041-08-15")).toMatchObject({ fromDay: "2041-04-01", toDay: "2041-06-30", label: "2. Quartal 2041", previous: { toDay: "2040-06-30" }, nextStart: "2041-07-01", running: false });
    expect(reportPeriod("month", "2041-02-10", undefined, "2041-08-15").previous).toEqual({ fromDay: "2040-02-01", toDay: "2040-02-29" });
    expect(reportPeriod("custom", "2041-03-31", "2041-03-05", "2041-08-15")).toMatchObject({ fromDay: "2041-03-05", toDay: "2041-03-31", prevStart: null });
  });
  it("zerlegt einen Zeitraum in Datumsanfänge", () => {
    expect(isoPrefixes("2040-12-30", "2042-02-02")).toEqual(["2040-12-30", "2040-12-31", "2041-", "2042-01-", "2042-02-01", "2042-02-02"]);
  });
  it("verteilt ohne Rest", () => {
    expect(splitByWeight(-100, [1, 1, 1])).toEqual([-33, -34, -33]);
    expect(splitByWeight(50, [0, 0])).toEqual([50, 0]);
  });
});

describe("Umsatz je Kunde und Artikel", () => {
  it("vergleicht mit dem Vorjahr, trennt Währungen und führt zur passenden Rechnungsliste", async () => {
    const bert = await customer(orgId, "Bert Beispiel");
    await invoice(anna, "2041-03-01T00:00:00Z", 10000, {}, product);
    // Silvester nach 23 Uhr UTC zählt in Berlin schon zum neuen Jahr.
    await invoice(anna, "2040-12-31T23:30:00Z", 5000);
    await invoice(anna, "2041-04-01T00:00:00Z", 2000, { type: "CREDIT_NOTE" }, product);
    await invoice(anna, "2040-05-01T00:00:00Z", 4000, {}, product);
    await invoice(anna, "2040-10-01T00:00:00Z", 9900);
    await invoice(anna, "2041-05-01T00:00:00Z", 700, { currency: "CHF" });
    await invoice(anna, "2041-05-01T00:00:00Z", 100000, { status: "DRAFT", number: null });
    await invoice(bert, "2040-02-01T00:00:00Z", 3000);
    await invoice(await customer(otherId, "Fremd"), "2041-03-01T00:00:00Z", 77700, {}, null, otherId);

    const r = await breakdown(orgId, {}, NOW);
    expect(r.rows.map((x) => [x.name, x.currency, x.cents, x.previousCents, x.count])).toEqual([["Anna Muster", "EUR", 13000, 4000, 3], ["Bert Beispiel", "EUR", 0, 3000, 0], ["Anna Muster", "CHF", 700, 0, 1]]);
    expect(r.totals).toEqual([{ currency: "EUR", cents: 13000, previousCents: 7000 }, { currency: "CHF", cents: 700, previousCents: 0 }]);
    expect(r.rows[0].href).toBe(`/rechnungen?customerId=${anna}&from=2041-01-01&to=2041-12-31`);
    const list = await listInvoices(orgId, { customerId: anna, from: "2041-01-01", to: "2041-12-31" } as never, NOW);
    expect(list.total).toBe(5); // vier gezählte und der Entwurf

    const products = await breakdown(orgId, { by: "products", sort: "name" }, NOW);
    expect(products.rows.filter((x) => x.currency === "EUR").map((x) => [x.name, x.cents, x.previousCents, x.quantityMilli])).toEqual([["Beratung", 8000, 4000, 0], ["Ohne Artikel", 5000, 3000, null]]);
    expect((await listInvoices(orgId, { productId: product, from: "2041-01-01", to: "2041-12-31" } as never, NOW)).total).toBe(2);
    // Der letzte Tag zählt ganz, auch mit Uhrzeit.
    await invoice(bert, "2041-06-30T15:00:00Z", 100);
    expect((await listInvoices(orgId, { customerId: bert, from: "2041-06-30", to: "2041-06-30" } as never, NOW)).total).toBe(1);
  });

  it("sucht, blättert und schreibt eine CSV-Datei", async () => {
    expect((await breakdown(orgId, { q: "bert" }, NOW)).rows.map((r) => r.name)).toEqual(["Bert Beispiel"]);
    const page = await breakdown(orgId, { limit: 1, offset: 1 }, NOW);
    expect([page.rows.length, page.rowCount]).toEqual([1, 3]);
    const { csv } = await breakdownCsv(orgId, {}, NOW);
    expect(csv).toContain("Kunde;Anzahl;Währung;Netto 2041-01-01 bis 2041-12-31;Netto 2040-01-01 bis 2040-08-15;Unterschied");
    expect(csv).toContain("Anna Muster;3;EUR;130,00;40,00;90,00");
  });
});

describe("Ausgaben je Lieferant und Kategorie", () => {
  it("nimmt Gebuchtes aus dem Journal, den Rest aus Belegen und zählt nichts doppelt", async () => {
    const o = await mkReportOrg({ year: 2041, name: "Ausgaben Test", now: NOW });
    const supplier = await mkSupplier(o.orgId, "Papier Muster GmbH");
    const booked = await incomingOpen(o, "2041-06-03", [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }]);
    await dbInternal.incomingInvoice.update({ where: { id: booked.incomingId }, data: { supplierContactId: supplier, netCents: 10000, taxCents: 1900 } });
    await bankCategory(o, "2041-06-05", "DBIT", 1500, "BANKGEBUEHREN");
    const open = await mkIncoming(o.orgId, { issueDate: new Date("2041-06-10T00:00:00Z"), grossCents: 2380, taxCents: 380, supplierName: "Lose Rechnung" });
    await dbInternal.incomingAllocation.create({ data: { orgId: o.orgId, incomingInvoiceId: open, lineNo: 1, categoryKey: "PORTO", netCents: 2000, taxCode: "VST19", taxCents: 380, updatedBy: "test" } });
    // Von Hand erfasst, ohne Kategorie; Gutschrift mindert.
    const manual = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, currency: null, supplierName: null, number: null, manualJson: JSON.stringify({ supplierName: "Handgeschrieben", number: "7", issueDate: "2041-06-30", grossCents: 500, currency: "EUR" }) });
    await mkIncoming(o.orgId, { issueDate: new Date("2041-06-11T00:00:00Z"), grossCents: 300, docType: "CREDIT_NOTE", supplierName: "Lose Rechnung" });
    await mkIncoming(o.orgId, { issueDate: new Date("2041-06-11T00:00:00Z"), grossCents: 99900, status: "REJECTED" });
    // Handbuchung ohne Kategorie, nur mit Konto (Abschreibung).
    await bookJournal(o, "2041-06-30", [{ accountNumber: 4830, side: "D", amountCents: 900, taxCode: null }, { accountNumber: 420, side: "C", amountCents: 900, taxCode: null }] as never);

    const q = { period: "month", from: "2041-06-01" } as const;
    const cats = await breakdown(o.orgId, { by: "categories", ...q }, NOW);
    expect(cats.rows.map((r) => [r.key, r.cents])).toEqual([["BUEROBEDARF", 10000], ["PORTO", 2000], ["BANKGEBUEHREN", 1500], ["konto:4830", 900], ["ohne", 200]]);
    expect(cats).toMatchObject({ fromLedger: true, withoutData: 0, totals: [{ currency: "EUR", cents: 14600 }] });

    const sup = await breakdown(o.orgId, { by: "suppliers", ...q }, NOW);
    expect(sup.rows.map((r) => [r.name, r.cents, r.count])).toEqual([["Papier Muster GmbH", 10000, 1], ["Lose Rechnung", 1700, 2], ["Handgeschrieben", 500, 1]]);

    // Die Links treffen dieselben Belege.
    const ids = async (href: string): Promise<string[]> => {
      const p = Object.fromEntries(new URL(href, "http://x").searchParams);
      const f = await incomingReportFilter(o.orgId, p);
      return (await listIncomingInvoices(o.orgId, {}, NOW, f!.where)).rows.map((r) => r.id);
    };
    expect(await ids(cats.rows[0].href!)).toEqual([booked.incomingId]);
    expect(await ids(cats.rows[1].href!)).toEqual([open]);
    expect(await ids(cats.rows[4].href!)).toHaveLength(2);
    expect(await ids(cats.rows[4].href!)).toContain(manual);
    expect((await incomingReportFilter(otherId, { kategorie: "PORTO" }))?.label).toContain("Kategorie Porto");
    expect(await incomingReportFilter(otherId, { kategorie: "gibt-es-nicht", von: "2041-06-31" })).toBeNull();
    expect((await breakdown(otherId, { by: "categories", ...q }, NOW)).rows).toEqual([]);
  });

  it("nimmt gebuchte Rechnungen nur über das Journal in die Einnahmen", async () => {
    const o = await mkReportOrg({ year: 2041, name: "Einnahmen Test", now: NOW });
    await invoiceBooked(o, "2041-05-02", 10000, 19);
    const c = await customer(o.orgId, "Ungebucht");
    await invoice(c, "2041-05-03T00:00:00Z", 3000, {}, null, o.orgId);
    const { lines } = await loadIncome(o.orgId, { fromDay: "2041-05-01", toDay: "2041-05-31" });
    expect(lines.map((l) => [l.cents, l.account !== null]).sort()).toEqual([[10000, true], [3000, false]]);
  });
});
