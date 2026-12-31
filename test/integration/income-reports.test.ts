/** Einnahmen in den Auswertungen: Finanzuebersicht (Soll/Ist), Umsatz, Kunden, Zahlungseingang, Kleinunternehmergrenze, Startseite, Geldvorschau, Prueferexport. */
import { describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { dbInternal } from "@/lib/db";
import { buildAuditExport } from "@/domain/audit/export";
import { dashboardTodo } from "@/domain/dashboard/todo";
import { cashForecast } from "@/domain/forecast/forecast";
import { setManualBalance } from "@/domain/forecast/balance";
import { confirmIncome, createIncome } from "@/domain/income/save";
import { recordIncomePayment, reverseIncomePayment } from "@/domain/income/payment";
import { receiveIncomeFile } from "@/domain/income/receive";
import { monthlyCashIn } from "@/domain/reporting/cash-in";
import { topCustomers } from "@/domain/reporting/customers";
import { financeOverview, financeYears } from "@/domain/reporting/finance-overview";
import { kuThreshold } from "@/domain/reporting/ku";
import { monthlyRevenue } from "@/domain/reporting/revenue";
import type { IncomeSaveInput } from "@/schemas/income";
import { makePdf } from "../helpers/belege-pdf";
import { readZipEntry } from "../helpers/datev-golden-fixtures";

const NOW = new Date("2025-06-15T10:00:00.000Z");
let n = 0;

async function mkOrg(over: Record<string, unknown> = {}) {
  n += 1;
  const org = await dbInternal.organization.create({ data: { legalName: `Muster Auswertung ${n} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Musterstadt", ...over } as never, select: { id: true } });
  const customer = await dbInternal.customer.create({ data: { orgId: org.id, name: "Kunde Muster", addressLine1: "Weg 2", postalCode: "12345", city: "Musterstadt" } as never, select: { id: true } });
  return { orgId: org.id, customerId: customer.id };
}

async function book(o: { orgId: string; customerId: string }, over: Partial<IncomeSaveInput> = {}): Promise<string> {
  n += 1;
  const { id } = await createIncome(
    o.orgId,
    {
      kind: "INVOICE", number: `ALT-${n}`, issueDate: "2025-03-10", deliveryDate: "2025-03-05", dueDate: "2025-03-24", customerId: o.customerId, taxScheme: "REGULAR",
      lines: [{ taxRate: 19, netCents: 100_000, taxCents: 19_000 }], ...over,
    },
    "tester",
    { now: NOW },
  );
  await confirmIncome(o.orgId, id, {}, "tester", { now: NOW });
  return id;
}

const pay = (o: { orgId: string }, id: string, amountCents: number, paidAt: string) => recordIncomePayment(o.orgId, id, { amountCents, paidAt }, "tester", { now: NOW });

describe("Einnahmen in Auswertungen", () => {
  it("Finanzübersicht: Geld nach Zahltag, Steuer nach Soll am Belegdatum und nach Ist am Zahltag, Rücknahme mindert", async () => {
    const o = await mkOrg();
    const other = await mkOrg();
    const a = await book(o);
    await pay(o, a, 59_500, "2025-04-10");
    const wrong = await pay(o, a, 11_900, "2025-04-11");
    await reverseIncomePayment(o.orgId, a, wrong.paymentId, { reason: "Falsch erfasst im Test" }, "tester", { now: NOW });
    const soll = await financeOverview(o.orgId, { year: 2025, basis: "SOLL" }, NOW);
    expect(soll.months[2]!.outputVatCents).toBe(19_000);
    expect(soll.months[3]!.outputVatCents).toBe(0);
    expect(soll.totals.incomeNetCents).toBe(50_000);
    const ist = await financeOverview(o.orgId, { year: 2025, basis: "IST" }, NOW);
    expect(ist.months[2]!.outputVatCents).toBe(0);
    expect(ist.totals.outputVatCents).toBe(9_500);
    expect(ist.tasks.find((t) => t.key === "INCOMES_OPEN")).toMatchObject({ count: 1, cents: 59_500 });
    expect((await financeOverview(other.orgId, { year: 2025 }, NOW)).totals.incomeNetCents).toBe(0);
    expect(await financeYears(o.orgId, new Date("2027-01-10T10:00:00Z"))).toEqual([2025, 2026, 2027]);
  });

  it("Umsatz, Kunden und Zahlungseingang zählen Umsätze, aber keine Zinsen als Umsatz; Korrekturen mindern", async () => {
    const o = await mkOrg();
    const a = await book(o);
    await book(o, { kind: "CREDIT_NOTE", correctsId: a, dueDate: null, lines: [{ taxRate: 19, netCents: 20_000, taxCents: 3_800 }] });
    const interest = await book(o, { kind: "INTEREST", number: null, customerId: null, dueDate: null, taxScheme: "NONE", description: "Zinsen Muster", lines: [{ taxRate: 0, netCents: 5_000, taxCents: 0 }] });
    await pay(o, interest, 5_000, "2025-03-12");
    const march = (await monthlyRevenue(o.orgId, { now: NOW })).find((p) => p.month === "2025-03");
    expect(march?.netCents).toBe(80_000);
    expect(await topCustomers(o.orgId, { now: NOW })).toMatchObject([{ customerId: o.customerId, netCents: 80_000 }]);
    expect((await monthlyCashIn(o.orgId, { now: NOW })).find((p) => p.month === "2025-03" && p.currency === "EUR")?.paidCents).toBe(5_000);
  });

  it("Kleinunternehmergrenze zählt die Einnahmen mit", async () => {
    const o = await mkOrg({ smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER" });
    const a = await book(o, { taxScheme: "KLEINUNTERNEHMER", lines: [{ taxRate: 0, netCents: 100_000, taxCents: 0 }] });
    await pay(o, a, 100_000, "2025-04-01");
    const ku = await kuThreshold(o.orgId, 2025);
    expect(ku.applies).toBe(true);
    expect(JSON.stringify(ku.current)).toContain("100000");
  });

  it("Startseite und Geldvorschau zeigen offene, überfällige und ungeprüfte Einnahmen", async () => {
    const o = await mkOrg();
    await book(o);
    const soon = await book(o, { issueDate: "2025-06-10", deliveryDate: "2025-06-10", dueDate: "2025-06-25" });
    await createIncome(o.orgId, { kind: "INVOICE", number: "ALT-ENTWURF", lines: [] }, "tester", { now: NOW });
    const todo = Object.fromEntries((await dashboardTodo(o.orgId, NOW)).map((i) => [i.key, i.count]));
    expect(todo).toMatchObject({ INCOMES_CHECK: 1, INCOMES_OVERDUE: 1 });
    await setManualBalance(o.orgId, 0, "tester", NOW);
    const f = await cashForecast(o.orgId, NOW);
    expect(f.weeks.flatMap((w) => w.items).filter((i) => i.href === `/einnahmen/${soon}`)).toMatchObject([{ cents: 119_000 }]);
    expect(f.overdueInvoices).toHaveLength(1);
  });

  it("Prüferexport enthält Einnahmen, Beträge, Zahlungen und die Originaldatei", async () => {
    const o = await mkOrg();
    const pdf = Buffer.from(await makePdf((d) => d.text("Rechnung ALT-77")));
    const up = await receiveIncomeFile(o.orgId, pdf, { fileName: "alt-77.pdf", channel: "UPLOAD", actor: "tester", now: NOW });
    const id = await book(o);
    await pay(o, id, 119_000, "2025-04-10");
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on("data", (c: Buffer) => chunks.push(c));
    // Der ungelesene Beleg ohne Datum zaehlt nach dem (echten) Tag der Erfassung.
    await buildAuditExport(o.orgId, { from: new Date("2025-01-01T00:00:00Z"), to: new Date() }, out);
    const zip = Buffer.concat(chunks);
    const text = (name: string) => readZipEntry(zip, name).toString("utf8");
    expect(readZipEntry(zip, `einnahmen/${up.id}.pdf`).equals(pdf)).toBe(true);
    expect(text("einnahmen.csv")).toContain(id);
    expect(text("einnahmen.csv")).toContain("1190,00");
    expect(text("einnahmen_zahlungen.csv")).toContain("1190,00");
    expect(text("einnahmen_betraege.csv")).toContain("190,00");
    expect(text("index.xml")).toContain("einnahmen_zahlungen.csv");
  });
});
