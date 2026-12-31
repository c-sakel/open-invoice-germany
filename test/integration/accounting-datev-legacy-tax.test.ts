/**
 * Steuer ueber beide Wege zur Kanzlei: bisheriger DATEV-Export (einzelne Monate) und danach Stapel aus dem Journal. Je Vorgang
 * bucht DATEV zusammen genau das, was im Journal steht: Erloes und Steuer einmal, nie doppelt, nie gar nicht. Soll und Ist;
 * Rechnung, Teilzahlung, Skonto, Abschlag mit Schlussrechnung, Gutschrift, Storno, Ruecklastschrift.
 * Belegjahr 2086 (DATEV kennt nur Jahre 20xx). Fiktive Daten, kein Netz.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { confirmIstCredit, resolveManually } from "@/domain/accounting/clarify";
import { saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { planJournalBatch, runJournalBatch } from "@/domain/accounting/datev/run";
import { confirmFiscalYearComplete, createFiscalYear } from "@/domain/accounting/fiscal-year";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { createBusinessDocument } from "@/domain/document/create";
import { DatevExportError } from "@/domain/export/datev/errors";
import { datevStatus, planDatevExport, runDatevExport } from "@/domain/export/datev/run";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { runNotificationsJob } from "@/domain/notifications/job";
import type { AccountingTaxation } from "@/schemas/accounting";
import { closeMonth } from "../helpers/bank-accounting";
import { batchFiles, batchRowsOf, datevBalances, type BatchRow } from "../helpers/datev-batch";
import { entriesFor, mkPostingInvoice, mkPostingOrg, pay, type PostingTestOrg } from "../helpers/posting-fixtures";

const Y = 2086;
const NOW = new Date(`${Y}-08-10T10:00:00.000Z`);
const day = (md: string): Date => new Date(`${Y}-${md}T10:00:00.000Z`);
const MONTHS = [3, 4, 5, 6];
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-datev-legacy-"));
  process.env.ARCHIVE_DIR = tmpDir;
});
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function mkOrg(name: string, taxation: AccountingTaxation, exportPayments: boolean, start?: string): Promise<PostingTestOrg> {
  const o = await mkPostingOrg({ year: Y, enabled: false, taxation, name, ...(start ? { start } : {}) });
  await saveDatevSettings(o.orgId, { consultantNumber: 1001, clientNumber: 1, exportPayments }, "test");
  await confirmDatevMapping(o.orgId, "Zuordnung geprüft", "test");
  await saveCreditorSettings(o.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
  return o;
}
const enable = (orgId: string) => setAccountingEnabled(orgId, true, "test", { env: { ACCOUNTING_ENABLE: "1" }, now: NOW });

/** Zeilen eines Laufs, wie DATEV sie bucht; Skonto im Skontofeld als eigene Zeile auf das Skontokonto, Generalumkehr negativ. */
async function rowsOf(orgId: string, exportId: string): Promise<BatchRow[]> {
  const files = [...(await batchFiles(orgId, exportId))].filter(([n]) => n.startsWith("EXTF_Buchungsstapel"));
  return files.flatMap(([, data]) => batchRowsOf(data)).flatMap((r) => {
    const sign = r.cells[117] === '"1"' ? -1 : 1;
    const skonto = Number(r.cells[12].replace(",", ""));
    return [{ ...r, cents: sign * r.cents }, ...(skonto > 0 ? [{ ...r, cents: sign * skonto, counter: 8736 }] : [])];
  });
}

async function legacyExport(orgId: string, months: readonly number[]): Promise<BatchRow[]> {
  const rows: BatchRow[] = [];
  for (const m of months) {
    const month = `${Y}-0${m}`;
    rows.push(...(await rowsOf(orgId, (await runDatevExport(orgId, { mode: "PERIOD", from: month, to: month }, "tester", NOW)).id)));
  }
  return rows;
}

async function batches(orgId: string, months: readonly number[] = MONTHS): Promise<BatchRow[]> {
  const rows: BatchRow[] = [];
  for (const m of months) {
    await closeMonth(orgId, Y, m);
    try {
      rows.push(...(await rowsOf(orgId, (await runJournalBatch(orgId, { month: `${Y}-0${m}` }, "tester", NOW)).id)));
    } catch (e) {
      if (!(e instanceof DatevExportError && e.code === "NOTHING_TO_EXPORT")) throw e;
    }
  }
  return rows;
}

