/**
 * DATEV-Stapel aus dem Journal: jede Herkunft im Stapel, Kontensummen des Stapels (wie DATEV ihn bucht) gleich dem Journal,
 * Schutz gegen doppelte Uebergabe (zweimal, gleichzeitig, bisheriger Export, LEGACY, PARTIAL), Nachtrag, Belegpaket.
 * Belegjahr 2094 (DATEV kennt nur Jahre 20xx), Uhr 2095-02-10. Fiktive Daten, kein Netz.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { AccountingError } from "@/domain/accounting/errors";
import { journalBatchStatus, planJournalBatch, runJournalBatch } from "@/domain/accounting/datev/run";
import { buildReceiptPackage, receiptGuid } from "@/domain/accounting/datev/receipts";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { saveCreditorSettings, setCreditorAccount } from "@/domain/accounting/datev/creditors";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { handOverPeriod, reopenPeriod } from "@/domain/accounting/period";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { DatevError, DatevExportError } from "@/domain/export/datev/errors";
import { planDatevExport, runDatevExport } from "@/domain/export/datev/run";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { ensureInvoiceArchive } from "@/domain/invoice/archive";
import { bankCategory, bankIncomingPayment, bookJournal, cashBookOf, cashEntry, depreciation, incomingOpen, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { closeMonth } from "../helpers/bank-accounting";
import { mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { mkPostingInvoice, pay } from "../helpers/posting-fixtures";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { batchFiles, batchRowsOf, datevBalances, exportedEntryIds, journalBalances, unquote } from "../helpers/datev-batch";
import { parseExtf, unzipBuffer } from "../helpers/datev-fixtures";

const Y = 2094;
const NOW = new Date("2095-02-10T10:00:00.000Z");
const MAR = `${Y}-03`;
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-datev-batch-"));
  process.env.ARCHIVE_DIR = tmpDir;
});
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

/** Firma mit vollstaendigen DATEV-Angaben; Sammelkreditor 70000. */
async function mkOrg(name: string, opts: { year?: number; now?: Date } = {}): Promise<ReportTestOrg> {
  const o = await mkReportOrg({ year: opts.year ?? Y, name, now: opts.now ?? NOW });
  await saveDatevSettings(o.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
  await confirmDatevMapping(o.orgId, "mit der Kanzlei abgestimmt", "test");
  await saveCreditorSettings(o.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
  return o;
}

const codesOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DatevExportError && e.code === "CHECKS_FAILED") return ((e.details as { issues: { code: string }[] }).issues ?? []).map((i) => i.code).join(",");
    if (e instanceof DatevExportError || e instanceof DatevError || e instanceof AccountingError) return e.code;
    throw e;
  }
  return "OK";
};

const manual = (o: ReportTestOrg, date: string, cents: number, extra: Record<string, unknown> = {}) =>
  createManualEntry(o.orgId, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: cents, date, text: "Umbuchung Muster", reason: "INTERN-GEHEIM Umbuchung", idempotencyKey: randomUUID(), ...extra }, "tester", { now: o.now });

