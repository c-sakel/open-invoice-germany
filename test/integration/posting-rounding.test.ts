/**
 * Rundungsbetrag (BT-114) aus der Bruttoeingabe in der Buchhaltung: Rechnung, Zahlung, Storno, EÜR, Voranmeldung,
 * DATEV-Stapel, eigenes Konto, archiviertes Konto, früher gesperrte Aufgabe, One-Stop-Shop. Belegjahr 2092, fiktive Daten.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { runJournalBatch } from "@/domain/accounting/datev/run";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { grossTargetOf, resolvePriceInput } from "@/domain/document/price-input";
import { listDatevMapping } from "@/domain/export/datev/mapping";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { saveOssSettings } from "@/domain/oss/settings";
import { createInvoiceSchema } from "@/schemas";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";
import { mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { closeMonth } from "../helpers/bank-accounting";
import { batchFiles, batchRowsOf, datevBalances, exportedEntryIds, journalBalances } from "../helpers/datev-batch";
import { allowEuRates, privateCustomer } from "../helpers/oss-fixtures";
import { changeMapping, entriesFor, taskFor, tasksOf } from "../helpers/posting-fixtures";

const Y = 2092;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const at = (day: string) => new Date(`${Y}-${day}T10:00:00.000Z`);
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-rundung-"));
  process.env.ARCHIVE_DIR = tmpDir;
});
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

/** Firma ohne eigene Zeile für den Rundungsbetrag, wie jede Firma aus der Zeit vor dieser Fassung. */
async function mkOrg(name: string, opts: { taxation?: AccountingTaxation; chart?: AccountingChart } = {}): Promise<ReportTestOrg> {
  const o = await mkReportOrg({ year: Y, name, now: NOW, ...opts });
  await saveDatevSettings(o.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
  await changeMapping(o.orgId, "ROUNDING", "CENT", null, true);
  return o;
}

/** Wie ein Shop: Brutto rein, bezahlt, festgeschrieben, gebucht. */
async function topUp(o: ReportTestOrg, day: string, grossCents: number, opts: { taxRate?: number; customerId?: string; unpaid?: boolean } = {}): Promise<{ id: string; roundingCents: number }> {
  const priced = resolvePriceInput({
    customerId: opts.customerId ?? o.customerId, type: "INVOICE", issueDate: at(day), deliveryDate: at(day),
    lines: [{ description: "Guthaben", quantityMilli: 1000, unit: "C62", taxRate: opts.taxRate ?? 19, taxCategory: "S", unitGrossPriceCents: grossCents }],
  });
  const r = await createInvoiceComplete(o.orgId, createInvoiceSchema.parse(priced.body), {
    actor: "test", createdBy: "api", now: at(day), grossTargetCents: grossTargetOf(priced),
    ...(opts.unpaid ? {} : { payment: { method: "TRANSFER" as const, amountCents: grossCents } }),
  });
  await runPostingTasks({ orgId: o.orgId, now: NOW });
  return { id: r.invoice.id, roundingCents: r.invoice.roundingCents };
}

const linesOf = async (orgId: string, id: string) => (await entriesFor(orgId, "INVOICE", id)).flatMap((e) => e.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.vatKz]));
const notPosted = async (orgId: string) => (await tasksOf(orgId)).filter((t) => t.status !== "POSTED").map((t) => [t.reasonCode, t.reasonText]);
const balance = async (orgId: string, account: number) =>
  (await dbInternal.journalLine.findMany({ where: { orgId, accountNumber: account }, select: { side: true, amountCents: true } })).reduce((s, l) => s + (l.side === "D" ? l.amountCents : -l.amountCents), 0);

