/**
 * Kompletter Lauf je Kontenrahmen: Rechnungen, Teilzahlung, Skonto, Eingangsbeleg mit 19/7/0 %, § 13b, ig. Erwerb, Bank, Kasse,
 * Wertabgabe, Anlagen mit Teiljahres-AfA und Abgang. Geprüft: UStVA, EÜR, Salden und DATEV-Stapel (so gebucht, wie DATEV ihn
 * bucht) in SKR03 und SKR04 mit denselben Werten; dazu Beginn mitten im Jahr und geschlossene Monate.
 * Belegjahr 2091 (DATEV kennt nur Jahre 20xx). Fiktive Daten, kein Netz.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { previewDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { assetRegister } from "@/domain/accounting/asset/register";
import { AccountingError } from "@/domain/accounting/errors";
import { confirmFiscalYearComplete } from "@/domain/accounting/fiscal-year";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { bookInNextOpenMonth, resolveManually } from "@/domain/accounting/clarify";
import { createBusinessDocument } from "@/domain/document/create";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { DatevError, DatevExportError } from "@/domain/export/datev/errors";
import { saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { runJournalBatch } from "@/domain/accounting/datev/run";
import { recordIncomingPayment } from "@/domain/accounting/incoming/payment";
import { closePeriod, reopenPeriod } from "@/domain/accounting/period";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";
import { accountId, buyAssetViaBank } from "../helpers/accounting-asset";
import { bookedIncomingFixture } from "../helpers/accounting-incoming";
import { mkMoneyAccount } from "../helpers/bank-accounting";
import { atOf, bankCategory, bankIncomingPayment, cashBookOf, cashEntry, incomingOpen, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { batchFiles, batchRowsOf, datevBalances, exportedEntryIds, journalBalances } from "../helpers/datev-batch";
import { mkPostingInvoice, pay } from "../helpers/posting-fixtures";

const Y = 2091;
const FORM = 2026;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const opts = { now: NOW };
const key = () => randomUUID();
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-fullrun-"));
  process.env.ARCHIVE_DIR = tmpDir;
});
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

async function mkOrg(name: string, extra: { chart?: AccountingChart; start?: string; taxation?: AccountingTaxation } = {}): Promise<ReportTestOrg> {
  const o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name, ...extra });
  await saveDatevSettings(o.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
  await confirmDatevMapping(o.orgId, "mit der Kanzlei abgestimmt", "test");
  await saveCreditorSettings(o.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
  return o;
}

const vatOf = async (o: ReportTestOrg, period: string) => {
  const r = await getVatReturn(o.orgId, { year: Y, period, formYear: FORM, now: NOW });
  expect(r.clarifications).toEqual([]);
  return r;
};
/** Summen je Kennzahl (Steuer unter der Kennzahl der Bemessungsgrundlage) über alle Quartale: [Bemessungsgrundlage, Steuer]. */
async function vatYear(o: ReportTestOrg) {
  const out: Record<number, [number, number]> = {};
  let payable = 0;
  for (const q of ["Q1", "Q2", "Q3", "Q4"]) {
    const r = await vatOf(o, q);
    payable += r.kz83Cents ?? 0;
    for (const k of r.kz) out[k.kz] = [(out[k.kz]?.[0] ?? 0) + k.baseCents, (out[k.kz]?.[1] ?? 0) + k.taxCents];
  }
  return { kz: out, payable };
}