describe("jede Herkunft im Stapel", () => {
  let o: ReportTestOrg;
  let exportId = "";
  let files: Map<string, Buffer>;
  let invoice: { id: string; grossCents: number };
  let incomingId = "";

  beforeAll(async () => {
    o = await mkOrg("Stapel Alles GmbH");
    await saveCreditorSettings(o.orgId, { creditorMode: "PERSONAL" }, "test", NOW);
    invoice = await invoiceBooked(o, `${MAR}-02`, 100_01, 19);
    await invoiceBooked(o, `${MAR}-03`, 77_77, 7);
    const skonto = await mkPostingInvoice(o, new Date(`${MAR}-04T10:00:00.000Z`), { netCents: 50_000, taxRate: 19, skonto: true });
    await pay(o, skonto.id, 58_310, new Date(`${MAR}-08T10:00:00.000Z`), { applySkonto: true });
    await invoicePaid(o, invoice.id, invoice.grossCents, `${MAR}-09`);
    ({ incomingId } = await incomingOpen(o, `${MAR}-05`, [{ categoryKey: "WARENEINKAUF", netCents: 33_33, taxCode: "VST19" }, { categoryKey: "BUEROBEDARF", netCents: 12_34, taxCode: "VST19" }]));
    await bankIncomingPayment(o, `${MAR}-15`, incomingId, 5_000);
    await incomingOpen(o, `${MAR}-06`, [{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 1_00_05, taxCode: "RC13B_EU" }]);
    await incomingOpen(o, `${MAR}-06`, [{ categoryKey: "FREMDLEISTUNG_13B", netCents: 40_000, taxCode: "RC13B_OTHER" }]);
    await incomingOpen(o, `${MAR}-07`, [{ categoryKey: "WARENEINKAUF", netCents: 20_003, taxCode: "IGE19" }]);
    await bankCategory(o, `${MAR}-16`, "DBIT", 11_900, "SOFTWARE");
    await bankCategory(o, `${MAR}-17`, "CRDT", 23_800, "EINNAHME_19");
    await cashEntry(o, await cashBookOf(o), `${MAR}-18`, "IN", 10_700, "EINNAHME_7");
    await depreciation(o, `${MAR}-31`, 12_345);
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_WAREN_19", date: `${MAR}-20`, netCents: 10_000, reason: "INTERN-GEHEIM Eigenbedarf", idempotencyKey: randomUUID() }, "tester", { now: NOW });
    const wrong = await manual(o, `${MAR}-21`, 777, { text: "Ausgleich Müller & Söhne „Größe“ → Lager 日本" });
    await reverseJournalEntry(o.orgId, wrong.id, { reason: "INTERN-GEHEIM falsch" }, "tester", { now: new Date(`${MAR}-22T10:00:00.000Z`) });
    await closeMonth(o.orgId, Y, 3);
    exportId = (await runJournalBatch(o.orgId, { month: MAR }, "tester", NOW)).id;
    files = await batchFiles(o.orgId, exportId);
  }, 180_000);

  it("alle Buchungen des Monats stehen genau einmal im Protokoll, alle Herkünfte sind dabei", async () => {
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId }, select: { id: true, origin: true } });
    expect((await exportedEntryIds(o.orgId, exportId)).sort()).toEqual(entries.map((e) => e.id).sort());
    expect([...new Set(entries.map((e) => e.origin))].sort()).toEqual(["BANK", "CASH", "IMPORT", "INCOMING", "INCOMING_PAYMENT", "INVOICE", "MANUAL", "PAYMENT"]);
    const protocol = files.get("protokoll.csv")!.toString("utf8");
    for (const origin of new Set(entries.map((e) => e.origin))) expect(protocol).toContain(origin);
  });

  it("so gebucht wie von DATEV ergibt der Stapel die Kontensummen des Journals", async () => {
    const rows = batchRowsOf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!);
    const ids = await exportedEntryIds(o.orgId, exportId);
    expect(Object.fromEntries(datevBalances(rows))).toEqual(Object.fromEntries(await journalBalances(o.orgId, ids)));
    expect(rows.every((r) => r.cents > 0 && /^\d{4}$/.test(r.day) && r.day.endsWith("03"))).toBe(true);
  });

  it("Steuerschlüssel je Fall: § 13b, ig. Erwerb, Vorsteuer, Automatikkonto ohne Schlüssel", async () => {
    const rows = batchRowsOf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!);
    const bu = (counter: number) => [...new Set(rows.filter((r) => r.counter === counter).map((r) => r.bu))].sort();
    expect(bu(8400)).toEqual([""]);
    expect(bu(8300)).toEqual([""]);
    expect(bu(8910)).toEqual([""]);
    expect(bu(3100)).toEqual(["0506", "0511"]);
    expect(bu(4930)).toEqual(["0009"]);
    // Wareneinkauf 19 % ist Automatikkonto Vorsteuer; ein ig. Erwerb darauf hebt die Automatik auf.
    expect(bu(3400)).toEqual(["", "0040"]);
    const view = await planJournalBatch(o.orgId, { month: MAR }, NOW);
    expect(view.entryCount).toBe(0);
  });

  it("Personenkonten, Stammdaten, Kontenbeschriftungen und Kopfzeilen", async () => {
    const creditors = parseExtf(files.get("EXTF_Kreditoren.csv")!);
    expect(creditors.header[2]).toBe("16");
    expect(creditors.rows).toHaveLength(4);
    expect(creditors.rows.map((r) => r[0])).toEqual(["70001", "70002", "70003", "70004"]);
    expect(await dbInternal.customer.count({ where: { orgId: o.orgId, datevCreditorAccount: { not: null } } })).toBe(4);
    const labels = parseExtf(files.get("EXTF_Kontenbeschriftungen.csv")!);
    expect(labels.header.slice(2, 5)).toEqual(["20", '"Kontenbeschriftungen"', "3"]);
    expect(labels.rows.map((r) => r[0])).toContain("8400");
    expect(labels.rows.map((r) => r[0])).not.toContain("1600");
    const batch = parseExtf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!);
    expect(batch.header.slice(0, 5)).toEqual(['"EXTF"', "700", "21", '"Buchungsstapel"', "13"]);
    expect(batch.header.slice(10, 16)).toEqual(["123456", "12345", `${Y}0101`, "4", `${Y}0301`, `${Y}0331`]);
    // Festschreibekennzeichen: Voreinstellung 0.
    expect(batch.header[20]).toBe("0");
    expect(batch.rows.every((r) => r[113] === "0")).toBe(true);
  });

  it("Umlaute in Windows-1252, Feldlängen, Hinweis bei fremden Zeichen, keine internen Angaben", async () => {
    const rows = batchRowsOf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!);
    expect(rows.some((r) => r.text.includes("Müller & Söhne"))).toBe(true);
    for (const r of rows) {
      expect(r.text.length).toBeLessThanOrEqual(60);
      expect(r.number).toMatch(/^[A-Za-z0-9$&%*+\-/]{1,36}$/);
    }
    expect(files.get("protokoll.csv")!.toString("utf8")).toContain("Zeichen außerhalb Windows-1252");
    for (const [name, data] of files) expect(data.toString(name.startsWith("EXTF") ? "latin1" : "utf8")).not.toContain("INTERN-GEHEIM");
  });

  it("Storno steht mit vertauschten Konten und Verweis auf die Ursprungsbuchung im Stapel", () => {
    const [first, reversal] = batchRowsOf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!).filter((r) => r.cents === 777);
    expect([reversal.side, reversal.account, reversal.counter]).toEqual([first.side, first.counter, first.account]);
    expect(reversal.cells.map(unquote)).toContain("Storno von");
  });

  it("Übergabestand: Periode mit Zeitpunkt übergeben, Kreditorennummer danach gesperrt", async () => {
    const march = (await journalBatchStatus(o.orgId, Y, NOW))[2];
    expect(march).toEqual({ month: MAR, state: "HANDED_OVER", openEntries: 0, handedOverAt: NOW, exportId });
    const supplier = await dbInternal.customer.findFirstOrThrow({ where: { orgId: o.orgId, datevCreditorAccount: 70001 }, select: { id: true } });
    expect(await codesOf(setCreditorAccount(o.orgId, supplier.id, 71000, "tester"))).toBe("DEBTOR_LOCKED");
    const free = await mkSupplier(o.orgId, "Neuer Lieferant");
    expect(await codesOf(setCreditorAccount(o.orgId, free, 70001, "tester"))).toBe("DEBTOR_DUPLICATE");
    expect(await codesOf(setCreditorAccount(o.orgId, free, 10001, "tester"))).toBe("ACCOUNT_OUT_OF_RANGE");
    expect(await codesOf(setCreditorAccount(o.orgId, free, 71000, "tester"))).toBe("OK");
  });

  it("Belegpaket: Belege mit GUID wie im Beleglink, Belegnummer im Dateinamen, fehlende Belege benannt", async () => {
    const incoming = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { number: true } });
    const bytes = Buffer.from("%PDF-1.4 Testbeleg");
    const sha = sha256Hex(bytes);
    await writeArchiveFile(`incoming/${sha}.pdf`, bytes);
    await dbInternal.incomingInvoice.update({ where: { id: incomingId }, data: { originalSha256: sha, originalPath: `incoming/${sha}.pdf` }, select: { id: true } });
    await ensureInvoiceArchive(o.orgId, invoice.id, "SCHEDULER", NOW);
    const pack = await buildReceiptPackage(o.orgId, exportId);
    const zip = unzipBuffer(pack.bytes);
    try {
      const xml = zip.read("document.xml").toString("utf8");
      const guid = receiptGuid("INCOMING", incomingId);
      expect(xml).toContain(`guid="${guid}"`);
      const name = zip.names.find((n) => n.includes(guid.slice(0, 8)))!;
      expect(name).toContain(incoming.number!);
      expect(zip.read(name).equals(bytes)).toBe(true);
      expect(xml).toContain(`guid="${receiptGuid("INVOICE", invoice.id)}"`);
      expect(zip.names).toContain("fehlende-belege.csv");
      expect(pack.count).toBe(zip.names.length - 2);
      const links = batchRowsOf(files.get(`EXTF_Buchungsstapel_${MAR}.csv`)!).map((r) => unquote(r.cells[19]));
      expect(links).toContain(`BEDI "${guid}"`);
    } finally {
      zip.cleanup();
    }
    const foreign = await mkOrg("Stapel Fremd GmbH");
    expect(await codesOf(buildReceiptPackage(foreign.orgId, exportId))).toBe("NOT_FOUND");
  });
});

