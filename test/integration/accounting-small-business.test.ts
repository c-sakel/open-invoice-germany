/**
 * Kleinunternehmer (§ 19 UStG) und Vorsteuer: Standard der Kategorie ohne Vorsteuer (Handbuchung, Kasse, Bank, Vorschlag),
 * ausdruecklicher Vorsteuerschluessel gesperrt, § 13b/ig. Erwerb mit allen Schluesseln nur als Steuerschuld (auch im
 * DATEV-Stapel), Vorjahr mit Regelbesteuerung unveraendert. Belegjahre 2093/2094, erfundene Werte.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { runJournalBatch } from "@/domain/accounting/datev/run";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { mkIncoming } from "../helpers/accounting-incoming";
import { atOf, bankCategory, cashBookOf, incomingOpen, invoiceBooked, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { closeMonth, linesOf, mkAccountingTx } from "../helpers/bank-accounting";
import { batchFiles, batchRowsOf, datevBalances, exportedEntryIds, journalBalances } from "../helpers/datev-batch";

const Y = 2094;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;
beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-ku-"));
  process.env.ARCHIVE_DIR = tmpDir;
});
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const toKu = (orgId: string) => dbInternal.organization.update({ where: { id: orgId }, data: { smallBusiness: true }, select: { id: true } });
async function mkKu(name: string): Promise<ReportTestOrg> {
  const o = await mkReportOrg({ year: Y, now: NOW, name });
  await toKu(o.orgId);
  return o;
}
const manualInput = (date: string, extra: Record<string, unknown> = {}) => ({
  mode: "CATEGORY", flow: "OUT", categoryKey: "SOFTWARE", grossCents: 11_900, date, moneyAccountNumber: 1200, text: "Lizenz", reason: "Lizenz ohne Beleg im System", idempotencyKey: randomUUID(), ...extra,
});
const cashInput = (cashBookId: string, date: string, extra: Record<string, unknown> = {}) => ({
  cashBookId, date, direction: "OUT", amountCents: 1_190, categoryKey: "BUEROBEDARF", text: "Stifte", idempotencyKey: randomUUID(), ...extra,
});
const cashLines = async (id: string) => linesOf((await dbInternal.cashEntry.findFirstOrThrow({ where: { id }, select: { journalEntryId: true } })).journalEntryId);
const BLOCKED = { code: "SMALL_BUSINESS_INPUT_TAX" };

describe("Standard ohne Vorsteuer, Vorsteuerschlüssel gesperrt", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkKu("Klein Standard");
  });

  it("Handbuchung", async () => {
    const r = await createManualEntry(o.orgId, manualInput(`${Y}-02-03`), "tester", { now: NOW });
    expect(await linesOf(r.id)).toEqual([[4964, "D", 11_900], [1200, "C", 11_900]]);
    for (const taxCode of ["VST19", "VST7"]) await expect(createManualEntry(o.orgId, manualInput(`${Y}-02-03`, { taxCode }), "tester", { now: NOW })).rejects.toMatchObject(BLOCKED);
  });

  it("Kasse, auch wiederholt", async () => {
    const book = await cashBookOf(o);
    await addCashEntry(o.orgId, cashInput(book, `${Y}-02-01`, { direction: "IN", amountCents: 50_000, categoryKey: "PRIVATEINLAGE", text: "Einlage" }), "tester", { now: NOW });
    const input = cashInput(book, `${Y}-02-04`);
    const r = await addCashEntry(o.orgId, input, "tester", { now: NOW });
    expect(await cashLines(r.id)).toEqual([[4930, "D", 1_190], [1000, "C", 1_190]]);
    expect((await addCashEntry(o.orgId, input, "tester", { now: NOW })).id).toBe(r.id);
    await expect(addCashEntry(o.orgId, cashInput(book, `${Y}-02-04`, { taxCode: "VST19" }), "tester", { now: NOW })).rejects.toMatchObject(BLOCKED);
  });

  it("früher mit Vorsteuer gebuchter Kasseneintrag: Wiederholung bleibt dieselbe Buchung", async () => {
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: false }, select: { id: true } });
    const input = cashInput((await dbInternal.cashBook.findFirstOrThrow({ where: { orgId: o.orgId } })).id, `${Y}-02-05`);
    const r = await addCashEntry(o.orgId, input, "tester", { now: NOW });
    await toKu(o.orgId);
    expect((await addCashEntry(o.orgId, input, "tester", { now: NOW })).id).toBe(r.id);
  });

  it("Bank und Bankregel", async () => {
    expect(await linesOf(await bankCategory(o, `${Y}-02-05`, "DBIT", 11_900, "SOFTWARE"))).toEqual([[4964, "D", 11_900], [1200, "C", 11_900]]);
    const txId = await mkAccountingTx(o, { amountCents: 11_900, day: `${Y}-02-06`, direction: "DBIT" });
    const line = { target: "CATEGORY", categoryKey: "SOFTWARE", amountCents: 11_900, taxCode: "VST19" };
    await expect(assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [line] }, "tester", { now: NOW, createdBy: "user" })).rejects.toMatchObject(BLOCKED);
    const rule = { name: "Hosting", direction: "DBIT", textContains: "hosting", categoryKey: "SOFTWARE", idempotencyKey: randomUUID() };
    await expect(createBankRule(o.orgId, { ...rule, taxCode: "VST19" }, "tester")).rejects.toMatchObject(BLOCKED);
    await expect(createBankRule(o.orgId, rule, "tester")).resolves.toBeTruthy();
  });

  it("Eingangsbeleg: Vorschlag ohne Abzug, Kontierung mit Vorsteuer gesperrt, auch beim Buchen einer älteren Kontierung", async () => {
    const id = await mkIncoming(o.orgId, { issueDate: atOf(`${Y}-02-10`), grossCents: 11_900 });
    const view = await getIncomingAccounting(o.orgId, id);
    expect(view.suggestion.map((l) => l.taxCode)).toEqual(["VST_NICHT_ABZ"]);
    const lines = [{ categoryKey: "SOFTWARE", netCents: 10_000, taxCode: "VST19" }];
    await expect(saveIncomingAllocation(o.orgId, id, { lines }, "tester", { now: NOW })).rejects.toMatchObject(BLOCKED);
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: false }, select: { id: true } });
    await saveIncomingAllocation(o.orgId, id, { lines }, "tester", { now: NOW });
    await toKu(o.orgId);
    await expect(bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "tester", { now: NOW })).rejects.toMatchObject(BLOCKED);
    await saveIncomingAllocation(o.orgId, id, { lines: [{ ...lines[0], taxCode: "VST_NICHT_ABZ" }] }, "tester", { now: NOW });
    const booked = await bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "tester", { now: NOW });
    expect((await linesOf(booked.entryId)).reduce((s, [a, , c]) => (a === 4964 ? s + c : s), 0)).toBe(11_900);
  });
});

it("Wechsel zum Jahresanfang: Vorjahr mit Umsatzsteuer behält die Vorsteuer, das neue Jahr nicht", async () => {
  const o = await mkReportOrg({ year: Y - 1, nextYear: true, now: NOW, name: "Klein Wechsel" });
  await invoiceBooked(o, `${Y - 1}-03-02`, 100_000, 19);
  await toKu(o.orgId);
  const old = await createManualEntry(o.orgId, manualInput(`${Y - 1}-12-30`), "tester", { now: NOW });
  expect(await linesOf(old.id)).toEqual([[4964, "D", 10_000], [1576, "D", 1_900], [1200, "C", 11_900]]);
  expect(await linesOf(await bankCategory(o, `${Y - 1}-12-30`, "DBIT", 11_900, "SOFTWARE"))).toEqual([[4964, "D", 10_000], [1576, "D", 1_900], [1200, "C", 11_900]]);
  const eIn = await incomingOpen(o, `${Y - 1}-12-29`, [{ categoryKey: "SOFTWARE", netCents: 10_000, taxCode: "VST19" }]);
  expect(await linesOf(eIn.entryId)).toContainEqual([1576, "D", 1_900]);
  const now = await createManualEntry(o.orgId, manualInput(`${Y}-01-02`), "tester", { now: NOW });
  expect(await linesOf(now.id)).toEqual([[4964, "D", 11_900], [1200, "C", 11_900]]);
});

it("§ 13b und ig. Erwerb mit allen Schlüsseln: nur Steuerschuld, Zahllast voll, DATEV-Stapel gleich dem Journal", async () => {
  const o = await mkKu("Klein Steuerschuld");
  await saveDatevSettings(o.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
  await confirmDatevMapping(o.orgId, "mit der Kanzlei abgestimmt", "test");
  await saveCreditorSettings(o.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
  // Das Konto fuer ig. Erwerb 7 % ist im Kontenplan bewusst leer; hier wie in der Einrichtung vergeben.
  await dbInternal.ledgerAccount.create({ data: { orgId: o.orgId, number: 1772, name: "Umsatzsteuer aus ig. Erwerb 7 %", kind: "TAX", systemKey: "VAT_OUT_IGE_7", euerKey: "BE_UST_VEREINNAHMT", system: true }, select: { id: true } });
  const lines: AllocationLineInput[][] = [
    [{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 10_000, taxCode: "RC13B_EU" }],
    [{ categoryKey: "FREMDLEISTUNG_13B", netCents: 20_000, taxCode: "RC13B_OTHER" }],
    [{ categoryKey: "WARENEINKAUF", netCents: 30_000, taxCode: "IGE19" }],
    [{ categoryKey: "WARENEINKAUF_7", netCents: 40_000, taxCode: "IGE7" }],
    [{ categoryKey: "SOFTWARE", netCents: 10_000, taxCode: "VST_NICHT_ABZ" }],
  ];
  for (const [i, l] of lines.entries()) await incomingOpen(o, `${Y}-04-1${i}`, l);
  await bankCategory(o, `${Y}-04-20`, "DBIT", 5_000, "FREMDLEISTUNG_13B");
  const vat = await getVatReturn(o.orgId, { year: Y, period: "Q2", formYear: 2026, now: NOW });
  expect(Object.fromEntries(vat.kz.map((k) => [k.kz, [k.baseCents, k.taxCents]]))).toEqual({ 46: [10_000, 1_900], 84: [25_000, 4_750], 89: [30_000, 5_700], 93: [40_000, 2_800] });
  expect(vat.kz83Cents).toBe(15_150);
  await closeMonth(o.orgId, Y, 4);
  const run = await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
  const rows = batchRowsOf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${Y}-04.csv`)!);
  const balances = Object.fromEntries(datevBalances(rows));
  expect(balances).toEqual(Object.fromEntries(await journalBalances(o.orgId, await exportedEntryIds(o.orgId, run.id))));
});