describe("Rundungsbetrag wird von selbst gebucht", () => {
  it.each(["SOLL", "IST"] as const)("9,99 € bezahlt (%s): nichts zu klären, EÜR und Voranmeldung stimmen", async (taxation) => {
    const o = await mkOrg(`Rundung ${taxation} GmbH`, { taxation });
    const inv = await topUp(o, "03-05", 999);
    expect(inv.roundingCents).toBe(1);
    expect(await notPosted(o.orgId)).toEqual([]);
    expect(await linesOf(o.orgId, inv.id)).toEqual([[1400, "D", 999, null], [8400, "C", 839, null], taxation === "SOLL" ? [1776, "C", 159, "81"] : [1766, "C", 159, null], [2700, "C", 1, null]]);
    expect(await balance(o.orgId, 1400)).toBe(0);
    expect(await balance(o.orgId, 1776)).toBe(-159);

    const euer = await getEuerReport(o.orgId, { year: Y, formYear: 2026, now: NOW });
    expect(euer.complete).toBe(true);
    expect(euer.totals.incomeCents).toBe(999);
    const vat = await getVatReturn(o.orgId, { year: Y, period: "Q1", formYear: 2026, now: NOW });
    expect(vat.kz.filter((k) => k.baseCents !== 0 || k.taxCents !== 0).map((k) => [k.kz, k.baseCents])).toEqual([[81, 839]]);
  });

  it("Storno: alle Konten gehen auf 0 auf", async () => {
    const o = await mkOrg("Rundung Storno GmbH");
    const inv = await topUp(o, "03-05", 999, { unpaid: true });
    await cancelInvoice(inv.id, { orgId: o.orgId, actor: "test", now: at("03-06") });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    expect(await notPosted(o.orgId)).toEqual([]);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(2);
    for (const account of [1400, 8400, 1776, 2700]) expect(await balance(o.orgId, account)).toBe(0);
  });

  it("SKR04 nimmt 4830, ein eigenes Konto aus der Zuordnung geht vor", async () => {
    const o = await mkOrg("Rundung SKR04 GmbH", { chart: "SKR04" });
    const first = await topUp(o, "03-05", 999);
    expect((await linesOf(o.orgId, first.id)).at(-1)).toEqual([4830, "C", 1, null]);
    await dbInternal.ledgerAccount.create({ data: { orgId: o.orgId, number: 4839, name: "Rundungsdifferenzen", kind: "REVENUE" } });
    await changeMapping(o.orgId, "ROUNDING", "CENT", 4839, true);
    const second = await topUp(o, "03-06", 999);
    expect((await linesOf(o.orgId, second.id)).at(-1)).toEqual([4839, "C", 1, null]);
  });

  it("ohne brauchbares Konto zum Klären; steht es wieder bereit, bucht der Lauf von selbst nach", async () => {
    const o = await mkOrg("Rundung Nachholen GmbH");
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: o.orgId, number: 2700 }, data: { archived: true } });
    const inv = await topUp(o, "03-05", 999);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" });
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: o.orgId, number: 2700 }, data: { archived: false } });
    await runPostingTasks({ orgId: o.orgId, now: new Date(NOW.getTime() + 25 * 3_600_000) });
    expect(await notPosted(o.orgId)).toEqual([]);
    expect(await balance(o.orgId, 1400)).toBe(0);
  });

  it("One-Stop-Shop: 10,00 € mit 21 %, der Cent bleibt aus Kennzahl und Landessteuer heraus", async () => {
    const o = await mkOrg("Rundung OSS GmbH");
    await allowEuRates(o.orgId);
    await saveOssSettings(o.orgId, { since: `${Y}-01-01`, defaultKind: "SERVICE" }, "tester", NOW);
    const inv = await topUp(o, "03-05", 1000, { taxRate: 21, customerId: await privateCustomer(o.orgId, "NL") });
    expect(await notPosted(o.orgId)).toEqual([]);
    expect(await linesOf(o.orgId, inv.id)).toEqual([[1400, "D", 1000, null], [8331, "C", 826, "45"], [1728, "C", 173, null], [2700, "C", 1, null]]);
  });
});

describe("DATEV", () => {
  it("Stapel aus dem Journal ergibt dieselben Kontensummen", async () => {
    const o = await mkOrg("Rundung Stapel GmbH");
    for (const day of ["03-05", "03-06", "03-07"]) await topUp(o, day, 999);
    await closeMonth(o.orgId, Y, 3);
    const run = await runJournalBatch(o.orgId, { month: `${Y}-03` }, "tester", NOW);
    const rows = batchRowsOf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${Y}-03.csv`)!);
    expect(rows.filter((r) => r.counter === 2700 || r.account === 2700).map((r) => [r.cents, r.bu])).toEqual([[1, ""], [1, ""], [1, ""]]);
    expect(Object.fromEntries(datevBalances(rows))).toEqual(Object.fromEntries(await journalBalances(o.orgId, await exportedEntryIds(o.orgId, run.id))));
  });

  it("der Vorschlag steht in der Kontenzuordnung neuer Firmen", async () => {
    const o = await mkReportOrg({ year: Y, name: "Rundung Vorschlag GmbH", now: NOW });
    await confirmDatevMapping(o.orgId, "geprüft", "test");
    expect((await listDatevMapping(o.orgId)).filter((r) => r.kind === "ROUNDING").map((r) => [r.key, r.account])).toEqual([["CENT", 2700]]);
  });
});