describe("Belegnummer in Belegfeld 1", () => {
  it("ohne Nummer tragen Beleg und Zahlung dieselbe Journalnummer; eine Nummer von Hand steht an beiden", async () => {
    const o = await mkOrg("Stapel ohne Nummer GmbH");
    const manualJson = (number?: string) => JSON.stringify({ supplierName: "Kiosk Muster", issueDate: `${MAR}-05`, grossCents: 11_900, currency: "EUR", ...(number ? { number } : {}) });
    const book = async (number?: string) => {
      const id = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, number: null, currency: null, supplierName: null, manualJson: manualJson(number) });
      await saveIncomingAllocation(o.orgId, id, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10_000, taxCode: "VST19" }] }, "test", { now: NOW });
      const { entryId } = await bookIncomingInvoice(o.orgId, id, { mode: "OPEN", bookingDate: `${MAR}-05` }, "test", { now: NOW });
      await bankIncomingPayment(o, `${MAR}-12`, id, 11_900);
      return (await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: entryId }, select: { seq: true } })).seq;
    };
    const seq = await book();
    await book("KB-77");
    await closeMonth(o.orgId, Y, 3);
    const run = await runJournalBatch(o.orgId, { month: MAR }, "tester", NOW);
    const fields = batchRowsOf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${MAR}.csv`)!).map((r) => unquote(r.cells[10]));
    expect([...new Set(fields)].sort()).toEqual([`J${Y}-${seq}`, "KB-77"].sort());
    expect(fields.length).toBe(4);
  });
});

describe("Schutz gegen doppelte Übergabe", () => {
  it("Vorschau schreibt nichts; zweiter Lauf hat nichts mehr; Nachtrag trägt nur die neue Buchung", async () => {
    const o = await mkOrg("Stapel Nachtrag GmbH");
    await manual(o, `${Y}-04-02`, 1_000);
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW))).toBe("PERIOD_OPEN");
    await closeMonth(o.orgId, Y, 4);
    const preview = await planJournalBatch(o.orgId, { month: `${Y}-04`, dryRun: true }, NOW);
    expect(preview).toMatchObject({ entryCount: 1, lineCount: 1, supplementCount: 0, checks: [] });
    expect(await dbInternal.datevExport.count({ where: { orgId: o.orgId } })).toBe(0);
    expect(await dbInternal.journalExportItem.count({ where: { orgId: o.orgId } })).toBe(0);

    const first = await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
    expect(first).toMatchObject({ source: "JOURNAL", mode: "PERIOD", itemCount: 1 });
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW))).toBe("NOTHING_TO_EXPORT");

    // Nachbuchung in die uebergebene Periode: nur als Nachtrag, danach mit dem naechsten Stapel (hier Mai).
    await reopenPeriod(o.orgId, Y, 4, { reason: "Beleg nachgereicht", supplement: true }, "tester", { now: NOW });
    const late = await manual(o, `${Y}-04-20`, 2_500);
    await manual(o, `${Y}-05-03`, 3_000);
    await closeMonth(o.orgId, Y, 5);
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-05` }, "tester", NOW))).toBe("PERIOD_OPEN");
    await closeMonth(o.orgId, Y, 4);
    expect((await journalBatchStatus(o.orgId, Y, NOW))[3]).toMatchObject({ state: "SUPPLEMENT", openEntries: 1 });
    const second = await runJournalBatch(o.orgId, { month: `${Y}-05` }, "tester", NOW);
    expect(second).toMatchObject({ fromMonth: `${Y}-04`, toMonth: `${Y}-05`, itemCount: 2 });
    const files = await batchFiles(o.orgId, second.id);
    expect(batchRowsOf(files.get(`EXTF_Buchungsstapel_${Y}-04_Nachtrag.csv`)!).map((r) => r.cents)).toEqual([2_500]);
    expect(await exportedEntryIds(o.orgId, second.id)).toContain(late.id);
    expect(await exportedEntryIds(o.orgId, second.id)).not.toContain((await exportedEntryIds(o.orgId, first.id))[0]);
    expect((await journalBatchStatus(o.orgId, Y, NOW)).slice(3, 5).map((m) => m.state)).toEqual(["HANDED_OVER", "HANDED_OVER"]);
  });

  it("zwei gleichzeitige Läufe: eine Übergabe, jede Buchung einmal; auch die Datenbank lehnt das zweite Mal ab", async () => {
    const o = await mkOrg("Stapel Gleichzeitig GmbH");
    const e = await manual(o, `${Y}-04-02`, 1_000);
    await closeMonth(o.orgId, Y, 4);
    const results = await Promise.all([1, 2].map(() => codesOf(runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW))));
    expect(results.sort()).toEqual(["NOTHING_TO_EXPORT", "OK"]);
    expect(await dbInternal.datevExport.count({ where: { orgId: o.orgId } })).toBe(1);
    expect(await dbInternal.journalExportItem.count({ where: { journalEntryId: e.id } })).toBe(1);
    const item = await dbInternal.journalExportItem.findFirstOrThrow({ where: { journalEntryId: e.id }, select: { handoverKey: true, datevExportId: true } });
    const other = await dbInternal.datevExport.create({
      data: { orgId: o.orgId, source: "JOURNAL", mode: "PERIOD", fromMonth: `${Y}-04`, toMonth: `${Y}-04`, lineCount: 0, itemCount: 0, manualCount: 0, debtorCount: 0, sha256: "0".repeat(64), archivePath: `datev/${randomUUID()}.zip`, filesJson: "{}", settingsJson: "{}", createdBy: "test" },
      select: { id: true },
    });
    await expect(dbInternal.journalExportItem.create({ data: { orgId: o.orgId, journalEntryId: e.id, kind: "JOURNAL", datevExportId: other.id, handoverKey: item.handoverKey } })).rejects.toThrow(/Unique constraint/);
  });

  it("bisheriger Export ist mit eingeschalteter Buchhaltung gesperrt, auch als Vorschau und Nachtrag", async () => {
    const o = await mkOrg("Stapel Altexport GmbH");
    await invoiceBooked(o, `${Y}-04-02`, 10_000, 19);
    const period = { mode: "PERIOD", from: `${Y}-04`, to: `${Y}-04` };
    expect(await codesOf(runDatevExport(o.orgId, period, "tester", NOW))).toBe("REPLACED_BY_JOURNAL");
    expect(await codesOf(planDatevExport(o.orgId, period, NOW))).toBe("REPLACED_BY_JOURNAL");
    expect(await codesOf(runDatevExport(o.orgId, { mode: "SUPPLEMENT", from: `${Y}-04`, to: `${Y}-04` }, "tester", NOW))).toBe("REPLACED_BY_JOURNAL");
    // Nach der ersten Uebergabe aus dem Journal bleibt er es auch, wenn die Buchhaltung ausgeschaltet waere.
    await closeMonth(o.orgId, Y, 4);
    await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false }, select: { id: true } });
    expect(await codesOf(runDatevExport(o.orgId, period, "tester", NOW))).toBe("REPLACED_BY_JOURNAL");
    expect(await codesOf(planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW))).toBe("NOT_ENABLED");
  });

  it("LEGACY-Buchungen fehlen im Stapel und werden gezählt", async () => {
    const o = await mkOrg("Stapel Legacy GmbH");
    const old = await manual(o, `${Y}-04-02`, 1_000);
    const fresh = await manual(o, `${Y}-04-03`, 2_000);
    const x = await dbInternal.datevExport.create({
      data: { orgId: o.orgId, mode: "PERIOD", fromMonth: `${Y}-04`, toMonth: `${Y}-04`, lineCount: 1, itemCount: 1, manualCount: 0, debtorCount: 0, sha256: "0".repeat(64), archivePath: `datev/${randomUUID()}.zip`, filesJson: JSON.stringify({ files: [], monthHashes: {}, repeats: [], manual: [] }), settingsJson: "{}", createdBy: "test" },
      select: { id: true },
    });
    await dbInternal.journalExportItem.create({ data: { orgId: o.orgId, journalEntryId: old.id, kind: "LEGACY", datevExportId: x.id } });
    await closeMonth(o.orgId, Y, 4);
    const plan = await planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW);
    expect(plan).toMatchObject({ entryCount: 1, legacyCount: 1, supplementMonths: [] });
    expect(plan.checks.map((c) => c.code)).toEqual(["LEGACY_SKIPPED"]);
    const run = await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
    expect(await exportedEntryIds(o.orgId, run.id)).toEqual([fresh.id]);
  });

  it("unvollständiges Geschäftsjahr (PARTIAL) wird nie übergeben, auch nicht als Nachtrag", async () => {
    const o = await mkOrg("Stapel Partial GmbH");
    await manual(o, `${Y}-04-02`, 1_000);
    await closeMonth(o.orgId, Y, 4);
    await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId, year: Y }, data: { completeness: "PARTIAL" } });
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW))).toBe("YEAR_PARTIAL");
    expect((await planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW)).entryCount).toBe(0);
    expect((await journalBatchStatus(o.orgId, Y, NOW)).every((m) => m.state === "PARTIAL")).toBe(true);
  });

  it("von Hand übergebener Monat: erst nach ausdrücklicher Bestätigung", async () => {
    const o = await mkOrg("Stapel Handvermerk GmbH");
    await manual(o, `${Y}-04-02`, 1_000);
    await closeMonth(o.orgId, Y, 4);
    await handOverPeriod(o.orgId, Y, 4, "tester", { now: NOW });
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW))).toBe("HANDED_OVER_MANUALLY");
    expect(await codesOf(runJournalBatch(o.orgId, { month: `${Y}-04`, includeHandedOver: true }, "tester", NOW))).toBe("OK");
  });
});

