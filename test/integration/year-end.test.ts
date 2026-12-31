/**
 * Checkliste zum Jahreswechsel: Punkte aus den Daten bis Jahresende, mit und ohne Buchhaltung, Haken von Hand je Jahr und Firma.
 * Testjahr 2598.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { countCash } from "@/domain/accounting/cash/count";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { previewDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { createFiscalYear, setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { defaultYearEndYear, setYearEndCheck, yearEndChecklist, type YearEndItem, type YearEndKey } from "@/domain/year-end/checklist";
import { YEAR_END_SECTIONS, yearEndText } from "@/components/year-end/year-end-text";
import { dbInternal } from "@/lib/db";
import { accountId } from "../helpers/accounting-asset";
import { mkIncoming } from "../helpers/accounting-incoming";
import { cashBookOf, cashEntry, dayOf, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx } from "../helpers/bank-accounting";
import { mkPostingInvoice } from "../helpers/posting-fixtures";

const Y = 2598;
/** Im Januar danach. */
const NOW = new Date(`${Y + 1}-01-20T09:00:00.000Z`);
const DURING = new Date(`${Y}-11-20T09:00:00.000Z`);
const id = () => `je-${randomUUID()}`;

const byKey = async (orgId: string, now = NOW, year = Y) => {
  const list = await yearEndChecklist(orgId, year, now);
  return { list, of: (k: YearEndKey): YearEndItem | undefined => list.items.find((i) => i.key === k) };
};
const vat = (o: ReportTestOrg, year: number, vatPeriod: "MONTH" | "QUARTER" | "NONE", permanentExtension: boolean) => setFiscalYearVat(o.orgId, year, { vatPeriod, permanentExtension }, "tester", { now: NOW });

let on: ReportTestOrg;
let off: ReportTestOrg;
let empty: ReportTestOrg;

async function fill(o: ReportTestOrg) {
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-12-30`), grossCents: 11_900 });
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y + 1}-01-02`), grossCents: 11_900 });
  await mkAccountingTx(o, { day: `${Y}-12-31`, direction: "CRDT", amountCents: 5_000 });
  await mkAccountingTx(o, { day: `${Y}-12-31`, direction: "DBIT", amountCents: 6_000 });
  await mkAccountingTx(o, { day: `${Y + 1}-01-01`, direction: "DBIT", amountCents: 7_000 });
  await mkPostingInvoice(o, new Date(`${Y}-11-01T10:00:00.000Z`));
}

beforeAll(async () => {
  on = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Ein" });
  off = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Aus" });
  empty = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Jahreswechsel Leer" });
  await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { id: true } });
  await fill(on);
  await fill(off);
}, 240_000);
afterEach(() => vi.unstubAllEnvs());

