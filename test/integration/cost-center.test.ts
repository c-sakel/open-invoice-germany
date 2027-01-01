/**
 * Kostenstellen: verwalten, zuordnen (auch nach dem Festschreiben, mit Änderungsprotokoll), Vorschlag, Listenfilter,
 * Auswertung, DATEV-Feld KOST1 in beiden Stapeln, REST. Belegjahr 2092, Uhr 2093-02-10. Fiktive Daten, kein Netz.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { runJournalBatch } from "@/domain/accounting/datev/run";
import { setIncomeCostCenter, setInvoiceCostCenter } from "@/domain/cost-center/assign";
import { kost1ByEntry } from "@/domain/cost-center/journal";
import { costCenterOptions, deleteCostCenter, listCostCenters, saveCostCenter, setCostCenterArchived } from "@/domain/cost-center/manage";
import { costCenterReport, costCenterReportCsv, revenueOf } from "@/domain/cost-center/report";
import { suggestCostCenter } from "@/domain/cost-center/suggest";
import { runDatevExport } from "@/domain/export/datev/run";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { confirmIncome, createIncome, updateIncome } from "@/domain/income/save";
import { listIncomes } from "@/domain/income/read";
import { listIncomingInvoices } from "@/domain/incoming/list";
import { incomingReportFilter } from "@/domain/incoming/report-filter";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { listInvoices } from "@/domain/invoice/list";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { GET as CostCenterGet } from "@/app/api/v1/CostCenter/route";
import { GET as InvoiceGet, PATCH as InvoicePatch } from "@/app/api/v1/Invoice/[id]/route";
import { PATCH as IncomingPatch } from "@/app/api/v1/IncomingInvoice/[id]/route";
import { mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { bankIncomingPayment, depreciation, incomingOpen, invoiceBooked, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { closeMonth } from "../helpers/bank-accounting";
import { batchFiles, batchRowsOf, unquote, type BatchRow } from "../helpers/datev-batch";
import { mkDatevInvoice, mkDatevOrg, setupDatev } from "../helpers/datev-fixtures";
import { mkPostingInvoice, pay } from "../helpers/posting-fixtures";

const Y = 2092;
const MAR = `${Y}-03`;
const NOW = new Date(`${Y + 1}-02-10T10:00:00.000Z`);
const ACTOR = "tester";
const KOST1 = 36; // Feld 37, Zählung ab 0
const at = (day: string) => new Date(`${day}T10:00:00.000Z`);
const prevArchive = process.env.ARCHIVE_DIR;
let tmpDir: string;
let o: ReportTestOrg;
let other: ReportTestOrg;
let shop = "";
let workshop = "";
let foreign = "";

const center = async (orgId: string, number: string, name: string): Promise<string> => (await saveCostCenter(orgId, null, { number, name }, ACTOR, NOW)).id;
const costOf = (rows: readonly BatchRow[], account: number): string[] => [...new Set(rows.filter((r) => r.counter === account || r.account === account).map((r) => unquote(r.cells[KOST1])))].sort();
const logs = (orgId: string, entityId: string, action: string) => dbInternal.changeLog.findMany({ where: { orgId, entityId, action }, orderBy: { id: "asc" }, select: { diffJson: true, actor: true } });

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-kostenstellen-"));
  process.env.ARCHIVE_DIR = tmpDir;
  o = await mkReportOrg({ year: Y, name: "Kostenstellen GmbH", now: NOW });
  other = await mkReportOrg({ year: Y, name: "Kostenstellen Fremd GmbH", now: NOW });
}, 120_000);
afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
  await dbInternal.$disconnect();
});

describe("verwalten", () => {
  it("ohne Kostenstelle keine Auswahl; Nummer optional, Name und Nummer einmalig", async () => {
    expect(await costCenterOptions(o.orgId)).toEqual([]);
    expect((await costCenterReport(o.orgId, {}, NOW)).configured).toBe(false);
    workshop = await center(o.orgId, "1000", "Werkstatt");
    shop = await center(o.orgId, "", "Café Süd");
    await center(o.orgId, "200", "Lager");
    foreign = await center(other.orgId, "1000", "Werkstatt");
    expect((await listCostCenters(o.orgId)).map((c) => [c.number, c.name])).toEqual([["200", "Lager"], ["1000", "Werkstatt"], [null, "Café Süd"]]);
    await expect(center(o.orgId, "", "werkstatt")).rejects.toThrow("Diesen Namen gibt es schon.");
    await expect(center(o.orgId, "1000", "Neu")).rejects.toThrow("Diese Nummer gibt es schon.");
    await expect(center(o.orgId, "10-00", "Neu")).rejects.toThrow();
    await expect(center(o.orgId, "1".repeat(37), "Neu")).rejects.toThrow();
  });

  it("unbenutzt löschbar, benutzt nur archivierbar; fremde Firma kommt nicht heran", async () => {
    const lager = (await listCostCenters(o.orgId)).find((c) => c.name === "Lager")!.id;
    await expect(deleteCostCenter(other.orgId, lager, ACTOR, NOW)).rejects.toThrow("nicht gefunden");
    const inv = await mkIncoming(o.orgId, { issueDate: at(`${Y}-11-02`), grossCents: 1, status: "REJECTED" });
    await updateIncomingInvoice(o.orgId, inv, { costCenterId: lager }, ACTOR);
    await expect(deleteCostCenter(o.orgId, lager, ACTOR, NOW)).rejects.toThrow("archivieren");
    await setCostCenterArchived(o.orgId, lager, true, ACTOR, NOW);
    expect((await costCenterOptions(o.orgId)).map((c) => c.id)).not.toContain(lager);
    expect((await costCenterOptions(o.orgId, lager)).find((c) => c.id === lager)?.archived).toBe(true);
    const second = await mkIncoming(o.orgId, { issueDate: at(`${Y}-11-02`), grossCents: 1, status: "REJECTED" });
    await expect(updateIncomingInvoice(o.orgId, second, { costCenterId: lager }, ACTOR)).rejects.toThrow("archiviert");
    await updateIncomingInvoice(o.orgId, inv, { costCenterId: null }, ACTOR);
    await deleteCostCenter(o.orgId, lager, ACTOR, NOW);
    expect(await dbInternal.costCenter.count({ where: { id: lager } })).toBe(0);
  });
});

describe("zuordnen, auswerten, übergeben", () => {
  const ids = { invoice: "", skonto: "", plain: "", storno: "", income: "", receipt: "", cash: "" };
  let batch: BatchRow[] = [];

  beforeAll(async () => {
    await saveDatevSettings(o.orgId, { consultantNumber: 123456, clientNumber: 12345 }, "test");
    await confirmDatevMapping(o.orgId, "mit der Kanzlei abgestimmt", "test");
    await saveCreditorSettings(o.orgId, { collectiveCreditorAccount: 70000 }, "test", NOW);
    ids.invoice = (await invoiceBooked(o, `${MAR}-02`, 100_000, 19)).id;
    ids.skonto = (await mkPostingInvoice(o, at(`${MAR}-04`), { netCents: 50_000, taxRate: 19, skonto: true })).id;
    ids.plain = (await invoiceBooked(o, `${MAR}-05`, 20_000, 7)).id;
  }, 120_000);

  it("festgeschriebene Rechnung: änderbar, protokolliert, Kette und Beleg bleiben unverändert", async () => {
    const pick = { number: true, status: true, grossTotalCents: true, taxBreakdownJson: true, finalizedAt: true, buyerSnapshotJson: true } as const;
    const before = await dbInternal.invoice.findUniqueOrThrow({ where: { id: ids.invoice }, select: pick });
    await setInvoiceCostCenter(o.orgId, ids.invoice, workshop, ACTOR, NOW);
    await setInvoiceCostCenter(o.orgId, ids.invoice, workshop, ACTOR, NOW);
    await setInvoiceCostCenter(o.orgId, ids.skonto, shop, ACTOR, NOW);
    expect(await dbInternal.invoice.findUniqueOrThrow({ where: { id: ids.invoice }, select: pick })).toEqual(before);
    const log = await logs(o.orgId, ids.invoice, "COST_CENTER");
    expect(log).toHaveLength(1);
    expect(log[0].actor).toBe(ACTOR);
    expect(JSON.parse(log[0].diffJson)).toMatchObject({ from: null, to: workshop });
    await expect(setInvoiceCostCenter(o.orgId, ids.invoice, foreign, ACTOR, NOW)).rejects.toThrow("nicht gefunden");
    await expect(setInvoiceCostCenter(other.orgId, ids.invoice, foreign, ACTOR, NOW)).rejects.toThrow("nicht gefunden");
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });

  it("Storno übernimmt die Kostenstelle", async () => {
    const wrong = (await invoiceBooked(o, `${MAR}-06`, 7_000, 19)).id;
    await setInvoiceCostCenter(o.orgId, wrong, workshop, ACTOR, NOW);
    await cancelInvoice(wrong, { orgId: o.orgId, now: at(`${MAR}-07`), actor: ACTOR });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { orgId: o.orgId, correctsInvoiceId: wrong }, select: { id: true, costCenterId: true } });
    expect(storno.costCenterId).toBe(workshop);
    ids.storno = storno.id;
  });

  it("Einnahme: im Entwurf und nach dem Buchen; ohne Angabe bleibt sie", async () => {
    const input = { kind: "INVOICE", number: "ALT-1", issueDate: `${MAR}-10`, deliveryDate: `${MAR}-05`, customerId: o.customerId, taxScheme: "REGULAR", lines: [{ taxRate: 19, netCents: 30_000, taxCents: 5_700 }] } as const;
    const { id } = await createIncome(o.orgId, { ...input, lines: [...input.lines], costCenterId: workshop }, ACTOR, { now: NOW });
    await updateIncome(o.orgId, id, { ...input, lines: [...input.lines] }, ACTOR, { now: NOW });
    expect((await dbInternal.externalIncome.findUniqueOrThrow({ where: { id }, select: { costCenterId: true } })).costCenterId).toBe(workshop);
    await confirmIncome(o.orgId, id, { acknowledgeDuplicate: true }, ACTOR, { now: NOW });
    await setIncomeCostCenter(o.orgId, id, shop, ACTOR, NOW);
    expect(await logs(o.orgId, id, "COST_CENTER")).toHaveLength(1);
    ids.income = id;
  });

  it("gebuchter Beleg: änderbar; der nächste Beleg desselben Lieferanten bekommt einen Vorschlag", async () => {
    ids.receipt = (await incomingOpen(o, `${MAR}-08`, [{ categoryKey: "BUEROBEDARF", netCents: 40_000, taxCode: "VST19" }])).incomingId;
    // Der Beleg aus dem Baukasten nennt keine Steuer; ohne sie zählt überall das Brutto.
    await dbInternal.incomingInvoice.update({ where: { id: ids.receipt }, data: { taxCents: 7_600 }, select: { id: true } });
    await updateIncomingInvoice(o.orgId, ids.receipt, { costCenterId: workshop }, ACTOR);
    const supplierContactId = (await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: ids.receipt }, select: { supplierContactId: true } })).supplierContactId;
    const next = await mkIncoming(o.orgId, { issueDate: at(`${Y}-05-02`), grossCents: 5_000, supplierContactId });
    const unknown = await mkIncoming(o.orgId, { issueDate: at(`${Y}-05-02`), grossCents: 5_000, supplierName: "Ganz anderer Händler", supplierContactId: await mkSupplier(o.orgId, "Ganz anderer Händler") });
    expect(await suggestCostCenter(o.orgId, next)).toBe(workshop);
    expect(await suggestCostCenter(o.orgId, unknown)).toBeNull();
    expect(await suggestCostCenter(other.orgId, next)).toBeNull();
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: next }, select: { costCenterId: true } })).costCenterId).toBeNull();
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });

  it("Auswertung: Summen je Kostenstelle, Rest ohne, Links zählen dieselben Belege", async () => {
    await depreciation(o, `${MAR}-31`, 12_345);
    const q = { period: "month", from: `${MAR}-01` } as const;
    const r = await costCenterReport(o.orgId, q, NOW);
    expect(r.rows.map((x) => [x.name, revenueOf(x), x.expenseCents, x.resultCents])).toEqual([
      ["Werkstatt", 100_000, 40_000, 60_000],
      ["Café Süd", 80_000, 0, 80_000],
      ["Ohne Kostenstelle", 20_000, 0, 20_000],
    ]);
    expect(r.totals).toEqual([{ currency: "EUR", revenueCents: 200_000, expenseCents: 40_000, resultCents: 160_000 }]);
    for (const row of r.rows) {
      const params = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);
      expect((await listInvoices(o.orgId, params(row.links.invoices) as never, NOW)).total).toBe(row.invoiceCount);
      expect((await listIncomes(o.orgId, params(row.links.incomes), NOW)).total).toBe(row.incomeCount);
      const f = await incomingReportFilter(o.orgId, params(row.links.receipts));
      expect((await listIncomingInvoices(o.orgId, {}, NOW, f!.where)).rows).toHaveLength(row.receiptCount);
    }
    expect((await costCenterReport(other.orgId, q, NOW)).rows).toEqual([]);
    const { csv } = await costCenterReportCsv(o.orgId, q, NOW);
    expect(csv).toContain("Ohne Kostenstelle");
    expect(csv.trim().split("\n")).toHaveLength(4);
  });

  it("DATEV-Stapel aus dem Journal: KOST1 auf Erlös und Aufwand, nicht auf Geld, AfA und Umbuchung", async () => {
    await pay(o, ids.skonto, 58_310, at(`${MAR}-09`), { applySkonto: true });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    await bankIncomingPayment(o, `${MAR}-15`, ids.receipt, 10_000);
    await closeMonth(o.orgId, Y, 3);
    const exportId = (await runJournalBatch(o.orgId, { month: MAR }, ACTOR, NOW)).id;
    batch = batchRowsOf((await batchFiles(o.orgId, exportId)).get(`EXTF_Buchungsstapel_${MAR}.csv`)!);
    // Umlaute und Akzente nimmt KOST1 nicht sicher an: ohne Nummer geht der Name umschrieben hinaus.
    expect(costOf(batch, 8400)).toEqual(["1000", "Cafe Sued"]);
    expect(costOf(batch, 8300)).toEqual([""]);
    expect(costOf(batch, 4930)).toEqual(["1000"]);
    expect(costOf(batch, 4830)).toEqual([""]);
    const skonto = batch.filter((r) => r.counter === 8736 || r.account === 8736);
    expect(skonto.map((r) => unquote(r.cells[KOST1]))).toEqual(["Cafe Sued"]);
    const payment = batch.filter((r) => r.day === "1503");
    expect(payment).not.toHaveLength(0);
    expect(payment.every((r) => unquote(r.cells[KOST1]) === "")).toBe(true);
  });

  it("Storno einer Kassenbuchung findet den gelösten Beleg wieder", async () => {
    const book = (await createCashBook(o.orgId, { name: "Ladenkasse" }, ACTOR, { now: NOW })).id;
    await addCashEntry(o.orgId, { cashBookId: book, date: `${Y}-04-01`, direction: "IN", amountCents: 50_000, categoryKey: "EINNAHME_19", text: "Anfang", idempotencyKey: "kst-anfang" }, ACTOR, { now: NOW });
    const receiptId = await mkIncoming(o.orgId, { issueDate: at(`${Y}-04-02`), grossCents: 11_900, taxCents: 1_900, docType: "RECEIPT" });
    await updateIncomingInvoice(o.orgId, receiptId, { costCenterId: workshop }, ACTOR);
    const e = await addCashEntry(o.orgId, { cashBookId: book, date: `${Y}-04-02`, direction: "OUT", amountCents: 11_900, categoryKey: "BUEROBEDARF", text: "Papier", receiptId, idempotencyKey: "kst-papier" }, ACTOR, { now: NOW });
    const load = () => dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "CASH" }, orderBy: { seq: "asc" }, select: { id: true, origin: true, originId: true, reversesEntryId: true, incomingBooked: { select: { id: true } } } });
    const values = async () => {
      const entries = await load();
      const map = await dbInternal.$transaction((tx) => kost1ByEntry(tx, o.orgId, entries));
      return entries.map((x) => map.get(x.id) ?? null);
    };
    expect(await values()).toEqual([null, "1000"]);
    await reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Falsch erfasst im Test", idempotencyKey: "kst-storno" }, ACTOR, { now: NOW });
    expect(await values()).toEqual([null, "1000", "1000"]);
  });

  it("REST: Kostenstellen lesen, an festgeschriebener Rechnung und Beleg setzen; alles andere bleibt gesperrt", async () => {
    const token = (await createApiKey(o.orgId, { name: "Kostenstelle", scopes: ["read", "write"] })).token;
    const readOnly = (await createApiKey(o.orgId, { name: "Kostenstelle lesen", scopes: ["read"] })).token;
    const req = (method: string, body?: unknown, t = token) =>
      new Request("http://x/api/v1", { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    const list = (await (await CostCenterGet(req("GET"), { params: Promise.resolve({}) })).json()) as { data: { id: string; number: string | null }[]; total: number };
    expect(list.total).toBe(2);
    expect(list.data[0]).toEqual({ objectName: "CostCenter", id: workshop, number: "1000", name: "Werkstatt", archived: false });

    expect((await InvoicePatch(req("PATCH", { costCenterId: shop }, readOnly), ctx(ids.plain))).status).toBe(403);
    const patched = await InvoicePatch(req("PATCH", { costCenterId: shop }), ctx(ids.plain));
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { data: { costCenterId: string } }).data.costCenterId).toBe(shop);
    expect(((await (await InvoiceGet(req("GET"), ctx(ids.plain))).json()) as { data: { costCenterId: string } }).data.costCenterId).toBe(shop);
    expect((await InvoicePatch(req("PATCH", { costCenterId: null, notes: "neu" }), ctx(ids.plain))).status).toBe(409);
    expect((await InvoicePatch(req("PATCH", { costCenterId: foreign }), ctx(ids.plain))).status).toBe(404);
    expect((await InvoicePatch(req("PATCH", { costCenterId: 5 }), ctx(ids.plain))).status).toBe(400);

    const receipt = await IncomingPatch(req("PATCH", { costCenterId: foreign }), ctx(ids.receipt));
    expect(receipt.status).toBe(404);
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: ids.receipt }, select: { costCenterId: true } })).costCenterId).toBe(workshop);
  });
});

describe("bisheriger DATEV-Export", () => {
  it("KOST1 an Rechnung und Skonto, nicht an der reinen Zahlung", async () => {
    const issue = at("2096-03-10");
    const d = await mkDatevOrg("Kostenstelle Export GmbH", "2292", issue);
    await setupDatev(d.orgId);
    const k = await center(d.orgId, "KST 7", "Messe");
    const a = await mkDatevInvoice(d, { issue, netCents: 50_000, skonto: true });
    const b = await mkDatevInvoice(d, { issue, netCents: 20_000 });
    const c = await mkDatevInvoice(d, { issue, netCents: 10_000, taxRate: 7 });
    for (const i of [a, b]) await setInvoiceCostCenter(d.orgId, i.id, k, ACTOR, issue);
    const { recordPayment } = await import("@/domain/invoice/payment");
    await recordPayment(a.id, { amountCents: 58_310, paidAt: at("2096-03-15"), method: "TRANSFER", isSkonto: false, applySkonto: true }, { orgId: d.orgId, now: at("2096-03-15") });
    await recordPayment(b.id, { amountCents: b.grossCents, paidAt: at("2096-03-16"), method: "TRANSFER", isSkonto: false, applySkonto: false }, { orgId: d.orgId, now: at("2096-03-16") });
    const run = await runDatevExport(d.orgId, { from: "2096-03", to: "2096-03", mode: "PERIOD" }, ACTOR, at("2096-05-10"));
    const file = [...(await batchFiles(d.orgId, run.id))].find(([n]) => n.startsWith("EXTF_Buchungsstapel"))!;
    const rows = batchRowsOf(file[1]).map((r) => [r.number, r.text.startsWith("Zahlung"), unquote(r.cells[KOST1])]);
    expect(rows).toHaveLength(5);
    expect(rows).toEqual(expect.arrayContaining([[a.number, false, "KST 7"], [a.number, true, "KST 7"], [b.number, false, "KST 7"], [b.number, true, ""], [c.number, false, ""]]));
  });
});
