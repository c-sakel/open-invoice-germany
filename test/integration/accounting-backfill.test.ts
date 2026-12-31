/**
 * Bestandsaufbau ab Buchfuehrungsbeginn: bucht genau die Herkuenfte ab Beginn, idempotent, wiederaufnehmbar (gleiches
 * Journal wie ein Durchlauf), Vorbedingungen (E2), Altexport-Markierung in beide Richtungen (A5), Freigabe wartender
 * Aufgaben. Testjahr 2429; der DATEV-Export kennt nur die Jahre 2000–2099, daher Altexport-Faelle in 2088.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { AccountingError } from "@/domain/accounting/errors";
import { createFiscalYear } from "@/domain/accounting/fiscal-year";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { processPostingTask, runPostingTasks } from "@/domain/accounting/posting/runner";
import { JOURNAL_CONTENT_HEAD_SELECT, JOURNAL_CONTENT_LINE_SELECT, journalContent } from "@/domain/accounting/journal/content";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { runDatevExport } from "@/domain/export/datev/run";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { createHash } from "node:crypto";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { berlinDay } from "@/domain/accounting/posting/journal-common";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { upsertManualRate } from "@/domain/fx/store";
import { exchangeRateUpsertSchema } from "@/schemas/fx";
import { changeMapping, entriesFor, invoiceInput, journalCount, mkPostingInvoice, mkPostingOrg, pay, taskFor, tasksOf, type PostingTestOrg } from "../helpers/posting-fixtures";

const d = (day: string, year = 2429) => new Date(`${year}-${day}T10:00:00.000Z`);
const START = "2429-03-01";
const RUN = d("06-15");

let tmpDir: string;
let prevArchive: string | undefined;

beforeAll(async () => {
  prevArchive = process.env.ARCHIVE_DIR;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-backfill-"));
  process.env.ARCHIVE_DIR = tmpDir;
});

afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function enable(orgId: string, now: Date, exportPayments = false): Promise<void> {
  await saveDatevSettings(orgId, { consultantNumber: 1001, clientNumber: 1, ...(exportPayments ? { exportPayments: true } : {}) }, "test");
  await confirmDatevMapping(orgId, "Zuordnung geprüft", "test");
  await setAccountingEnabled(orgId, true, "test", { env: { ACCOUNTING_ENABLE: "1" }, now });
}

/** Bisheriger Export bei vorhandenem Journal: nur bei ausgeschalteter Buchhaltung, eingeschaltet lehnt er ab. */
async function oldExport(orgId: string, month: string, now: Date) {
  const request = { mode: "PERIOD", from: month, to: month };
  await expect(runDatevExport(orgId, request, "tester", now)).rejects.toMatchObject({ code: "REPLACED_BY_JOURNAL" });
  await setAccountingEnabled(orgId, false, "test", { now });
  const x = await runDatevExport(orgId, request, "tester", now);
  await setAccountingEnabled(orgId, true, "test", { env: { ACCOUNTING_ENABLE: "1" }, now });
  return x;
}

interface Bestand {
  inv0: string;
  p0: string;
  invPre: string;
  pPre: string;
  inv1: string;
  p1: string;
  inv2: string;
  p2: string;
  sk2: string;
  inv3: string;
  storno3: string;
  inv4: string;
  p4: string;
  inv5: string;
  p5: string;
  rev5: string;
}