describe("Prüfungen vor der Übergabe", () => {
  it("laufender Monat, offene Aufgaben, fehlende Angaben und fehlender Sammelkreditor", async () => {
    const o = await mkReportOrg({ year: Y, nextYear: true, name: "Stapel Prüfung GmbH", now: NOW });
    await saveDatevSettings(o.orgId, { consultantNumber: null }, "test");
    await mkPostingInvoice(o, new Date(`${Y}-04-02T10:00:00.000Z`), { netCents: 10_000 });
    await incomingOpen(o, `${Y}-04-05`, [{ categoryKey: "BUEROBEDARF", netCents: 1_000, taxCode: "VST19" }]);
    const plan = await planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW);
    expect(plan.files).toEqual([]);
    expect(plan.checks.filter((c) => c.level === "ERROR").map((c) => c.code)).toEqual(expect.arrayContaining(["MISSING_CONSULTANT", "NOT_CONFIRMED", "PERIOD_OPEN", "MISSING_CREDITOR"]));
    expect(plan.checks.find((c) => c.code === "PERIOD_OPEN")!.message).toContain("Offene Buchungsaufgaben: 1");
    expect((await planJournalBatch(o.orgId, { month: "2095-02" }, NOW)).checks.map((c) => c.code)).toContain("MONTH_RUNNING");
    await runPostingTasks({ orgId: o.orgId, now: NOW });
  });

  it("frühere nicht übergebene Monate werden genannt", async () => {
    const o = await mkOrg("Stapel Reihenfolge GmbH");
    await manual(o, `${Y}-02-02`, 1_000);
    await manual(o, `${Y}-04-02`, 1_000);
    await closeMonth(o.orgId, Y, 4);
    const plan = await planJournalBatch(o.orgId, { month: `${Y}-04` }, NOW);
    expect(plan.checks).toEqual([expect.objectContaining({ code: "EARLIER_MONTHS", level: "HINT" })]);
    expect(plan.entryCount).toBe(1);
  });

  it("Kleinunternehmer: Einnahme und Wertabgabe ohne Steuer, Automatik des Wertabgabekontos aufgehoben", async () => {
    const o = await mkOrg("Stapel Klein GmbH");
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: true }, select: { id: true } });
    await bankCategory(o, `${Y}-04-02`, "CRDT", 5_000, "EINNAHME_KU");
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-04-03`, netCents: 3_000, reason: "Eigenbedarf", idempotencyKey: randomUUID() }, "tester", { now: NOW });
    await closeMonth(o.orgId, Y, 4);
    const run = await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
    const rows = batchRowsOf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${Y}-04.csv`)!);
    expect(rows.map((r) => [r.counter, r.bu, r.cents]).sort()).toEqual([[8195, "", 5_000], [8910, "0040", 3_000]]);
    const balances = Object.fromEntries(datevBalances(rows));
    expect(balances).toEqual(Object.fromEntries(await journalBalances(o.orgId, await exportedEntryIds(o.orgId, run.id))));
    expect(balances[1776]).toBeUndefined();
  });

  it("Festschreibekennzeichen folgt der Einstellung", async () => {
    const o = await mkOrg("Stapel Festschreibung GmbH");
    await saveDatevSettings(o.orgId, { lockBatch: true }, "test");
    await confirmDatevMapping(o.orgId, "erneut abgestimmt", "test");
    await bookJournal(o, `${Y}-04-02`, [{ accountNumber: 1360, side: "D", amountCents: 100 }, { accountNumber: 1200, side: "C", amountCents: 100 }]);
    await closeMonth(o.orgId, Y, 4);
    const run = await runJournalBatch(o.orgId, { month: `${Y}-04` }, "tester", NOW);
    const batch = parseExtf((await batchFiles(o.orgId, run.id)).get(`EXTF_Buchungsstapel_${Y}-04.csv`)!);
    expect(batch.header[20]).toBe("1");
    expect(batch.rows[0][113]).toBe("1");
  });
});
