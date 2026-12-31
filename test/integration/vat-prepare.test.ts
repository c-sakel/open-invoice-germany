/**
 * "Umsatzsteuer vorbereiten": offene Voranmeldungen, Stand der Vorarbeiten und die Seite selbst (Schritte, ein Hauptknopf,
 * Werte wie in der ausführlichen Voranmeldung, Abschluss nur wenn möglich). Jahr 2026 wegen der Formulartabelle.
 */
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { closePeriod } from "@/domain/accounting/period";
import { markReportSubmitted } from "@/domain/accounting/report/snapshot";
import { listVatElsewhere } from "@/domain/accounting/report/vat/elsewhere";
import { setVatElsewhere } from "@/domain/accounting/report/vat/elsewhere-mark";
import { openVatReturns } from "@/domain/accounting/report/vat/open-returns";
import { vatPreparation } from "@/domain/accounting/report/vat/prepare";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { vatEntryLines, vatSummary } from "@/components/accounting/report/vat-prepare-ui";
import { formatCents } from "@/lib/money";
import { mkIncoming } from "../helpers/accounting-incoming";
import { bookSale19, dayOf, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx } from "../helpers/bank-accounting";

const session = vi.hoisted(() => ({ orgId: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/buchhaltung/umsatzsteuer" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import VatPreparePage from "@/app/buchhaltung/umsatzsteuer/page";

const Y = 2026;
const NOW = new Date(`${Y}-05-05T09:00:00.000Z`);

let o: ReportTestOrg;
let clean: ReportTestOrg;

async function page(orgId: string, sp: Record<string, string> = {}): Promise<string> {
  session.orgId = orgId;
  return renderToStaticMarkup(createElement("div", null, await VatPreparePage({ searchParams: Promise.resolve(sp) })));
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  o = await mkReportOrg({ year: Y, now: NOW, name: "Voranmeldung Offen" });
  clean = await mkReportOrg({ year: Y, now: NOW, name: "Voranmeldung Fertig" });
  for (const org of [o, clean]) await bookSale19(org, `${Y}-02-10`, 100_000);
  await mkIncoming(o.orgId, { issueDate: dayOf(`${Y}-03-10`), grossCents: 11_900 });
  await mkAccountingTx(o, { day: `${Y}-01-12`, direction: "DBIT", amountCents: 6_000 });
  await mkAccountingTx(o, { day: `${Y}-01-13`, direction: "DBIT", amountCents: 7_000, status: "IGNORED" });
  await mkAccountingTx(o, { day: `${Y}-04-12`, direction: "DBIT", amountCents: 6_000 }); // nächster Zeitraum
}, 240_000);
afterAll(() => {
  vi.useRealTimers();
});

describe("openVatReturns", () => {
  it("nur abgelaufene, nicht markierte Zeiträume; älteste Frist zuerst", async () => {
    const org = await mkReportOrg({ year: Y, now: NOW, name: "Voranmeldung Frist" });
    expect(await openVatReturns(org.orgId, NOW)).toEqual([{ kind: "USTVA", year: Y, period: "Q1", due: `${Y}-04-10`, overdue: true }]);
    expect(await openVatReturns(org.orgId, new Date(`${Y}-03-20T09:00:00.000Z`))).toEqual([]);

    await setFiscalYearVat(org.orgId, Y, { vatPeriod: "NONE", permanentExtension: false }, "tester", { now: NOW });
    expect(await openVatReturns(org.orgId, NOW)).toEqual([]);

    await setFiscalYearVat(org.orgId, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 }, "tester", { now: NOW });
    expect((await openVatReturns(org.orgId, NOW)).map((r) => [r.kind, r.period, r.due, r.overdue])).toEqual([
      ["SVZ", "SVZ", `${Y}-02-10`, true],
      ["USTVA", "01", `${Y}-03-10`, true],
      ["USTVA", "02", `${Y}-04-10`, true],
      ["USTVA", "03", `${Y}-05-11`, false], // 10.05. ist ein Sonntag
      ["USTVA", "04", `${Y}-06-10`, false],
    ]);
    const report = await getVatReturn(org.orgId, { year: Y, period: "01", now: NOW });
    await markReportSubmitted(org.orgId, { kind: "USTVA", year: Y, periodKey: "01", formYear: Y, valuesSha256: report.valuesSha256, confirm: true, idempotencyKey: `mark-${randomUUID()}` }, "tester", { now: NOW });
    expect((await openVatReturns(org.orgId, NOW)).map((r) => r.period)).toEqual(["SVZ", "02", "03", "04"]);
  });

  it("vor Buchführungsbeginn und bei ausgeschalteter Buchhaltung nichts", async () => {
    const org = await mkReportOrg({ year: Y, now: NOW, name: "Voranmeldung Beginn", start: `${Y}-04-01` });
    expect(await openVatReturns(org.orgId, NOW)).toEqual([]);
    expect(await openVatReturns(org.orgId, new Date(`${Y}-07-02T09:00:00.000Z`))).toHaveLength(1);
    await dbInternal.accountingSettings.update({ where: { orgId: org.orgId }, data: { enabled: false }, select: { id: true } });
    expect(await openVatReturns(org.orgId, new Date(`${Y}-07-02T09:00:00.000Z`))).toEqual([]);
  });
});

describe("schon woanders abgegeben", () => {
  it("nimmt den Zeitraum aus den offenen, mit Protokoll und Rückgängig; nur diese Firma, keine Meldung vorgetäuscht", async () => {
    const [org, other] = [await mkReportOrg({ year: Y, now: NOW, name: "Woanders A" }), await mkReportOrg({ year: Y, now: NOW, name: "Woanders B" })];
    const q1 = { kind: "USTVA", year: Y, period: "Q1" } as const;
    await setVatElsewhere(org.orgId, q1, true, "anna", NOW);
    await setVatElsewhere(org.orgId, q1, true, "anna", NOW); // doppelt geklickt: ein Eintrag
    expect(await openVatReturns(org.orgId, NOW)).toEqual([]);
    expect(await openVatReturns(other.orgId, NOW)).toHaveLength(1);
    expect(await listVatElsewhere(org.orgId)).toEqual([{ ...q1, markedOn: `${Y}-05-05` }]);
    expect(await listVatElsewhere(other.orgId)).toEqual([]);
    expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: org.orgId } })).toBe(0);
    // Nur offene Zeiträume: laufende und unbekannte nicht.
    await expect(setVatElsewhere(org.orgId, { ...q1, period: "Q2" }, true, "anna", NOW)).rejects.toThrow("nicht offen");
    await expect(setVatElsewhere(org.orgId, { ...q1, period: "01" }, true, "anna", NOW)).rejects.toThrow("nicht offen");

    const html = await page(org.orgId, { year: "2026", period: "Q1" });
    expect(html).toContain("Schon woanders abgegeben");
    expect(html).toContain("vermerkt am 05.05.2026");
    expect(html).not.toContain("Frist war am");

    await setVatElsewhere(org.orgId, q1, false, "anna", NOW);
    expect(await openVatReturns(org.orgId, NOW)).toHaveLength(1);
    const log = await dbInternal.changeLog.findMany({ where: { orgId: org.orgId, entity: "TAX_REPORT" }, orderBy: { id: "asc" }, select: { entityId: true, action: true, actor: true } });
    expect(log).toEqual([
      { entityId: `USTVA:${Y}:Q1`, action: "SUBMITTED_ELSEWHERE", actor: "anna" },
      { entityId: `USTVA:${Y}:Q1`, action: "SUBMITTED_ELSEWHERE_REVOKED", actor: "anna" },
    ]);
  });
});