describe("Punkte aus den Daten", () => {
  it("mit Buchhaltung: zählt nur bis zum 31.12.", async () => {
    const { list, of } = await byKey(on.orgId);
    expect(list).toMatchObject({ year: Y, accounting: true, accountingFrom: null, yearOver: true });
    expect(of("DRAFTS")).toMatchObject({ state: "DONE", count: 0 });
    expect(of("OVERDUE")).toMatchObject({ state: "OPEN", count: 1 });
    expect(of("RECEIPTS")).toMatchObject({ state: "OPEN", count: 1 });
    expect(of("SUPPLIERS_UNPAID")).toMatchObject({ state: "DONE", count: 0 }); // ungebucht zählt schon bei den Belegen
    expect(of("PAYMENTS")).toMatchObject({ state: "OPEN", count: 2 });
    expect(of("NEW_YEAR")).toMatchObject({ state: "OPEN" });
    expect(of("EXTENSION")).toMatchObject({ state: "OPEN", detail: "NEXT_YEAR_MISSING" });
    expect(of("CASH")).toBeUndefined();
    expect(of("STOCK")).toBeUndefined();
    expect(of("DEPRECIATION")).toMatchObject({ state: "DONE", count: 0 });
    expect(of("VAT_RETURNS")?.state).toBe("OPEN");
    expect(list.done).toBe(list.items.filter((i) => i.state === "DONE").length);
  });

  it("ohne Buchhaltung: keine Buchhaltungspunkte, Belege prüfen, nur Zahlungseingänge", async () => {
    const { list, of } = await byKey(off.orgId);
    expect(list).toMatchObject({ accounting: false, accountingFrom: null });
    expect(list.items.map((i) => i.key)).toEqual(["DRAFTS", "OVERDUE", "PRICES", "RECEIPTS", "SUPPLIERS_UNPAID", "PAYMENTS", "TAX_RETURNS", "BACKUP", "ARCHIVE_EXPORT"]);
    expect(of("RECEIPTS")?.count).toBe(1);
    expect(of("SUPPLIERS_UNPAID")?.count).toBe(1);
    expect(of("PAYMENTS")?.count).toBe(1);
  });

  it("leere Firma: alles, was sich prüfen lässt, ist erledigt; andere Firmen zählen nicht mit", async () => {
    await vat(empty, Y, "NONE", false);
    await vat(empty, Y + 1, "NONE", false);
    const { list } = await byKey(empty.orgId);
    expect(list.items.filter((i) => i.state !== "DONE").map((i) => i.key)).toEqual(["PRICES", "TRAVEL", "WITHDRAWAL", "TAX_RETURNS", "BACKUP", "ARCHIVE_EXPORT"]);
    expect(list.items.map((i) => i.key)).not.toContain("VAT_RETURNS");
    expect(list.items.map((i) => i.key)).not.toContain("EXTENSION");
  });

  it("alter Entwurf offen, Entwurf im neuen Jahr nicht", async () => {
    const o = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Entwurf" });
    const draft = (iso: string) => dbInternal.invoice.create({ data: { orgId: o.orgId, customerId: o.customerId, status: "DRAFT", issueDate: dayOf(iso), dueDate: dayOf(iso), netTotalCents: 0, taxTotalCents: 0, grossTotalCents: 0 } as never });
    await draft(`${Y}-12-31`);
    await draft(`${Y + 1}-01-01`);
    expect((await byKey(o.orgId)).of("DRAFTS")).toMatchObject({ state: "OPEN", count: 1 });
  });

  it("offene Entwürfe von Einnahmen: bis Jahresende, ohne Datum zählt der Eingang, sonst kein Punkt", async () => {
    const o = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Einnahmen" });
    const income = (status: string, issueDate: string | null, createdAt: string, orgId = o.orgId) =>
      dbInternal.externalIncome.create({ data: { orgId, kind: "INVOICE", status, channel: "UPLOAD", createdBy: "tester", issueDate: issueDate ? dayOf(issueDate) : null, createdAt: dayOf(createdAt) }, select: { id: true } });
    await income("DRAFT", `${Y}-12-31`, `${Y}-12-31`, off.orgId);
    expect((await byKey(o.orgId)).of("INCOME_DRAFTS")).toBeUndefined();
    await income("CONFIRMED", `${Y}-05-01`, `${Y}-05-01`);
    expect((await byKey(o.orgId)).of("INCOME_DRAFTS")).toMatchObject({ state: "DONE", count: 0 });
    await income("DRAFT", `${Y}-12-31`, `${Y + 1}-01-05`); // Rechnung aus dem alten Jahr, erst im Januar hochgeladen
    await income("DRAFT", null, `${Y}-12-20`);
    await income("DRAFT", `${Y + 1}-01-02`, `${Y}-12-30`);
    await income("DRAFT", null, `${Y + 1}-01-02`);
    await income("DISCARDED", `${Y}-06-01`, `${Y}-06-01`);
    const { of } = await byKey(o.orgId);
    expect(of("INCOME_DRAFTS")).toMatchObject({ state: "OPEN", count: 2 });
    expect(yearEndText(of("INCOME_DRAFTS")!, Y, true)).toMatchObject({ href: "/einnahmen?status=draft", text: "2 Einnahmen sind noch ein Entwurf und zählen nicht mit. Sieh die Angaben an und buch sie." });
    expect(yearEndText({ ...of("INCOME_DRAFTS")!, count: 1 }, Y, false).text).toBe("1 Einnahme ist noch ein Entwurf und zählt nicht mit. Sieh die Angaben an und übernimm sie.");
  });

  it("von Hand erfasster Beleg aus dem Dezember, der im Januar kam, zählt noch zum alten Jahr", async () => {
    const o = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Spät" });
    const late = async (issueDate: string) => {
      const manualJson = JSON.stringify({ supplierName: "Muster GmbH", number: "1", issueDate, grossCents: 1000, currency: "EUR" });
      const rid = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, manualJson });
      await dbInternal.incomingInvoice.update({ where: { id: rid }, data: { receivedAt: dayOf(`${Y + 1}-01-05`) }, select: { id: true } });
    };
    await late(`${Y}-12-28`);
    await late(`${Y + 1}-01-03`);
    expect((await byKey(o.orgId)).of("RECEIPTS")?.count).toBe(1);
  });

  it("Jahr vor Beginn der Buchhaltung: Hinweis statt Buchhaltungspunkte", async () => {
    const { list, of } = await byKey(on.orgId, NOW, Y - 1);
    expect(list).toMatchObject({ accounting: false, accountingFrom: `${Y}-01-01` });
    expect(of("RECEIPTS")).toBeUndefined();
    expect(of("VAT_RETURNS")).toBeUndefined();
  });
});