/** Saldo je Konto im Journal zu den Rechnungen `invoiceIds` samt Zahlungen und Umbuchungen. */
async function journalOf(orgId: string, invoiceIds: readonly string[]): Promise<Map<number, number>> {
  const payments = await dbInternal.payment.findMany({ where: { invoiceId: { in: [...invoiceIds] } }, select: { id: true } });
  const lines = await dbInternal.journalLine.findMany({
    where: { orgId, entry: { originId: { in: [...invoiceIds, ...payments.map((p) => p.id)] } } },
    select: { accountNumber: true, side: true, amountCents: true },
  });
  const out = new Map<number, number>();
  for (const l of lines) out.set(l.accountNumber, (out.get(l.accountNumber) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
  return out;
}

const at = (m: ReadonlyMap<number, number>, ...accounts: number[]): number => accounts.reduce((s, a) => s + (m.get(a) ?? 0), 0);
const TAX = [1776, 1766, 1771, 1761];

interface Case {
  name: string;
  ids: string[];
  /** Steuer des ganzen Vorgangs. */
  tax: number;
  /** Offener Rest der Forderung (negativ = Guthaben des Kunden). */
  open: number;
}

/** Alle Vorgaenge; Monate 3 bis 6. */
async function cases(o: PostingTestOrg): Promise<Case[]> {
  const out: Case[] = [];
  const add = (name: string, tax: number, open: number, ...ids: string[]) => out.push({ name, tax, open, ids });
  const invoice = (md = "03-02", opts: Parameters<typeof mkPostingInvoice>[2] = {}) => mkPostingInvoice(o, day(md), opts);
  const credit = async (invoiceId: string, netCents: number, md: string) =>
    (await createPartialCreditNote(invoiceId, { lines: [{ description: "Nachlass", quantityMilli: 1000, unit: "C62", unitNetPriceCents: netCents, taxRate: 19 }] }, { orgId: o.orgId, now: day(md) })).creditNote.id;
  const storno = async (invoiceId: string, md: string): Promise<string> => {
    await cancelInvoice(invoiceId, { orgId: o.orgId, now: day(md), actor: "tester" });
    return (await dbInternal.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { reversedByInvoiceId: true } })).reversedByInvoiceId ?? "";
  };
  const downpayment = async (md: string) => {
    const quote = await createBusinessDocument(
      o.orgId,
      { kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100_000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] },
      { now: day(md) },
    );
    const source = { sourceType: "QUOTE" as const, sourceId: quote.id };
    const dp = await finalizeInvoice((await createDownpaymentInvoice(o.orgId, { ...source, mode: "PERCENT", permille: 300 }, { now: day(md) })).id, { now: day(md), actor: "tester" });
    const final = async (fmd: string) => (await finalizeInvoice((await createFinalInvoice(o.orgId, source, { now: day(fmd) })).id, { now: day(fmd), actor: "tester" })).id;
    return { id: dp.id, final };
  };

  const a = await invoice();
  await pay(o, a.id, a.grossCents, day("04-02"));
  add("Rechnung bezahlt", 1_900, 0, a.id);

  const b = await invoice("03-02", { taxRate: 7 });
  await pay(o, b.id, 4_000, day("04-02"));
  await pay(o, b.id, 6_700, day("05-02"));
  add("Teilzahlungen, 7 %", 700, 0, b.id);

  const c = await invoice();
  await pay(o, c.id, 5_950, day("04-02"));
  add("Teilzahlung, Rest offen", 1_900, 5_950, c.id);

  const s = await invoice("03-28", { netCents: 100_000, skonto: true });
  await pay(o, s.id, 116_620, day("04-04"), { applySkonto: true });
  add("Skonto", 18_620, 0, s.id);

  const d1 = await downpayment("03-03");
  await pay(o, d1.id, 35_700, day("04-05"));
  const f1 = await d1.final("05-04");
  await pay(o, f1, 83_300, day("06-04"));
  add("Abschlag bezahlt, dann Schlussrechnung", 19_000, 0, d1.id, f1);

  const d2 = await downpayment("03-03");
  const f2 = await d2.final("05-04");
  await pay(o, d2.id, 35_700, day("06-03"));
  await pay(o, f2, 83_300, day("06-04"));
  add("Abschlag erst nach der Schlussrechnung bezahlt", 19_000, 0, d2.id, f2);

  const d3 = await downpayment("03-03");
  await pay(o, d3.id, 35_700, day("04-05"));
  add("Abschlag ohne Schlussrechnung", 5_700, 0, d3.id);

  const d4 = await downpayment("03-03");
  add("Abschlag storniert", 0, 0, d4.id, await storno(d4.id, "04-06"));

  const g = await invoice();
  const g1 = await credit(g.id, 5_000, "04-07");
  await pay(o, g.id, 5_950, day("05-07"));
  add("Gutschrift vor der Zahlung", 950, 0, g.id, g1);

  const h = await invoice();
  await pay(o, h.id, h.grossCents, day("04-08"));
  add("Gutschrift nach der Zahlung", 950, -5_950, h.id, await credit(h.id, 5_000, "05-08"));

  const i = await invoice();
  add("Storno", 0, 0, i.id, await storno(i.id, "04-09"));

  const k = await invoice();
  const p = await pay(o, k.id, k.grossCents, day("04-10"));
  await reversePayment(p.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: day("05-10") });
  await pay(o, k.id, k.grossCents, day("06-10"));
  add("Rücklastschrift und neue Zahlung", 1_900, 0, k.id);
  return out;
}

