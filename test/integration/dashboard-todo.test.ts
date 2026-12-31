/**
 * "Als Nächstes" auf der Startseite: nur Punkte mit Handlungsbedarf, Zahlen je Firma, mit und ohne Buchhaltung,
 * Umsatzsteuer mit Frist, Kasse nur wenn benutzt. Testjahr 2493.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { countCash } from "@/domain/accounting/cash/count";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { dashboardTodo, type TodoItem } from "@/domain/dashboard/todo";
import { mkIncoming } from "../helpers/accounting-incoming";
import { cashBookOf, cashEntry, dayOf, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx } from "../helpers/bank-accounting";
import { mkPostingInvoice } from "../helpers/posting-fixtures";

const Y = 2493;
const NOW = new Date(`${Y}-05-05T09:00:00.000Z`);

const counts = (items: readonly TodoItem[]) => Object.fromEntries(items.map((i) => [i.key, i.count]));

let on: ReportTestOrg;
let off: ReportTestOrg;
let empty: ReportTestOrg;

/** Gleicher Bestand fuer beide Firmen. */
async function fill(o: ReportTestOrg) {
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-04-10`), grossCents: 11_900 });
  const undated = await mkIncoming(o.orgId, { issueDate: null, grossCents: null });
  await dbInternal.incomingInvoice.update({ where: { id: undated }, data: { receivedAt: dayOf(`${Y}-04-20`) }, select: { id: true } });
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-04-11`), grossCents: 100, status: "REJECTED" });
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-04-11`), grossCents: 100, docType: "OTHER" });
  await mkAccountingTx(o, { day: `${Y}-04-12`, direction: "CRDT", amountCents: 5_000 });
  await mkAccountingTx(o, { day: `${Y}-04-12`, direction: "DBIT", amountCents: 6_000 });
  await mkAccountingTx(o, { day: `${Y}-04-12`, direction: "DBIT", amountCents: 7_000, status: "IGNORED" });
  await mkPostingInvoice(o, new Date(`${Y}-02-01T10:00:00.000Z`));
}

beforeAll(async () => {
  on = await mkReportOrg({ year: Y, now: NOW, name: "Aufgaben Ein" });
  off = await mkReportOrg({ year: Y, now: NOW, name: "Aufgaben Aus" });
  empty = await mkReportOrg({ year: Y, now: NOW, name: "Aufgaben Leer" });
  await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { id: true } });
  await setFiscalYearVat(empty.orgId, Y, { vatPeriod: "NONE", permanentExtension: false }, "tester", { now: NOW });
  await fill(on);
  await fill(off);
}, 240_000);

describe("dashboardTodo", () => {
  it("ohne offene Punkte leer, auch wenn andere Firmen welche haben", async () => {
    expect(await dashboardTodo(empty.orgId, NOW)).toEqual([]);
  });

  it("mit Buchhaltung: Belege buchen, alle offenen Umsätze, überfällige Rechnung, Umsatzsteuer zuerst", async () => {
    const items = await dashboardTodo(on.orgId, NOW);
    expect(counts(items)).toEqual({ VAT_RETURN: 1, RECEIPTS_BOOK: 2, PAYMENTS: 2, INVOICES_OVERDUE: 1 });
    expect(items[0]).toMatchObject({ key: "VAT_RETURN", vat: { kind: "USTVA", year: Y, period: "Q1", overdue: true } });
  });

  it("ohne Buchhaltung: nur prüfen statt buchen, nur Zahlungseingänge, keine Umsatzsteuer", async () => {
    expect(counts(await dashboardTodo(off.orgId, NOW))).toEqual({ RECEIPTS_CHECK: 2, PAYMENTS: 1, INVOICES_OVERDUE: 1 });
  });

  it("ferne Frist steht am Ende, nahe Frist oben", async () => {
    // Q2 mit Dauerfristverlängerung: fällig am 10.08.
    const o = await mkReportOrg({ year: Y, now: NOW, name: "Aufgaben Frist", start: `${Y}-04-01` });
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "QUARTER", permanentExtension: true }, "tester", { now: NOW });
    await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-05-10`), grossCents: 11_900 });
    await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-03-10`), grossCents: 11_900 }); // vor Beginn der Buchführung
    expect((await dashboardTodo(o.orgId, new Date(`${Y}-07-20T09:00:00.000Z`))).map((i) => [i.key, i.count])).toEqual([
      ["RECEIPTS_BOOK", 1],
      ["VAT_RETURN", 1],
    ]);
    expect((await dashboardTodo(o.orgId, new Date(`${Y}-08-01T09:00:00.000Z`))).map((i) => i.key)).toEqual(["VAT_RETURN", "RECEIPTS_BOOK"]);
  });

  it("Kasse: unbenutzt nie, benutzt erst nach mehr als einem Tag ohne Eintrag, Kassensturz genügt, still nach 30 Tagen", async () => {
    const o = await mkReportOrg({ year: Y, now: NOW, name: "Aufgaben Kasse" });
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "NONE", permanentExtension: false }, "tester", { now: NOW });
    const at = (day: string) => dashboardTodo(o.orgId, new Date(`${day}T09:00:00.000Z`));
    const cashBookId = await cashBookOf(o);
    expect(await at(`${Y}-05-05`)).toEqual([]);
    await cashEntry(o, cashBookId, `${Y}-05-02`, "IN", 10_000, "PRIVATEINLAGE");
    expect(await at(`${Y}-05-03`)).toEqual([]);
    expect(await at(`${Y}-05-05`)).toEqual([{ key: "CASH", count: 1, cash: { id: cashBookId, name: "Ladenkasse", balanceCents: 10_000, lastEntryDay: `${Y}-05-02` } }]);
    expect(await at(`${Y}-06-20`)).toEqual([]);
    await countCash(o.orgId, { cashBookId, date: `${Y}-05-04`, countedCents: 10_000, idempotencyKey: `zaehlung-${randomUUID()}` }, "tester", { now: new Date(`${Y}-05-05T08:00:00.000Z`) });
    expect(await at(`${Y}-05-05`)).toEqual([]);
  });
});