describe("Kasse, Wertabgabe, Abschreibung, Umsatzsteuer", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Jahreswechsel Steuer" });
  }, 120_000);

  it("Kasse: vor Silvester später, danach offen, gezählt erledigt", async () => {
    const book = await cashBookOf(o);
    expect((await byKey(o.orgId)).of("CASH")).toBeUndefined();
    await cashEntry(o, book, `${Y}-12-20`, "IN", 10_000, "PRIVATEINLAGE");
    expect((await byKey(o.orgId, DURING)).of("CASH")?.state).toBe("LATER");
    expect((await byKey(o.orgId)).of("CASH")).toMatchObject({ state: "OPEN", count: 1 });
    const count = (date: string) => countCash(o.orgId, { cashBookId: book, date, countedCents: 10_000, idempotencyKey: id() }, "tester", { now: NOW });
    await count(`${Y}-12-10`).catch(() => undefined); // vor der letzten Bewegung zählt nicht
    expect((await byKey(o.orgId)).of("CASH")?.state).toBe("OPEN");
    await count(`${Y + 1}-01-02`);
    expect((await byKey(o.orgId)).of("CASH")).toMatchObject({ state: "DONE", count: 0 });
  });

  it("Zählung erst nach der ersten Bewegung im neuen Jahr reicht nicht", async () => {
    const p = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Jahreswechsel Kasse zu spät" });
    const book = await cashBookOf(p);
    await cashEntry(p, book, `${Y}-12-20`, "IN", 10_000, "PRIVATEINLAGE");
    await cashEntry(p, book, `${Y + 1}-01-03`, "IN", 1_000, "PRIVATEINLAGE");
    await countCash(p.orgId, { cashBookId: book, date: `${Y + 1}-01-04`, countedCents: 11_000, idempotencyKey: id() }, "tester", { now: NOW });
    expect((await byKey(p.orgId)).of("CASH")?.state).toBe("OPEN");
  });

  it("Wertabgabe: gebucht = erledigt", async () => {
    expect((await byKey(o.orgId)).of("WITHDRAWAL")).toMatchObject({ state: "OPEN", count: 0 });
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-12-31`, netCents: 5_000, reason: "Waren privat entnommen", idempotencyKey: id() }, "tester", { now: NOW });
    expect((await byKey(o.orgId)).of("WITHDRAWAL")).toMatchObject({ state: "DONE", count: 1 });
  });

  it("Abschreibung: vor dem 30.12. später, dann offen, nach dem Lauf erledigt", async () => {
    await createFixedAsset(o.orgId, { source: "MANUAL", acquisitionDate: `${Y}-03-15`, costCents: 120_000, ledgerAccountId: await accountId(o.orgId, 420), name: "Gerät Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 24, idempotencyKey: id() }, "tester", { now: NOW });
    expect((await byKey(o.orgId, DURING)).of("DEPRECIATION")).toMatchObject({ state: "LATER", count: 1 });
    expect((await byKey(o.orgId)).of("DEPRECIATION")).toMatchObject({ state: "OPEN", count: 1 });
    const p = await previewDepreciation(o.orgId, Y, { now: NOW });
    await runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: id() }, "tester", { now: NOW });
    expect((await byKey(o.orgId)).of("DEPRECIATION")).toMatchObject({ state: "DONE", count: 0 });
  });

  it("Voranmeldungen und Dauerfristverlängerung", async () => {
    await vat(o, Y, "QUARTER", false);
    await vat(o, Y + 1, "QUARTER", false);
    expect((await byKey(o.orgId)).of("VAT_RETURNS")).toMatchObject({ state: "OPEN", count: 4, vat: { period: "Q1", year: Y } });
    expect((await byKey(o.orgId, new Date(`${Y}-02-01T09:00:00.000Z`))).of("VAT_RETURNS")).toMatchObject({ state: "LATER", count: 0 });
    expect((await byKey(o.orgId)).of("EXTENSION")).toMatchObject({ state: "OPEN", detail: "EXTENSION_OFF" });
    await vat(o, Y + 1, "QUARTER", true);
    expect((await byKey(o.orgId)).of("EXTENSION")).toMatchObject({ state: "DONE" });
    await vat(o, Y + 1, "MONTH", true);
    expect((await byKey(o.orgId, DURING)).of("EXTENSION")).toMatchObject({ state: "LATER", detail: "PREPAYMENT" });
    expect((await byKey(o.orgId)).of("EXTENSION")).toMatchObject({ state: "OPEN", detail: "PREPAYMENT", day: expect.stringMatching(new RegExp(`^${Y + 1}-02-1`)) });
  });

  it("neues Geschäftsjahr angelegt", async () => {
    expect((await byKey(o.orgId)).of("NEW_YEAR")?.state).toBe("DONE");
    const n = await mkReportOrg({ year: Y, now: NOW, name: "Jahreswechsel Neu" });
    expect((await byKey(n.orgId)).of("NEW_YEAR")?.state).toBe("OPEN");
    await createFiscalYear(n.orgId, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "test", { now: NOW });
    expect((await byKey(n.orgId)).of("NEW_YEAR")?.state).toBe("DONE");
  });
});

describe("Haken von Hand", () => {
  it("je Jahr und Firma, doppelt ohne Wirkung, zurücknehmbar", async () => {
    await setYearEndCheck(on.orgId, Y, "PRICES", true, "anna", NOW);
    await setYearEndCheck(on.orgId, Y, "PRICES", true, "ben", new Date(NOW.getTime() + 86_400_000));
    expect((await byKey(on.orgId)).of("PRICES")).toMatchObject({ state: "DONE", manual: true, checkedOn: `${Y + 1}-01-20` });
    expect((await byKey(on.orgId, NOW, Y + 1)).of("PRICES")?.state).toBe("OPEN");
    expect((await byKey(off.orgId)).of("PRICES")?.state).toBe("OPEN");
    await setYearEndCheck(off.orgId, Y, "PRICES", false, "anna", NOW);
    expect((await byKey(on.orgId)).of("PRICES")?.state).toBe("DONE");
    await setYearEndCheck(on.orgId, Y, "PRICES", false, "anna", NOW);
    expect((await byKey(on.orgId)).of("PRICES")).toMatchObject({ state: "OPEN", checkedOn: null });
  });

  it("offener Punkt lässt sich abhaken; ist er wirklich erledigt, zählt die Prüfung", async () => {
    await setYearEndCheck(on.orgId, Y, "OVERDUE", true, "anna", NOW);
    expect((await byKey(on.orgId)).of("OVERDUE")).toMatchObject({ state: "DONE", count: 1, checkedOn: `${Y + 1}-01-20` });
    await setYearEndCheck(on.orgId, Y, "DRAFTS", true, "anna", NOW);
    expect((await byKey(on.orgId)).of("DRAFTS")).toMatchObject({ state: "DONE", checkedOn: null });
  });
});

describe("Sicherung und Jahr", () => {
  it("ohne Statusdatei von Hand, mit fehlender Datei offen", async () => {
    vi.stubEnv("BACKUP_STATUS_FILE", "");
    expect((await byKey(empty.orgId)).of("BACKUP")).toMatchObject({ state: "OPEN", manual: true });
    vi.stubEnv("BACKUP_STATUS_FILE", "/gibt/es/nicht.json");
    expect((await byKey(empty.orgId)).of("BACKUP")).toMatchObject({ state: "OPEN", manual: false });
  });
  it("Vorgabe: ab Juli das laufende, davor das vergangene Jahr; ungültiges Jahr abgelehnt", async () => {
    expect(defaultYearEndYear(new Date("2598-06-30T12:00:00.000Z"))).toBe(2597);
    expect(defaultYearEndYear(new Date("2598-07-01T12:00:00.000Z"))).toBe(2598);
    expect(defaultYearEndYear(new Date("2598-12-31T23:30:00.000Z"))).toBe(2598);
    await expect(yearEndChecklist(empty.orgId, 1999, NOW)).rejects.toThrow();
  });
  it("jeder Punkt steht in genau einem Abschnitt und hat Text und Ziel, ohne Gedankenstrich", async () => {
    const { list } = await byKey(on.orgId);
    for (const i of list.items) {
      expect(YEAR_END_SECTIONS.filter((s) => s.keys.includes(i.key))).toHaveLength(1);
      const t = yearEndText(i, Y, true);
      expect(t.href.startsWith("/")).toBe(true);
      expect(`${t.title} ${t.text} ${t.button}`).not.toMatch(/[–—]/);
    }
  });
});