const VARIANTS: { legacy: number[]; payments: boolean }[] = [
  { legacy: [], payments: true },
  { legacy: [3], payments: true },
  { legacy: [3, 4], payments: true },
  { legacy: [3, 4, 5], payments: true },
  { legacy: [3, 4, 5, 6], payments: true },
  { legacy: [4], payments: true },
  { legacy: [4, 5], payments: true },
  { legacy: [5], payments: true },
  { legacy: [6], payments: true },
  { legacy: [3], payments: false },
  { legacy: [4, 5], payments: false },
  { legacy: [3, 4, 5], payments: false },
];

describe.each<AccountingTaxation>(["SOLL", "IST"])("Versteuerung %s", (taxation) => {
  it.each(VARIANTS)("bisheriger Export $legacy (Zahlungen: $payments), Rest aus dem Journal: Erlös und Steuer je Vorgang genau einmal", async ({ legacy, payments }) => {
    const o = await mkOrg(`Altsteuer ${taxation} ${legacy.join("")}`, taxation, payments);
    const list = await cases(o);
    const rows = await legacyExport(o.orgId, legacy);
    await enable(o.orgId);
    let more = true;
    while (more) more = (await runAccountingBackfill(o.orgId, { now: NOW })).remaining > 0;
    for (const t of await dbInternal.postingTask.findMany({ where: { orgId: o.orgId, status: "BLOCKED" }, select: { id: true, reasonCode: true } })) {
      expect(t.reasonCode).toBe("IST_CREDIT_AFTER_PAYMENT");
      await confirmIstCredit(o.orgId, t.id, "tester", { now: NOW });
    }
    rows.push(...(await batches(o.orgId)));

    const numbers = new Map((await dbInternal.invoice.findMany({ where: { orgId: o.orgId }, select: { id: true, number: true } })).map((x) => [x.id, x.number]));
    for (const c of list) {
      const own = new Set(c.ids.map((id) => numbers.get(id)));
      const datev = datevBalances(rows.filter((r) => own.has(r.number)));
      const journal = await journalOf(o.orgId, c.ids);
      expect([c.name, "Steuer", 0 - at(datev, ...TAX)]).toEqual([c.name, "Steuer", c.tax]);
      expect([c.name, "Forderung", at(datev, 1400)]).toEqual([c.name, "Forderung", c.open]);
      for (const n of new Set([...datev.keys(), ...journal.keys()])) if (!TAX.includes(n)) expect([c.name, n, at(datev, n)]).toEqual([c.name, n, at(journal, n)]);
      // Abgeschlossene Vorgaenge lassen nichts auf „nicht faellig“ stehen.
      if (c.open <= 0) expect([c.name, "nicht fällig", at(datev, 1766, 1761)]).toEqual([c.name, "nicht fällig", 0]);
    }
    // Nichts bleibt liegen: ein weiterer Stapel waere leer.
    for (const m of MONTHS) expect((await planJournalBatch(o.orgId, { month: `${Y}-0${m}` }, NOW)).entryCount).toBe(0);
  }, 120_000);
});