/** Bestand vor dem Einschalten (keine Aufgaben): Belege und Zahlungen vor und nach dem Beginn, Skonto, Storno, Gegenbuchung. */
async function buildBestand(o: PostingTestOrg): Promise<Bestand> {
  const inv0 = await mkPostingInvoice(o, d("02-10"));
  const p0 = await pay(o, inv0.id, inv0.grossCents, d("02-20"));
  const invPre = await mkPostingInvoice(o, d("02-15"));
  const pPre = await pay(o, invPre.id, invPre.grossCents, d("03-10"));
  const inv1 = await mkPostingInvoice(o, d("03-05"));
  const p1 = await pay(o, inv1.id, inv1.grossCents, d("03-20"));
  const inv2 = await mkPostingInvoice(o, d("04-02"), { skonto: true });
  const p2 = await pay(o, inv2.id, 11662, d("04-05"), { applySkonto: true });
  const inv3 = await mkPostingInvoice(o, d("04-10"));
  await cancelInvoice(inv3.id, { orgId: o.orgId, now: d("04-20"), actor: "tester" });
  const storno3 = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv3.id }, select: { id: true } });
  const inv4 = await mkPostingInvoice(o, d("05-03"));
  const p4 = await pay(o, inv4.id, 5000, d("05-10"));
  const inv5 = await mkPostingInvoice(o, d("05-04"));
  const p5 = await pay(o, inv5.id, inv5.grossCents, d("05-06"));
  const rev5 = await reversePayment(p5.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: d("05-08") });
  return {
    inv0: inv0.id, p0: p0.recorded.id, invPre: invPre.id, pPre: pPre.recorded.id, inv1: inv1.id, p1: p1.recorded.id,
    inv2: inv2.id, p2: p2.recorded.id, sk2: p2.skontoPayment!.id, inv3: inv3.id, storno3: storno3.id,
    inv4: inv4.id, p4: p4.recorded.id, inv5: inv5.id, p5: p5.recorded.id, rev5: rev5.reversal.id,
  };
}

async function bestandOrg(name: string): Promise<{ o: PostingTestOrg; b: Bestand }> {
  const o = await mkPostingOrg({ year: 2429, enabled: false, start: START, name });
  const b = await buildBestand(o);
  expect(await dbInternal.postingTask.count({ where: { orgId: o.orgId } })).toBe(0);
  await enable(o.orgId, d("06-01"));
  return { o, b };
}

const lineSum = async (orgId: string, side: "D" | "C", where: { accountNumber?: number; customerId?: string } = {}) =>
  (await dbInternal.journalLine.aggregate({ where: { orgId, side, ...where }, _sum: { amountCents: true } }))._sum.amountCents ?? 0;

/**
 * Vergleichbarer Inhalt je Herkunft ueber Firmen hinweg: kanonischer Journalinhalt, in dem Firmen-, Kunden-, Konto-,
 * Beleg-, Zahlungs- und Buchungs-Ids sowie Belegnummern durch Positionslabels ersetzt sind.
 */