const asset = async (o: ReportTestOrg, day: string, grossCents: number, usefulLifeMonths: number) => {
  const { assetLineId } = await buyAssetViaBank(o, { day, grossCents, now: NOW });
  return (await createFixedAsset(o.orgId, { source: "LINE", acquisitionLineId: assetLineId, name: "Gerät Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths, idempotencyKey: key() }, "tester", opts)).asset;
};
async function depreciate(o: ReportTestOrg) {
  const p = await previewDepreciation(o.orgId, Y, opts);
  return (await runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: key() }, "tester", opts)).events.map((e) => e.amountCents).sort((a, b) => a - b);
}

/** Schließt Monat für Monat über den Dienst, übergibt jeden Monat mit Buchungen und vergleicht Stapel und Journal. */
async function exportYear(o: ReportTestOrg, chart: AccountingChart, from = 1): Promise<number> {
  let entries = 0;
  for (let m = from; m <= 12; m += 1) {
    await closePeriod(o.orgId, Y, m, "tester", opts);
    const month = `${Y}-${String(m).padStart(2, "0")}`;
    const count = await dbInternal.journalEntry.count({ where: { orgId: o.orgId, bookingDate: { gte: new Date(Date.UTC(Y, m - 1, 1) - 7_200_000), lt: new Date(Date.UTC(Y, m, 1) - 7_200_000) } } });
    if (count === 0) continue;
    const run = await runJournalBatch(o.orgId, { month }, "tester", NOW);
    const files = await batchFiles(o.orgId, run.id);
    const ids = await exportedEntryIds(o.orgId, run.id);
    expect(ids).toHaveLength(count);
    expect(datevBalances(batchRowsOf(files.get(`EXTF_Buchungsstapel_${month}.csv`)!), chart), month).toEqual(await journalBalances(o.orgId, ids));
    entries += count;
  }
  return entries;
}

describe.each<{ chart: AccountingChart; accounts: Record<string, number> }>([
  { chart: "SKR03", accounts: { deposit: 1890, asset: 420, sale: 8400, sale7: 8300, own: 8910, goods: 3400, goods7: 3300, vatIn: 1576, vatOut: 1776, depreciation: 4830, receivable: 1400, payable: 1600 } },
  { chart: "SKR04", accounts: { deposit: 2180, asset: 650, sale: 4400, sale7: 4300, own: 4620, goods: 5400, goods7: 5300, vatIn: 1406, vatOut: 3806, depreciation: 6220, receivable: 1200, payable: 3300 } },
])("kompletter Lauf $chart", ({ chart, accounts }) => {
  let o: ReportTestOrg;

  beforeAll(async () => {
    o = await mkOrg(`Komplettlauf ${chart}`, { chart });
    // Erlöse: 1.000 (19 %, zwei Zahlungen), 200 (7 %), 500 (19 %, 2 % Skonto genutzt).
    const a = await invoiceBooked(o, `${Y}-01-10`, 100_000, 19);
    await invoicePaid(o, a.id, 50_000, `${Y}-01-20`);
    await invoicePaid(o, a.id, 69_000, `${Y}-02-05`);
    const b = await invoiceBooked(o, `${Y}-01-12`, 20_000, 7);
    await invoicePaid(o, b.id, 21_400, `${Y}-02-10`);
    const c = await mkPostingInvoice(o, atOf(`${Y}-01-12`), { netCents: 50_000, taxRate: 19, skonto: true });
    await pay(o, c.id, 58_310, atOf(`${Y}-01-15`), { applySkonto: true });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    // Eingangsbeleg mit drei Sätzen (300 zu 19 %, 100 zu 7 %, 50 ohne), 514,00 brutto: 200,00 per Bank, Rest privat mit 2 % Skonto.
    const multi = await incomingOpen(o, `${Y}-01-11`, [
      { categoryKey: "WARENEINKAUF", netCents: 30_000, taxCode: "VST19" },
      { categoryKey: "WARENEINKAUF_7", netCents: 10_000, taxCode: "VST7" },
      { categoryKey: "VERSICHERUNGEN", netCents: 5_000, taxCode: "NO_VST" },
    ]);
    expect(multi.grossCents).toBe(51_400);
    await bankIncomingPayment(o, `${Y}-01-25`, multi.incomingId, 20_000);
    await recordIncomingPayment(o.orgId, multi.incomingId, { amountCents: 30_372, skontoCents: 1_028, paidAt: `${Y}-02-08`, moneyAccountNumber: accounts.deposit, idempotencyKey: key() }, "tester", opts);
    const rc = await incomingOpen(o, `${Y}-01-13`, [{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 20_000, taxCode: "RC13B_EU" }]);
    await bankIncomingPayment(o, `${Y}-02-13`, rc.incomingId, 20_000);
    const ige = await incomingOpen(o, `${Y}-01-14`, [{ categoryKey: "WARENEINKAUF", netCents: 10_000, taxCode: "IGE19" }]);
    await bankIncomingPayment(o, `${Y}-02-14`, ige.incomingId, 10_000);
    await bankCategory(o, `${Y}-01-16`, "DBIT", 11_900, "SOFTWARE");
    await bankCategory(o, `${Y}-01-17`, "CRDT", 23_800, "EINNAHME_19");
    const book = await cashBookOf(o);
    await cashEntry(o, book, `${Y}-01-18`, "IN", 10_700, "EINNAHME_7");
    await cashEntry(o, book, `${Y}-01-19`, "OUT", 5_950, "TELEFON");
    // Privatanteil: Warenentnahme 100, Telefon 10 (je netto, 19 %).
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-01-20`, netCents: 10_000, reason: "Eigenbedarf", idempotencyKey: key() }, "tester", opts);
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_TELEFON_19", date: `${Y}-01-31`, netCents: 1_000, reason: "Privatanteil Telefon", idempotencyKey: key() }, "tester", opts);
    // Anlagen: ganzes Jahr (400), ab September (4/12 = 400), Abgang im Juni (300 AfA, 300 Restbuchwert), Verkauf 200 netto.
    await asset(o, `${Y}-01-21`, 142_800, 36);
    await asset(o, `${Y}-09-18`, 142_800, 12);
    const sold = await asset(o, `${Y}-01-22`, 71_400, 12);
    const d = await disposeFixedAsset(o.orgId, sold.id, { date: `${Y}-06-30`, kind: "SALE", reason: "Gerät verkauft", idempotencyKey: key() }, "tester", opts);
    expect([d.depreciationCents, d.bookValueCents]).toEqual([30_000, 30_000]);
    await bankCategory(o, `${Y}-07-01`, "CRDT", 23_800, "ANLAGENVERKAUF_19");
    expect(await depreciate(o)).toEqual([40_000, 40_000]);
  }, 240_000);

  it("Umsatzsteuer: Summen je Kennzahl und Zahllast", async () => {
    const { kz, payable } = await vatYear(o);
    expect(kz).toEqual({
      46: [20_000, 3_800], 61: [0, 1_900], 66: [0, 66_122], 67: [0, 3_800], 81: [200_000, 38_000], 86: [30_000, 2_100], 89: [10_000, 1_900],
    });
    expect(payable).toBe(38_000 + 2_100 - 66_122);
  });

  it("EÜR: Einnahmen, Ausgaben, Überschuss, keine Klärposten", async () => {
    const r = await getEuerReport(o.orgId, { year: Y, formYear: FORM, now: NOW });
    expect(r.clarifications).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.totals).toMatchObject({ incomeCents: 270_100, expensesCents: 295_222, surplusCents: -25_122 });
  });

  it("Salden: Forderungen, Verbindlichkeiten und Anlagen gehen auf", async () => {
    const rows = new Map((await getAccountBalances(o.orgId, Y)).rows.map((r) => [r.accountNumber, r.balanceCents]));
    expect(rows.get(accounts.receivable) ?? 0).toBe(0);
    expect(rows.get(accounts.payable) ?? 0).toBe(0);
    expect(rows.get(accounts.asset)).toBe(160_000);
    expect(rows.get(accounts.depreciation)).toBe(110_000);
    expect(rows.get(accounts.sale7)).toBe(-30_000);
    expect(rows.get(accounts.own)).toBe(-10_000);
    expect((await assetRegister(o.orgId, Y, { formYear: FORM })).assets.reduce((s, a) => s + a.bookValueEndCents, 0)).toBe(160_000);
  });

  it("DATEV: jeder Monat ergibt gebucht dieselben Kontensummen wie das Journal, jede Buchung genau einmal", async () => {
    expect(await exportYear(o, chart)).toBe(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } }));
  }, 240_000);
});

describe.each<AccountingChart>(["SKR03", "SKR04"])("Ist-Versteuerung mit Abschlag und Sammelposten %s", (chart) => {
  it("Abschlag, Teilzahlung über den Jahreswechsel, Gutschrift eines Lieferanten: UStVA, EÜR und Stapel", async () => {
    const o = await mkOrg(`Istlauf ${chart}`, { chart, taxation: "IST" });
    const at = atOf(`${Y}-03-02`);
    const quote = await createBusinessDocument(
      o.orgId,
      { kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100_000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] },
      { now: at },
    );
    const source = { sourceType: "QUOTE" as const, sourceId: quote.id };
    const dp = await finalizeInvoice((await createDownpaymentInvoice(o.orgId, { ...source, mode: "PERCENT", permille: 300 }, { now: at })).id, { now: at, actor: "tester" });
    await invoicePaid(o, dp.id, 35_700, `${Y}-03-20`);
    const fin = await finalizeInvoice((await createFinalInvoice(o.orgId, source, { now: atOf(`${Y}-05-04`) })).id, { now: atOf(`${Y}-05-04`), actor: "tester" });
    await invoicePaid(o, fin.id, 23_800, `${Y}-06-04`);
    await invoicePaid(o, fin.id, 59_500, `${Y + 1}-01-20`);
    // Wareneinkauf 19 % und 7 % gemischt.
    const mixed: Parameters<typeof incomingOpen>[2] = [
      { categoryKey: "WARENEINKAUF", netCents: 10_000, taxCode: "VST19" },
      { categoryKey: "WARENEINKAUF_7", netCents: 10_000, taxCode: "VST7" },
    ];
    const inc = await incomingOpen(o, `${Y}-04-10`, mixed);
    await bankIncomingPayment(o, `${Y}-04-20`, inc.incomingId, inc.grossCents);
    // Gutschrift des Lieferanten über beide Sätze (je 10,00 netto), gleich erstattet.
    const refund = await mkMoneyAccount(o.orgId, 1_295, null);
    await bookedIncomingFixture({ orgId: o.orgId, year: Y, docType: "CREDIT_NOTE", mode: "PAID", moneyAccountNumber: refund, issueDate: atOf(`${Y}-04-25`), now: NOW, lines: mixed.map((l) => ({ ...l, netCents: 1_000 })) });
    const buy = async (grossCents: number, categoryKey: string, extra: { method: "GWG" | "POOL" | "LINEAR"; usefulLifeMonths?: number }) =>
      createFixedAsset(o.orgId, { source: "LINE", acquisitionLineId: (await buyAssetViaBank(o, { day: `${Y}-05-10`, grossCents, categoryKey, now: NOW })).assetLineId, name: "Gerät Muster", group: "OFFICE", idempotencyKey: key(), ...extra }, "tester", opts);
    // Sammelposten 500 (ein Fünftel = 100), Lampe 100 über 10 Monate ab Mai (8/10 = 80).
    await buy(59_500, "ANLAGE_SAMMELPOSTEN", { method: "POOL" });
    await buy(11_900, "ANLAGE_BUEROEINRICHTUNG", { method: "LINEAR", usefulLifeMonths: 10 });
    expect(await depreciate(o)).toEqual([8_000, 10_000]);

    const { kz, payable } = await vatYear(o);
    expect(kz).toEqual({ 66: [0, 1_710 + 630 + 9_500 + 1_900], 81: [50_000, 9_500] });
    expect(payable).toBe(9_500 - 13_740);
    const r = await getEuerReport(o.orgId, { year: Y, formYear: FORM, now: NOW });
    expect(r.clarifications).toEqual([]);
    expect(r.totals).toMatchObject({ incomeCents: 59_500, expensesCents: 18_000 + 18_000 + 13_740, surplusCents: 59_500 - 49_740 });
    const n = await exportYear(o, chart);
    expect(n).toBe(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, fiscalYear: Y } }));
  }, 240_000);
});

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DatevExportError && e.code === "CHECKS_FAILED") return ((e.details as { issues: { code: string }[] }).issues ?? []).map((i) => i.code).join(",");
    if (e instanceof AccountingError || e instanceof DatevExportError || e instanceof DatevError) return e.code;
    throw e;
  }
  return "OK";
};
const manual = (o: ReportTestOrg, date: string, cents: number) =>
  createManualEntry(o.orgId, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: cents, date, text: "Umbuchung Muster", reason: "Geld unterwegs", idempotencyKey: key() }, "tester", opts);

describe.each<AccountingChart>(["SKR03", "SKR04"])("Privatanteile %s", (chart) => {
  it("jede Wertabgabe-Kategorie: Umsatzsteuer, EÜR und Stapel; ohne Konto sichtbarer Fehler statt falscher Buchung", async () => {
    const o = await mkOrg(`Privatanteile ${chart}`, { chart });
    const categories = await dbInternal.bookingCategory.findMany({ where: { orgId: o.orgId, direction: "WITHDRAWAL" }, orderBy: { key: "asc" }, select: { key: true, defaultTaxCode: true, ledgerAccount: { select: { number: true } } } });
    const base = { UST19: 0, UST7: 0, none: 0 };
    const failed: string[] = [];
    for (const c of categories) {
      const code = await codeOf(bookWithdrawal(o.orgId, { categoryKey: c.key, date: `${Y}-05-31`, netCents: 10_003, reason: "Privatanteil", idempotencyKey: key() }, "tester", opts));
      if (code === "OK") base[(c.defaultTaxCode ?? "none") as keyof typeof base] += 1;
      else failed.push(`${c.key}:${code}`);
    }
    // SKR04 hat kein Konto für Waren 7 % (dokumentierte Grenze).
    expect(failed).toEqual(chart === "SKR03" ? [] : ["WERTABGABE_WAREN_7:WITHDRAWAL_CATEGORY"]);
    const { kz } = await vatYear(o);
    expect(kz).toEqual({ 81: [base.UST19 * 10_003, base.UST19 * 1_901], 86: [base.UST7 * 10_003, base.UST7 * 700] });
    const r = await getEuerReport(o.orgId, { year: Y, formYear: FORM, now: NOW });
    const sum = (base.UST19 + base.UST7 + base.none) * 10_003 + base.UST19 * 1_901 + base.UST7 * 700;
    expect(r.clarifications).toEqual([]);
    expect(r.totals).toMatchObject({ incomeCents: sum, expensesCents: 0 });
    expect(await exportYear(o, chart)).toBe(categories.length - failed.length);
  }, 240_000);
});

describe("Beginn mitten im Jahr (18.09.)", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkOrg("Beginn September", { start: `${Y}-09-18` });
  });

  it("vor dem Beginn wird nichts gebucht, ab dem Beginn alles; Zahlung auf eine alte Rechnung bleibt sichtbar offen", async () => {
    expect(await codeOf(bankCategory(o, `${Y}-09-17`, "DBIT", 11_900, "SOFTWARE"))).toBe("BEFORE_START");
    expect(await codeOf(manual(o, `${Y}-09-17`, 100))).toBe("BEFORE_START");
    expect(await codeOf(incomingOpen(o, `${Y}-09-17`, [{ categoryKey: "SOFTWARE", netCents: 10_000, taxCode: "VST19" }]))).toBe("BEFORE_START");
    const old = await mkPostingInvoice(o, atOf(`${Y}-09-10`), { netCents: 100_000 });
    await pay(o, old.id, old.grossCents, atOf(`${Y}-09-25`));
    // 00:30 Uhr Berliner Zeit am 18.09. ist in UTC noch der 17.09.: zählt zum Beginn.
    await mkPostingInvoice(o, new Date(`${Y}-09-17T22:30:00.000Z`), { netCents: 20_000 });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const tasks = await dbInternal.postingTask.findMany({ where: { orgId: o.orgId }, orderBy: { createdAt: "asc" }, select: { id: true, origin: true, originId: true, status: true, reasonCode: true } });
    expect(tasks.find((t) => t.originId === old.id)).toMatchObject({ status: "SKIPPED", reasonCode: "BEFORE_START" });
    const blocked = tasks.find((t) => t.origin === "PAYMENT");
    expect(blocked).toMatchObject({ status: "BLOCKED", reasonCode: "PRE_START_INVOICE" });
    expect(await codeOf(closePeriod(o.orgId, Y, 9, "tester", opts))).toBe("PERIOD_OPEN_TASKS");
    // Von Hand: Geldeingang gegen Eröffnungsvortrag der alten Forderung.
    await resolveManually(o.orgId, blocked!.id, { reason: "Rechnung aus der alten Buchführung", lines: [
      { accountNumber: o.bank, side: "D", amountCents: old.grossCents },
      { accountNumber: 9000, side: "C", amountCents: old.grossCents },
    ] }, "tester", opts);
    await bankCategory(o, `${Y}-09-18`, "DBIT", 11_900, "SOFTWARE");
  });

  it("Teiljahres-AfA ab dem Kaufmonat, Altbestand ab dem Übernahmemonat, Rest im Folgejahr", async () => {
    await asset(o, `${Y}-09-18`, 142_800, 12);
    await createFixedAsset(o.orgId, {
      source: "OPENING", costCents: 120_000, openingBookValueCents: 80_000, openingRemainingMonths: 24, ledgerAccountId: await accountId(o.orgId, 420),
      acquisitionDate: `${Y - 1}-09-10`, name: "Altbestand Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: key(),
    }, "tester", opts);
    expect(await depreciate(o)).toEqual([13_333, 40_000]);
    const register = await assetRegister(o.orgId, Y, { formYear: FORM });
    const account = (await getAccountBalances(o.orgId, Y)).rows.find((r) => r.accountNumber === 420)?.balanceCents;
    expect(register.assets.reduce((s, a) => s + a.bookValueEndCents, 0)).toBe(120_000 + 80_000 - 53_333);
    expect(account).toBe(120_000 + 80_000 - 53_333);
    const next = await previewDepreciation(o.orgId, Y + 1, opts);
    expect(next.items.map((i) => i.amountCents).sort((a, b) => a - b)).toEqual([40_000, 80_000]);
  });

  it("Auswertungen warnen, Werte ab Beginn stimmen", async () => {
    const q3 = await vatOf(o, "Q3");
    expect(q3.partial).toBe(true);
    expect(q3.notices.map((n) => n.code)).toContain("PERIOD_BEFORE_START");
    expect(q3.kz83Cents).toBe(3_800 - 1_900 - 22_800);
    expect((await vatOf(o, "Q2")).kz83Cents).toBe(0);
    expect((await vatOf(o, "Q4")).notices.map((n) => n.code)).not.toContain("PERIOD_BEFORE_START");
    const r = await getEuerReport(o.orgId, { year: Y, formYear: FORM, now: NOW });
    expect(r.header.partial).toBe(true);
    expect(r.notices.map((n) => n.code)).toContain("PERIOD_BEFORE_START");
    expect(r.totals.expensesCents).toBe(10_000 + 1_900 + 22_800 + 53_333);
  });

  it("DATEV: erst nach bestätigter Vollständigkeit; Monate vor dem Beginn lassen sich nicht schließen", async () => {
    expect(await codeOf(closePeriod(o.orgId, Y, 8, "tester", opts))).toBe("VALIDATION");
    await closePeriod(o.orgId, Y, 9, "tester", opts);
    expect(await codeOf(runJournalBatch(o.orgId, { month: `${Y}-09` }, "tester", NOW))).toBe("YEAR_PARTIAL");
    await reopenPeriod(o.orgId, Y, 9, { reason: "Test Wiederöffnung", supplement: false }, "tester", opts);
    await confirmFiscalYearComplete(o.orgId, Y, "Gründung am 18.09., nichts davor", "tester", opts);
    expect(await exportYear(o, "SKR03", 9)).toBe(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } }));
  });
});

describe("Periodensperre", () => {
  it("geschlossener Monat: keine neue Buchung, Storno und Nachzügler im nächsten offenen Monat, Stapel bleibt vollständig", async () => {
    const o = await mkOrg("Periodensperre");
    const sale = await bankCategory(o, `${Y}-01-10`, "CRDT", 23_800, "EINNAHME_19");
    const wrong = await manual(o, `${Y}-01-11`, 500);
    const book = await cashBookOf(o);
    await cashEntry(o, book, `${Y}-01-12`, "IN", 11_900, "EINNAHME_19");
    await closePeriod(o.orgId, Y, 1, "tester", opts);
    expect(sale).toBeTruthy();
    expect(await codeOf(bankCategory(o, `${Y}-01-20`, "DBIT", 11_900, "SOFTWARE"))).toBe("PERIOD_CLOSED");
    expect(await codeOf(manual(o, `${Y}-01-31`, 100))).toBe("PERIOD_CLOSED");
    expect(await codeOf(cashEntry(o, book, `${Y}-01-31`, "OUT", 1_190, "SOFTWARE"))).toBe("PERIOD_CLOSED");
    expect(await codeOf(incomingOpen(o, `${Y}-01-20`, [{ categoryKey: "SOFTWARE", netCents: 10_000, taxCode: "VST19" }]))).toBe("PERIOD_CLOSED");
    expect(await codeOf(bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-01-31`, netCents: 100, reason: "Eigenbedarf", idempotencyKey: key() }, "tester", opts))).toBe("PERIOD_CLOSED");
    const count = () => dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await count()).toBe(3);

    // Storno rutscht auf den 1. des nächsten offenen Monats.
    await reverseJournalEntry(o.orgId, wrong.id, { reason: "Falsch gebucht" }, "tester", opts);
    const reversal = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: o.orgId, reversesEntryId: wrong.id }, select: { bookingDate: true } });
    expect(reversal.bookingDate).toEqual(new Date(Date.UTC(Y, 0, 31, 23)));
    // Nachzügler: Rechnung vom Januar bleibt sichtbar offen und wird auf Wunsch im Februar gebucht, Steuer im Februar.
    const late = await mkPostingInvoice(o, atOf(`${Y}-01-25`), { netCents: 10_000 });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const task = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId: o.orgId, originId: late.id }, select: { id: true, status: true, reasonCode: true } });
    expect(task).toMatchObject({ status: "BLOCKED", reasonCode: "PERIOD_CLOSED" });
    await bookInNextOpenMonth(o.orgId, task.id, "tester", opts);
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const entry = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: o.orgId, origin: "INVOICE", originId: late.id }, select: { bookingDate: true, documentDate: true } });
    expect(entry.bookingDate).toEqual(new Date(Date.UTC(Y, 0, 31, 23)));
    expect(entry.documentDate).toEqual(new Date(Date.UTC(Y, 0, 24, 23)));

    // Januar übergeben, Reihenfolge und AfA im geschlossenen Dezember.
    const jan = await runJournalBatch(o.orgId, { month: `${Y}-01` }, "tester", NOW);
    expect(await exportedEntryIds(o.orgId, jan.id)).toHaveLength(3);
    expect(await codeOf(closePeriod(o.orgId, Y, 3, "tester", opts))).toBe("PERIOD_ORDER");
    await asset(o, `${Y}-07-01`, 142_800, 12);
    for (let m = 2; m <= 12; m += 1) await closePeriod(o.orgId, Y, m, "tester", opts);
    expect(await codeOf(depreciate(o))).toBe("PERIOD_CLOSED");
    await reopenPeriod(o.orgId, Y, 12, { reason: "AfA nachholen", supplement: false }, "tester", opts);
    expect(await depreciate(o)).toEqual([60_000]);
    await closePeriod(o.orgId, Y, 12, "tester", opts);
    for (const month of [`${Y}-02`, `${Y}-07`, `${Y}-12`]) {
      const run = await runJournalBatch(o.orgId, { month }, "tester", NOW);
      const ids = await exportedEntryIds(o.orgId, run.id);
      expect(datevBalances(batchRowsOf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${month}.csv`)!)), month).toEqual(await journalBalances(o.orgId, ids));
    }
    expect(await dbInternal.journalExportItem.count({ where: { orgId: o.orgId, kind: "JOURNAL" } })).toBe(await count());
  }, 240_000);
});