describe("Handbuchung eines schon übergebenen Belegs", () => {
  const LINES = [{ accountNumber: 1400, side: "D" as const, amountCents: 11_900 }, { accountNumber: 8400, side: "C" as const, amountCents: 10_000, taxCode: "UST19" }, { accountNumber: 1776, side: "C" as const, amountCents: 1_900, taxCode: "UST19", vatBaseCents: 10_000 }];

  it.each([true, false])("gebucht, storniert, neu gebucht: Storno teilt das Schicksal der Buchung (bisheriger Export: %s)", async (legacy) => {
    const o = await mkOrg(`Altstorno ${legacy}`, "SOLL", true);
    const inv = await mkPostingInvoice(o, day("03-02"));
    const rows = legacy ? await legacyExport(o.orgId, [3]) : [];
    await enable(o.orgId);
    const task = await dbInternal.postingTask.create({ data: { orgId: o.orgId, origin: "INVOICE", originId: inv.id, status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", createdBy: "test" }, select: { id: true } });
    const first = await resolveManually(o.orgId, task.id, { reason: "Rechnung von Hand gebucht", lines: LINES }, "tester", { now: NOW });
    await reverseJournalEntry(o.orgId, first.journalEntryId, { reason: "Konto falsch gewählt" }, "tester", { now: NOW });
    await resolveManually(o.orgId, task.id, { reason: "Rechnung neu gebucht", lines: LINES }, "tester", { now: NOW });
    expect(await entriesFor(o.orgId, "INVOICE", inv.id)).toHaveLength(3);
    await closeMonth(o.orgId, Y, 3);
    expect(await planJournalBatch(o.orgId, { month: `${Y}-03` }, NOW)).toMatchObject(legacy ? { entryCount: 0, legacyCount: 3 } : { entryCount: 3, legacyCount: 0 });
    rows.push(...(await batches(o.orgId, [3])));
    expect(Object.fromEntries(datevBalances(rows))).toEqual({ 1400: 11_900, 8400: -10_000, 1776: -1_900 });
  }, 60_000);
});

describe("Schicksal einzelner Buchungen", () => {
  it("älterer Vermerk an einer Umbuchung (nach der Zahlung statt der Rechnung) hält sie nicht zurück", async () => {
    const o = await mkOrg("Altvermerk", "IST", true);
    const inv = await mkPostingInvoice(o, day("03-02"));
    const p = await pay(o, inv.id, inv.grossCents, day("04-02"));
    const rows = await legacyExport(o.orgId, [4]);
    await enable(o.orgId);
    await runAccountingBackfill(o.orgId, { now: NOW });
    const [transfer] = await entriesFor(o.orgId, "TAX_TRANSFER", p.recorded.id);
    const old = await dbInternal.datevExport.findFirstOrThrow({ where: { orgId: o.orgId, source: "DOCUMENT" }, select: { id: true } });
    await dbInternal.journalExportItem.create({ data: { orgId: o.orgId, journalEntryId: transfer.id, kind: "LEGACY", datevExportId: old.id } });
    rows.push(...(await batches(o.orgId)));
    expect(Object.fromEntries(datevBalances(rows))).toEqual({ 1200: 11_900, 8400: -10_000, 1776: -1_900 });
    expect((await planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW)).entryCount).toBe(0);
  }, 60_000);

  it("Storno im Folgejahr wartet auf seine Buchung aus dem unvollständigen Jahr", async () => {
    const o = await mkOrg("Storno Jahreswechsel", "SOLL", true);
    await enable(o.orgId);
    await createFiscalYear(o.orgId, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "test", { now: NOW });
    const now = new Date(`${Y + 1}-03-10T10:00:00.000Z`);
    const e = await createManualEntry(o.orgId, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 1_000, date: `${Y}-12-10`, text: "Umbuchung", reason: "Umbuchung Muster", idempotencyKey: randomUUID() }, "tester", { now });
    await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId, year: Y }, data: { completeness: "PARTIAL" } });
    await closeMonth(o.orgId, Y, 12);
    const r = await reverseJournalEntry(o.orgId, e.id, { reason: "Konto falsch gewählt" }, "tester", { now });
    expect(r.bookingDate.getTime()).toBeGreaterThan(day("12-31").getTime());
    await closeMonth(o.orgId, Y + 1, 1);
    const next = async () => (await planJournalBatch(o.orgId, { month: `${Y + 1}-01` }, now)).entryCount;
    expect(await next()).toBe(0);
    await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId, year: Y }, data: { completeness: "COMPLETE" } });
    expect(await next()).toBe(1);
  }, 60_000);
});