describe("vatPreparation", () => {
  it("zählt nur die Monate des Zeitraums und nennt den ersten offenen Monat davor", async () => {
    const q1 = await vatPreparation(o.orgId, { year: Y, period: "Q1", now: NOW });
    expect(q1).toMatchObject({ unbookedDocuments: 1, openBankTransactions: 1, ignoredBankTransactions: 1, blockedTasks: 0, ended: true, earlierOpen: null });
    expect(q1.months.map((m) => m.month)).toEqual([1, 2, 3]);
    const q2 = await vatPreparation(o.orgId, { year: Y, period: "Q2", now: NOW });
    expect(q2).toMatchObject({ unbookedDocuments: 0, openBankTransactions: 1, ended: false, earlierOpen: { year: Y, month: 1 } });
  });
});

describe("Seite", () => {
  it("ohne Angabe der Zeitraum mit der ältesten offenen Frist; offene Belege: Hauptknopf „Belege buchen“", async () => {
    const html = await page(o.orgId);
    expect(html).toContain("1. Quartal 2026");
    expect(html).toContain("Frist war am 10.04.2026");
    expect(html).toContain("Schritt 1 von 6");
    expect(html).toContain("Rechnung oder Beleg ist noch nicht gebucht");
    expect(html).toContain('href="/eingang"');
    expect(html).toContain("Trotzdem weiter");
  });

  it("Zahlungen: offene und ignorierte getrennt; nichts offen: nur „Weiter“", async () => {
    const open = await page(o.orgId, { year: "2026", period: "Q1", schritt: "2" });
    expect(open).toContain("Zahlung ist noch nicht zugeordnet");
    expect(open).toContain("1 Umsatz hast du ignoriert");
    const done = await page(clean.orgId, { year: "2026", period: "Q1", schritt: "2" });
    expect(done).toContain("Alle Zahlungen sind zugeordnet.");
    expect(done).not.toContain("Trotzdem weiter");
  });

  it("Zahlen und Werte zum Übertragen stimmen mit der ausführlichen Voranmeldung überein", async () => {
    const report = await getVatReturn(clean.orgId, { year: Y, period: "Q1", now: NOW });
    expect(report.kz83Cents).toBe(19_000);
    expect(vatSummary(report)).toEqual({
      rows: [
        { key: "output", label: "Umsatzsteuer auf deine Umsätze", cents: 19_000 },
        { key: "input", label: "Vorsteuer aus deinen Belegen", cents: 0 },
      ],
      totalCents: 19_000,
    });
    expect(vatEntryLines(report).map((l) => [l.kz, l.baseEuro, l.taxCents])).toEqual([
      [81, 1000, 19_000],
      [83, null, 19_000],
    ]);
    const numbers = await page(clean.orgId, { year: "2026", period: "Q1", schritt: "4" });
    expect(numbers).toContain("Du zahlst voraussichtlich");
    expect(numbers).toContain(formatCents(19_000));
    const submit = await page(clean.orgId, { year: "2026", period: "Q1", schritt: "5" });
    expect(submit).toContain("Dieses Programm sendet nichts an das Finanzamt.");
    expect(submit).toContain("/buchhaltung/auswertungen/umsatzsteuer/csv?year=2026&amp;period=Q1");
    expect(submit).toContain("Kz 81");
  });

  it("Abschluss: laufender Zeitraum und offene Vormonate sperren, sonst frei; danach fertig", async () => {
    const running = await page(clean.orgId, { year: "2026", period: "Q2", schritt: "6" });
    expect(running).toContain("Der Zeitraum läuft noch.");
    vi.setSystemTime(new Date(`${Y}-07-05T09:00:00.000Z`));
    const q2 = await page(clean.orgId, { year: "2026", period: "Q2", schritt: "6" });
    expect(q2).toContain("Zuerst ist Januar 2026 dran.");
    expect(q2).toContain("period=Q1&amp;schritt=6");
    vi.setSystemTime(NOW);
    const q1 = await page(clean.orgId, { year: "2026", period: "Q1", schritt: "6" });
    expect(q1).toContain("Januar bis März 2026 abschließen");
    expect(q1).not.toContain("data-block");
    for (const m of [1, 2, 3]) await closePeriod(clean.orgId, Y, m, "tester", { now: NOW });
    expect(await page(clean.orgId, { year: "2026", period: "Q1", schritt: "6" })).toContain("Dieser Zeitraum ist abgeschlossen.");
  });

  it("Zeitraum vor Buchführungsbeginn, keine Voranmeldung, Buchhaltung aus: klare Hinweise statt Schritten", async () => {
    const org = await mkReportOrg({ year: Y, now: NOW, name: "Voranmeldung Sonst", start: `${Y}-04-01` });
    expect(await page(org.orgId, { year: "2026", period: "Q1", schritt: "6" })).toContain("vor dem Beginn deiner Buchhaltung");
    await setFiscalYearVat(org.orgId, Y, { vatPeriod: "NONE", permanentExtension: false }, "tester", { now: NOW });
    expect(await page(org.orgId)).toContain("keine Umsatzsteuer-Voranmeldung eingestellt");
    await dbInternal.accountingSettings.update({ where: { orgId: org.orgId }, data: { enabled: false }, select: { id: true } });
    const off = await page(org.orgId);
    expect(off).toContain("Buchhaltung einschalten");
    expect(off).toContain('href="/buchhaltung/uebersicht"');
  });
});