async function fingerprints(orgId: string, customerId: string): Promise<Record<string, string>> {
  const invoices = await dbInternal.invoice.findMany({ where: { orgId }, select: { id: true, number: true }, orderBy: [{ issueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
  const payments = await dbInternal.payment.findMany({
    where: { invoice: { orgId } },
    select: { id: true },
    orderBy: [{ paidAt: "asc" }, { isSkonto: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId }, select: { id: true, number: true } });
  const entries = await dbInternal.journalEntry.findMany({
    where: { orgId },
    select: { ...JOURNAL_CONTENT_HEAD_SELECT, id: true, lines: { select: JOURNAL_CONTENT_LINE_SELECT, orderBy: { lineNo: "asc" } } },
    orderBy: [{ fiscalYear: "asc" }, { seq: "asc" }],
  });
  const labels = new Map<string, string>([[orgId, "ORG"], [customerId, "CUST"]]);
  invoices.forEach((inv, i) => {
    labels.set(inv.id, `I${i}`);
    if (inv.number) labels.set(inv.number, `N${i}`);
  });
  payments.forEach((p, i) => labels.set(p.id, `P${i}`));
  for (const a of accounts) labels.set(a.id, `L${a.number}`);
  for (const e of entries) labels.set(e.id, `E:${e.origin}:${labels.get(e.originId ?? "") ?? "-"}`);
  const ordered = [...labels.entries()].sort((a, b) => b[0].length - a[0].length);
  const out: Record<string, string> = {};
  for (const e of entries) {
    // Erfassungszeit ist echte Systemzeit (Teil des Inhalts), fuer den Vergleich zweier Firmen ohne Bedeutung.
    let content = journalContent({ ...e, createdAt: new Date(0) }, e.lines);
    for (const [from, to] of ordered) content = content.split(from).join(to);
    out[`${e.origin}:${labels.get(e.originId ?? "") ?? "-"}`] = createHash("sha256").update(content).digest("hex");
  }
  return out;
}

describe("Bestandsaufbau", () => {
  it("Vorkasse vor dem Beginn auf eine Rechnung danach wird bei Ist zum Klärfall, bei Soll übergangen", async () => {
    for (const [taxation, expected] of [["IST", { status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" }], ["SOLL", { status: "SKIPPED", reasonCode: "BEFORE_START" }]] as const) {
      const o = await mkPostingOrg({ year: 2429, taxation, enabled: false, start: START, name: `Vorkasse ${taxation} GmbH` });
      const inv = await mkPostingInvoice(o, d("03-05"));
      const p = await pay(o, inv.id, inv.grossCents, d("02-20"));
      await enable(o.orgId, d("06-01"));
      await runAccountingBackfill(o.orgId, { now: RUN });
      expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id), taxation).toMatchObject(expected);
    }
  }, 60_000);

  it("bucht genau die Herkuenfte ab Beginn; Zahlung auf Altbeleg PRE_START_INVOICE; zweiter Lauf bucht nichts; D = C; Forderungen = offene Posten", async () => {
    const { o, b } = await bestandOrg("Bestand Eins GmbH");
    const res = await runAccountingBackfill(o.orgId, { now: RUN });
    expect(res).toEqual({ enqueued: 13, posted: 11, blocked: 1, skipped: 1, remaining: 0 });

    const tasks = await tasksOf(o.orgId);
    expect(tasks.every((t) => t.createdBy === "backfill")).toBe(true);
    const ids = new Set(tasks.map((t) => t.originId));
    for (const before of [b.inv0, b.p0, b.invPre]) expect(ids.has(before)).toBe(false);
    for (const id of [b.inv0, b.invPre]) expect(await entriesFor(o.orgId, "INVOICE", id)).toHaveLength(0);
    expect(await entriesFor(o.orgId, "PAYMENT", b.p0)).toHaveLength(0);
    expect(await taskFor(o.orgId, "PAYMENT", b.pPre)).toMatchObject({ status: "BLOCKED", reasonCode: "PRE_START_INVOICE" });
    expect(await taskFor(o.orgId, "PAYMENT", b.sk2)).toMatchObject({ status: "SKIPPED", reasonCode: "FOLDED_SKONTO" });
    for (const id of [b.inv1, b.inv2, b.inv3, b.storno3, b.inv4, b.inv5]) expect(await taskFor(o.orgId, "INVOICE", id)).toMatchObject({ status: "POSTED" });
    for (const id of [b.p1, b.p2, b.p4, b.p5, b.rev5]) expect(await taskFor(o.orgId, "PAYMENT", id)).toMatchObject({ status: "POSTED" });

    const entries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId }, select: { actor: true, bookingDate: true, fiscalYear: true, createdAt: true } });
    expect(entries).toHaveLength(11);
    // Erfassungszeitpunkt = echte Systemzeit, nicht das fachliche `now` (2429).
    for (const e of entries) expect(Math.abs(e.createdAt.getTime() - Date.now())).toBeLessThan(120_000);
    expect(entries.every((e) => e.actor === "backfill" && e.fiscalYear === 2429)).toBe(true);
    expect(Math.min(...entries.map((e) => e.bookingDate.getTime()))).toBeGreaterThanOrEqual(new Date("2429-02-28T23:00:00.000Z").getTime());
    const [inv1Entry] = await entriesFor(o.orgId, "INVOICE", b.inv1);
    expect(inv1Entry.bookingDate.toISOString()).toBe("2429-03-04T23:00:00.000Z");

    // Soll = Haben ueber das ganze Journal; Forderungen je Kunde = offene Posten der Belege ab Beginn (EUR).
    expect(await lineSum(o.orgId, "D")).toBe(await lineSum(o.orgId, "C"));
    const receivables = (await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, systemKey: "RECEIVABLES" }, select: { number: true } })).number;
    const saldo = (await lineSum(o.orgId, "D", { accountNumber: receivables, customerId: o.customerId })) - (await lineSum(o.orgId, "C", { accountNumber: receivables, customerId: o.customerId }));
    const open = await dbInternal.invoice.findMany({
      where: { orgId: o.orgId, type: "INVOICE", status: { not: "CANCELLED" }, currency: "EUR", issueDate: { gte: new Date("2429-02-28T23:00:00.000Z") } },
      select: { grossTotalCents: true, paidAmountCents: true },
    });
    const openCents = open.reduce((s, r) => s + r.grossTotalCents - r.paidAmountCents, 0);
    expect(openCents).toBe(6900 + 11900);
    expect(saldo).toBe(openCents);
    expect((await verifyOrgChain(o.orgId, "API")).valid).toBe(true);

    const before = await journalCount(o.orgId);
    expect(await runAccountingBackfill(o.orgId, { now: RUN })).toEqual({ enqueued: 0, posted: 0, blocked: 0, skipped: 0, remaining: 0 });
    expect(await journalCount(o.orgId)).toBe(before);
  }, 120_000);

  it("Abbruch per limit nach 3 Aufgaben + zweiter Aufruf ergibt je Herkunft denselben Inhalt wie ein Durchlauf", async () => {
    const a = await bestandOrg("Bestand Abbruch GmbH");
    const b = await bestandOrg("Bestand Durchlauf GmbH");
    const first = await runAccountingBackfill(a.o.orgId, { now: RUN, limit: 3 });
    expect(first.enqueued).toBe(13);
    expect(first.posted + first.blocked + first.skipped).toBe(3);
    expect(first.remaining).toBe(10);
    const second = await runAccountingBackfill(a.o.orgId, { now: RUN });
    expect(second).toMatchObject({ enqueued: 0, remaining: 0 });
    expect(first.posted + second.posted).toBe(11);
    await runAccountingBackfill(b.o.orgId, { now: RUN });

    const fa = await fingerprints(a.o.orgId, a.o.customerId);
    const fb = await fingerprints(b.o.orgId, b.o.customerId);
    expect(Object.keys(fa)).toHaveLength(11);
    expect(fa).toEqual(fb);
  }, 120_000);

  it("Vorbedingungen: ohne Einrichtung, ausgeschaltet, Zuordnung unbestaetigt, Jahr ohne Versteuerung -> BACKFILL_PRECONDITION mit Liste; nach Behebung laeuft er", async () => {
    const bare = await dbInternal.organization.create({ data: { legalName: "Ohne Einrichtung GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    const e1 = await runAccountingBackfill(bare.id, { now: RUN }).then(() => null, (x: unknown) => x);
    expect(e1).toBeInstanceOf(AccountingError);
    expect((e1 as AccountingError).code).toBe("BACKFILL_PRECONDITION");
    expect((e1 as AccountingError).details).toEqual(expect.arrayContaining(["NOT_SET_UP", "NOT_ENABLED"]));

    const off = await mkPostingOrg({ year: 2429, enabled: false, start: START, name: "Bestand Aus GmbH" });
    await mkPostingInvoice(off, d("03-05"));
    const e2 = await runAccountingBackfill(off.orgId, { now: RUN }).then(() => null, (x: unknown) => x);
    expect((e2 as AccountingError).details).toEqual(["NOT_ENABLED", "MAPPING_UNCONFIRMED"]);
    expect(await dbInternal.postingTask.count({ where: { orgId: off.orgId } })).toBe(0);

    const { o } = await bestandOrg("Bestand Jahr GmbH");
    // Zuordnung nach dem Einschalten geaendert, nicht neu bestaetigt -> feste Kennung statt blockierter Aufgaben.
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8409, false);
    const e4 = await runAccountingBackfill(o.orgId, { now: RUN }).then(() => null, (x: unknown) => x);
    expect((e4 as AccountingError).details).toEqual(["MAPPING_UNCONFIRMED"]);
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8400, true);
    const later = new Date("2430-01-10T10:00:00.000Z");
    const e3 = await runAccountingBackfill(o.orgId, { now: later }).then(() => null, (x: unknown) => x);
    expect((e3 as AccountingError).code).toBe("BACKFILL_PRECONDITION");
    expect((e3 as AccountingError).details).toEqual(["FISCAL_YEAR_MISSING:2430"]);
    expect(await dbInternal.postingTask.count({ where: { orgId: o.orgId } })).toBe(0);

    await createFiscalYear(o.orgId, { year: 2430, taxation: "SOLL", completeness: "COMPLETE" }, "test", { now: later });
    expect(await runAccountingBackfill(o.orgId, { now: later })).toMatchObject({ enqueued: 13, posted: 11, remaining: 0 });
  }, 120_000);

  it("ungueltige Optionen -> VALIDATION", async () => {
    await expect(runAccountingBackfill("", {})).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(runAccountingBackfill("x", { limit: 0 })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("Wartende Aufgaben", () => {
  it("Ist: Rechnungsbuchung setzt wartende Zahlung, Gutschrift und Gegenbuchung sofort auf PENDING", async () => {
    const o = await mkPostingOrg({ year: 2429, name: "Warten GmbH", taxation: "IST" });
    const inv = await mkPostingInvoice(o, d("03-02"));
    const p = await pay(o, inv.id, 5000, d("03-05"));
    const rev = await reversePayment(p.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: d("03-06") });
    const other = await mkPostingInvoice(o, d("03-02"));
    await cancelInvoice(other.id, { orgId: o.orgId, now: d("03-03"), actor: "tester" });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: other.id }, select: { id: true } });
    const task = async (origin: "INVOICE" | "PAYMENT", id: string) => (await taskFor(o.orgId, origin, id))!;

    // Zahlung vor ihrer Rechnung -> DEPENDENCY; Rechnung gebucht -> Zahlung PENDING ohne Grund.
    await processPostingTask(o.orgId, (await task("PAYMENT", p.recorded.id)).id, { now: RUN });
    expect(await task("PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    await processPostingTask(o.orgId, (await task("INVOICE", inv.id)).id, { now: RUN });
    expect(await task("PAYMENT", p.recorded.id)).toMatchObject({ status: "PENDING", reasonCode: null, reasonText: null });

    // Gegenbuchung vor der Originalzahlung -> DEPENDENCY; Zahlung gebucht -> Gegenbuchung PENDING.
    await processPostingTask(o.orgId, (await task("PAYMENT", rev.reversal.id)).id, { now: RUN });
    expect(await task("PAYMENT", rev.reversal.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    await processPostingTask(o.orgId, (await task("PAYMENT", p.recorded.id)).id, { now: RUN });
    expect(await task("PAYMENT", rev.reversal.id)).toMatchObject({ status: "PENDING", reasonCode: null });

    // Storno vor dem Original -> DEPENDENCY; Original gebucht -> Storno PENDING.
    await processPostingTask(o.orgId, (await task("INVOICE", storno.id)).id, { now: RUN });
    expect(await task("INVOICE", storno.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    await processPostingTask(o.orgId, (await task("INVOICE", other.id)).id, { now: RUN });
    expect(await task("INVOICE", storno.id)).toMatchObject({ status: "PENDING", reasonCode: null });

    const r = await runPostingTasks({ orgId: o.orgId, now: RUN });
    expect(r).toMatchObject({ remaining: 0, blockedOpen: 0 });
    expect((await tasksOf(o.orgId)).every((t) => t.status === "POSTED")).toBe(true);
  }, 60_000);
});

describe("Altexport (A5)", () => {
  it("Beleg im Altexport -> LEGACY mit Export-Id (auch Skonto-Gegenbuchung); Altexport nach Buchung -> Markierung ergaenzt; nicht exportierte Monate bleiben frei", async () => {
    const y = 2088;
    const o = await mkPostingOrg({ year: y, enabled: false, start: `${y}-03-01`, name: "Altexport GmbH" });
    await saveDatevSettings(o.orgId, { consultantNumber: 1001, clientNumber: 1, exportPayments: true }, "test");
    await confirmDatevMapping(o.orgId, "Zuordnung geprüft", "test");

    const a = await mkPostingInvoice(o, d("03-02", y), { skonto: true });
    const pa = await pay(o, a.id, 11662, d("03-05", y), { applySkonto: true });
    const r1 = await reversePayment(pa.recorded.id, { amountCents: 5000, reason: "Teil-Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: d("03-09", y) });
    const r2 = await reversePayment(pa.recorded.id, { reason: "Rest-Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: d("03-09", y) });
    expect(r2.skontoReversal).toBeTruthy();
    const b = await mkPostingInvoice(o, d("03-03", y));
    const pb = await pay(o, b.id, b.grossCents, d("03-06", y));

    const x1 = await runDatevExport(o.orgId, { mode: "PERIOD", from: `${y}-03`, to: `${y}-03` }, "tester", d("04-02", y));
    const items1 = await dbInternal.datevExportItem.findMany({ where: { exportId: x1.id }, select: { itemKey: true, status: true } });
    for (const id of [pa.recorded.id, pa.skontoPayment!.id, r1.reversal.id, r2.reversal.id, r2.skontoReversal!.id, pb.recorded.id]) {
      expect(items1).toContainEqual({ itemKey: `pay:${id}`, status: "EXPORTED" });
    }

    await enable(o.orgId, d("04-03", y), true);
    const res = await runAccountingBackfill(o.orgId, { now: d("04-10", y) });
    expect(res).toMatchObject({ enqueued: 8, posted: 6, skipped: 2, blocked: 0, remaining: 0 });
    const entries = await dbInternal.journalEntry.findMany({
      where: { orgId: o.orgId },
      select: { id: true, origin: true, originId: true, exportItems: { select: { kind: true, datevExportId: true } } },
    });
    expect(entries).toHaveLength(6);
    for (const e of entries) expect(e.exportItems).toEqual([{ kind: "LEGACY", datevExportId: x1.id }]);
    // Skonto-Gegenbuchung: im Journal in der vollstaendig aufhebenden Gegenbuchung, ebenfalls uebergeben.
    const [r2Entry] = await entriesFor(o.orgId, "PAYMENT", r2.reversal.id);
    expect(r2Entry.lines.some((l) => l.amountCents === 200)).toBe(true);
    expect(entries.find((e) => e.id === r2Entry.id)?.exportItems).toHaveLength(1);

    // Neue Vorgaenge nach dem Einschalten: gebucht, aber noch nicht uebergeben.
    const c = await mkPostingInvoice(o, d("04-05", y));
    const pc = await pay(o, c.id, c.grossCents, d("04-08", y));
    const dd = await mkPostingInvoice(o, d("05-03", y));
    await runPostingTasks({ orgId: o.orgId, now: d("05-04", y) });
    const fresh = async () => [
      ...(await entriesFor(o.orgId, "INVOICE", c.id)),
      ...(await entriesFor(o.orgId, "PAYMENT", pc.recorded.id)),
    ];
    expect(await fresh()).toHaveLength(2);
    expect(await dbInternal.journalExportItem.count({ where: { journalEntryId: { in: (await fresh()).map((e) => e.id) } } })).toBe(0);

    // Altexport nach der Buchung: Markierung ergaenzt, nur fuer diesen Monat.
    const x2 = await oldExport(o.orgId, `${y}-04`, d("05-05", y));
    for (const e of await fresh()) {
      expect(await dbInternal.journalExportItem.findMany({ where: { journalEntryId: e.id }, select: { kind: true, datevExportId: true } })).toEqual([{ kind: "LEGACY", datevExportId: x2.id }]);
    }
    const [dEntry] = await entriesFor(o.orgId, "INVOICE", dd.id);
    expect(await dbInternal.journalExportItem.count({ where: { journalEntryId: dEntry.id } })).toBe(0);
    expect(await dbInternal.journalExportItem.count({ where: { orgId: o.orgId, datevExportId: x2.id } })).toBe(2);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "DATEV_EXPORT", entityId: x2.id }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ journalLegacy: 2 });

    // Erneutes Buchen derselben Herkunft (vorhandene Buchung) legt keinen zweiten Vermerk an.
    const before = await dbInternal.journalExportItem.count({ where: { orgId: o.orgId } });
    await runAccountingBackfill(o.orgId, { now: d("05-06", y) });
    expect(await dbInternal.journalExportItem.count({ where: { orgId: o.orgId } })).toBe(before);
    expect((await verifyOrgChain(o.orgId, "API")).valid).toBe(true);
  }, 120_000);

  it("MANUAL-Posten des Altexports gelten als uebergeben: Handbuchung im Journal -> LEGACY (beim Buchen und beim spaeteren Export)", async () => {
    const y = 2087;
    const o = await mkPostingOrg({ year: y, enabled: false, start: `${y}-03-01`, name: "Altexport Hand GmbH" });
    await saveDatevSettings(o.orgId, { consultantNumber: 1001, clientNumber: 1, exportPayments: true }, "test");
    await confirmDatevMapping(o.orgId, "Zuordnung geprüft", "test");
    for (const month of ["03", "04"]) {
      await upsertManualRate(exchangeRateUpsertSchema.parse({ source: "MONTHLY", currency: "USD", rateDate: `${y}-${month}-01`, rate: "1,2" }), "test", o.orgId);
    }
    const usdInvoice = async (issue: Date) => {
      const draft = await createDraftInvoice(o.orgId, { ...invoiceInput(o, issue, { netCents: 12000 }), currency: "USD" }, { now: issue });
      const fin = await finalizeInvoice(draft.id, { now: issue, actor: "tester" });
      return { id: fin.id, grossCents: fin.grossTotalCents };
    };
    // Handbuchung einer USD-Zahlung (wie spaeter „Buchungen klären“): Geldkonto an Forderungen, gleicht die Rechnungsbuchung aus.
    const handBook = async (paymentId: string, invoiceId: string, paidAt: Date) => {
      const [invEntry] = await entriesFor(o.orgId, "INVOICE", invoiceId);
      const receivable = invEntry.lines.find((l) => l.side === "D")!;
      const money = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, kind: "MONEY", archived: false }, select: { number: true }, orderBy: { number: "asc" } });
      await dbInternal.$transaction((tx) =>
        writeJournalEntryWithinTx(tx, o.orgId, {
          origin: "PAYMENT", originId: paymentId, documentDate: berlinDay(paidAt), bookingDate: berlinDay(paidAt), text: "Zahlungseingang USD von Hand",
          lines: [
            { accountNumber: money.number, side: "D", amountCents: receivable.amountCents },
            { accountNumber: receivable.accountNumber, side: "C", amountCents: receivable.amountCents, settlesEntryId: invEntry.id, customerId: o.customerId },
          ],
        }, { actor: "tester", now: paidAt }),
      );
    };
    const legacyOf = async (origin: string, originId: string) => {
      const [e] = await entriesFor(o.orgId, origin, originId);
      return dbInternal.journalExportItem.findMany({ where: { journalEntryId: e.id }, select: { kind: true, datevExportId: true } });
    };

    const u = await usdInvoice(d("03-04", y));
    const pu = await pay(o, u.id, u.grossCents, d("03-07", y));
    const x1 = await runDatevExport(o.orgId, { mode: "PERIOD", from: `${y}-03`, to: `${y}-03` }, "tester", d("04-02", y));
    const items1 = await dbInternal.datevExportItem.findMany({ where: { exportId: x1.id }, select: { itemKey: true, status: true } });
    expect(items1).toContainEqual({ itemKey: `doc:${u.id}`, status: "EXPORTED" });
    expect(items1).toContainEqual({ itemKey: `pay:${pu.recorded.id}`, status: "MANUAL" });

    await enable(o.orgId, d("04-03", y), true);
    await runAccountingBackfill(o.orgId, { now: d("04-10", y) });
    expect(await legacyOf("INVOICE", u.id)).toEqual([{ kind: "LEGACY", datevExportId: x1.id }]);
    expect(await taskFor(o.orgId, "PAYMENT", pu.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" });

    // Lauf-Richtung: Handbuchung vorhanden -> Aufgabe POSTED, Vermerk auf den Altexport (MANUAL-Posten).
    await handBook(pu.recorded.id, u.id, d("03-07", y));
    await processPostingTask(o.orgId, (await taskFor(o.orgId, "PAYMENT", pu.recorded.id))!.id, { now: d("04-11", y) });
    expect(await taskFor(o.orgId, "PAYMENT", pu.recorded.id)).toMatchObject({ status: "POSTED" });
    expect(await legacyOf("PAYMENT", pu.recorded.id)).toEqual([{ kind: "LEGACY", datevExportId: x1.id }]);

    // Export-Richtung: Handbuchung vor dem Altexport des Monats -> MANUAL-Posten markiert sie nachtraeglich.
    const v = await usdInvoice(d("04-04", y));
    const pv = await pay(o, v.id, v.grossCents, d("04-06", y));
    await runPostingTasks({ orgId: o.orgId, now: d("04-20", y) });
    await handBook(pv.recorded.id, v.id, d("04-06", y));
    expect(await legacyOf("PAYMENT", pv.recorded.id)).toEqual([]);
    const x2 = await oldExport(o.orgId, `${y}-04`, d("05-05", y));
    expect(await dbInternal.datevExportItem.findFirst({ where: { exportId: x2.id, itemKey: `pay:${pv.recorded.id}` }, select: { status: true } })).toEqual({ status: "MANUAL" });
    expect(await legacyOf("INVOICE", v.id)).toEqual([{ kind: "LEGACY", datevExportId: x2.id }]);
    expect(await legacyOf("PAYMENT", pv.recorded.id)).toEqual([{ kind: "LEGACY", datevExportId: x2.id }]);
    expect((await verifyOrgChain(o.orgId, "API")).valid).toBe(true);
  }, 120_000);
});