describe("Buchführungsbeginn mitten im Monat (18.04.)", () => {
  const START = `${Y}-04-18`;
  const period = (from: string, to = from) => ({ mode: "PERIOD", from: `${Y}-${from}`, to: `${Y}-${to}` });
  const work = async (orgId: string) => {
    let more = true;
    while (more) more = (await runAccountingBackfill(orgId, { now: NOW })).remaining > 0;
  };

  /** Beginn nach dem 01.01.: das Jahr ist zunaechst unvollstaendig und geht erst nach der Bestaetigung in den Stapel. */
  const complete = (orgId: string) => confirmFiscalYearComplete(orgId, Y, "Ausgaben ab dem Beginn vollständig erfasst", "tester", { now: NOW });

  it.each<AccountingTaxation>(["SOLL", "IST"])("bisheriger Export bis zum Vortag, Journal ab dem Beginn: jeder Vorgang genau einmal (%s)", async (taxation) => {
    const o = await mkOrg(`Beginn ${taxation}`, taxation, true, START);
    const across = await mkPostingInvoice(o, day("04-02"));
    const settled = await mkPostingInvoice(o, day("04-02"));
    const last = await mkPostingInvoice(o, day("04-17"), { taxRate: 7 });
    const first = await mkPostingInvoice(o, day("04-18"), { taxRate: 7 });
    await enable(o.orgId);
    const payAcross = await pay(o, across.id, across.grossCents, day("05-02"));
    await pay(o, settled.id, settled.grossCents, day("04-10"));
    await pay(o, last.id, last.grossCents, day("04-17"));
    await pay(o, first.id, first.grossCents, day("05-03"));
    await work(o.orgId);

    const rows = await legacyExport(o.orgId, [4]);
    expect(new Set(rows.map((r) => r.number)).size).toBe(3);
    const task = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId: o.orgId, status: "BLOCKED" }, select: { id: true, originId: true, reasonCode: true } });
    expect(task).toMatchObject({ originId: payAcross.recorded.id, reasonCode: "PRE_START_INVOICE" });
    await resolveManually(o.orgId, task.id, { reason: "Geldeingang zur Rechnung vor dem Beginn", lines: [{ accountNumber: 1200, side: "D", amountCents: 11_900 }, { accountNumber: 1400, side: "C", amountCents: 11_900 }] }, "tester", { now: NOW });
    await complete(o.orgId);
    rows.push(...(await batches(o.orgId, [4, 5])));

    const sums = datevBalances(rows);
    expect(at(sums, 1200)).toBe(2 * 11_900 + 2 * 10_700);
    expect(at(sums, 1400)).toBe(0);
    expect([at(sums, 8400), at(sums, 8300)]).toEqual([-20_000, -20_000]);
    expect([at(sums, 1776), at(sums, 1771)]).toEqual([-3_800, -1_400]);
    expect(at(sums, 1766, 1761)).toBe(0);
  }, 60_000);

  it("Soll: Schlussrechnung und Gutschrift nach dem Beginn zu Belegen davor", async () => {
    const o = await mkOrg("Beginn Abschlag", "SOLL", true, START);
    const quote = await createBusinessDocument(
      o.orgId,
      { kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100_000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }] },
      { now: day("04-02") },
    );
    const source = { sourceType: "QUOTE" as const, sourceId: quote.id };
    const dp = await finalizeInvoice((await createDownpaymentInvoice(o.orgId, { ...source, mode: "PERCENT", permille: 300 }, { now: day("04-02") })).id, { now: day("04-02"), actor: "tester" });
    await pay(o, dp.id, 35_700, day("04-10"));
    const inv = await mkPostingInvoice(o, day("04-03"));
    await enable(o.orgId);
    const final = await finalizeInvoice((await createFinalInvoice(o.orgId, source, { now: day("05-04") })).id, { now: day("05-04"), actor: "tester" });
    await pay(o, final.id, 83_300, day("05-20"));
    await createPartialCreditNote(inv.id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 5_000, taxRate: 19 }] }, { orgId: o.orgId, now: day("05-06") });
    await work(o.orgId);
    await complete(o.orgId);
    const rows = [...(await legacyExport(o.orgId, [4])), ...(await batches(o.orgId, [4, 5]))];
    const sums = datevBalances(rows);
    expect(0 - at(sums, ...TAX)).toBe(19_000 + 950);
    expect(at(sums, 1766, 1761)).toBe(0);
    expect(at(sums, 8400)).toBe(-105_000);
    expect(at(sums, 1200)).toBe(119_000);
    expect(at(sums, 1400)).toBe(5_950);
  }, 60_000);

  it("ab dem Beginn gesperrt, davor offen: Lauf, Vorschau, Stand, Nachtrag und Meldung", async () => {
    const o = await mkOrg("Beginn Grenze", "SOLL", true, START);
    const inv = await mkPostingInvoice(o, day("04-02"));
    await mkPostingInvoice(o, day("04-18"));
    await enable(o.orgId);
    expect(await datevStatus(o.orgId, NOW)).toMatchObject({ replacedByJournal: true, replacedFrom: START, pendingLate: [] });
    for (const req of [period("05"), period("04", "05"), { ...period("05"), mode: "SUPPLEMENT" }]) {
      await expect(runDatevExport(o.orgId, req, "tester", NOW)).rejects.toMatchObject({ code: "REPLACED_BY_JOURNAL", message: expect.stringContaining(`18.04.${Y}`) });
      await expect(planDatevExport(o.orgId, req, NOW)).rejects.toMatchObject({ code: "REPLACED_BY_JOURNAL" });
    }
    expect((await planDatevExport(o.orgId, period("03", "04"), NOW)).items.map((i) => i.key)).toEqual([`doc:${inv.id}`]);
    const run = await runDatevExport(o.orgId, period("04"), "tester", NOW);
    const protocol = (await batchFiles(o.orgId, run.id)).get("protokoll.csv")?.toString("utf8") ?? "";
    expect(protocol).toContain(`Nur Vorgaenge vor dem Buchfuehrungsbeginn am 18.04.${Y}`);

    await pay(o, inv.id, 1_000, day("04-17"));
    await pay(o, inv.id, 2_000, day("04-18"));
    expect((await datevStatus(o.orgId, NOW)).pendingLate).toEqual([{ month: `${Y}-04`, count: 1, amountCents: 1_000 }]);
    await runNotificationsJob(NOW, { orgId: o.orgId });
    await runNotificationsJob(NOW, { orgId: o.orgId });
    expect(await dbInternal.notification.findMany({ where: { orgId: o.orgId, type: "DATEV_LATE_ITEMS" }, select: { link: true } })).toEqual([{ link: "/einstellungen/datev" }]);
    expect(await runDatevExport(o.orgId, { ...period("04"), mode: "SUPPLEMENT" }, "tester", NOW)).toMatchObject({ itemCount: 1 });
    expect((await datevStatus(o.orgId, NOW)).pendingLate).toEqual([]);
  }, 60_000);

  it("Beginn am Monatsersten: der Vormonat bleibt offen, der Monat selbst gesperrt", async () => {
    const o = await mkOrg("Beginn Monatserster", "SOLL", true, `${Y}-04-01`);
    await mkPostingInvoice(o, day("03-31"));
    await mkPostingInvoice(o, day("04-01"));
    await enable(o.orgId);
    expect(await runDatevExport(o.orgId, period("03"), "tester", NOW)).toMatchObject({ itemCount: 1 });
    await expect(runDatevExport(o.orgId, period("04"), "tester", NOW)).rejects.toMatchObject({ code: "REPLACED_BY_JOURNAL" });
  }, 60_000);
});
