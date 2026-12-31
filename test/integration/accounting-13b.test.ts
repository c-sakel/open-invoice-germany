/**
 * § 13b UStG durchgängig: Eingangsbeleg EU und Drittland/Inland -> Buchung, Bankzahlung, Skonto, Gutschrift, Storno und
 * ihre Wirkung in Voranmeldung, Zahllast, EÜR, ZM und Salden; dazu Bank, Kasse und Handbuchung ohne Beleg im System und
 * der Kleinunternehmer (Steuer geschuldet, kein Abzug). Testjahr 2496 mit den Vordrucken 2026, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { recordIncomingPayment } from "@/domain/accounting/incoming/payment";
import { reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { bookedIncomingFixture } from "../helpers/accounting-incoming";
import { atOf, bankCategory, bankIncomingPayment, bankUndo, cashBookOf, cashEntry, incomingOpen, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { linesOf } from "../helpers/bank-accounting";

const Y = 2496;
const FORM = 2026;
const NOW = new Date(`${Y + 1}-02-01T10:00:00.000Z`);
const EU = [{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 100_000, taxCode: "RC13B_EU" as const }];
const OTHER = [{ categoryKey: "FREMDLEISTUNG_13B", netCents: 40_000, taxCode: "RC13B_OTHER" as const }];

async function kz(o: ReportTestOrg, period: "Q1" | "Q2" | "Q3" | "Q4") {
  const r = await getVatReturn(o.orgId, { year: Y, period, formYear: FORM, now: NOW });
  expect(r.clarifications).toEqual([]);
  return { r, kz: Object.fromEntries(r.kz.map((k) => [k.kz, [k.baseCents, k.taxCents]])) };
}
const euer = async (o: ReportTestOrg) => {
  const r = await getEuerReport(o.orgId, { year: Y, formYear: FORM, now: NOW });
  return Object.fromEntries(r.lines.filter((l) => l.amountCents !== 0).map((l) => [l.line, l.amountCents]));
};
const balance = async (o: ReportTestOrg, account: number) => (await getAccountBalances(o.orgId, Y)).rows.find((r) => r.accountNumber === account)?.balanceCents ?? 0;

describe("Regelbesteuerung", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, now: NOW, name: "Dreizehn b" });
  });

  it("EU (Kz 46/47, 67) und Drittland (Kz 84/85, 67): Zahllast 0, Kreditor = Netto", async () => {
    const eu = await incomingOpen(o, `${Y}-02-10`, EU);
    const other = await incomingOpen(o, `${Y}-02-11`, OTHER);
    expect(eu.grossCents).toBe(100_000);
    expect(await linesOf(eu.entryId)).toEqual([[3100, "D", 100_000], [1787, "C", 19_000], [1577, "D", 19_000], [1600, "C", 100_000]]);
    const q1 = await kz(o, "Q1");
    expect(q1.kz).toEqual({ 46: [100_000, 19_000], 67: [0, 26_600], 84: [40_000, 7_600] });
    expect(q1.r.kz83Cents).toBe(0);

    // Bankzahlung EU voll, Drittland mit Skonto 2 %: Steuer und Vorsteuer sinken gleich.
    await bankIncomingPayment(o, `${Y}-04-05`, eu.incomingId, 100_000);
    await recordIncomingPayment(o.orgId, other.incomingId, { amountCents: 39_200, skontoCents: 800, paidAt: `${Y}-04-06`, moneyAccountNumber: 1890, idempotencyKey: randomUUID() }, "tester", { now: NOW });
    const q2 = await kz(o, "Q2");
    expect(q2.kz).toEqual({ 67: [0, -152], 84: [-800, -152] });
    expect(q2.r.kz83Cents).toBe(0);
    expect(await balance(o, 1600)).toBe(0);
    expect(await balance(o, 1787)).toBe(-26_448);
    expect(await balance(o, 1577)).toBe(26_448);
    // EÜR: nur der gezahlte Nettobetrag, keine Vorsteuer (Zeile 58) und keine vereinnahmte Umsatzsteuer (Zeile 17).
    const e = await euer(o);
    // Privat bezahlt (Einlagekonto) zählt am Zahltag als Ausgabe und als Einlage.
    expect(e[30]).toBe(-139_200);
    expect(e[108]).toBe(39_200);
    expect(e[17]).toBeUndefined();
    expect(e[58]).toBeUndefined();
  });

  it("Gutschrift und Belegstorno heben Steuer und Vorsteuer auf; keine ZM-Zeile", async () => {
    const before = await kz(o, "Q3");
    expect(before.kz).toEqual({});
    await bookedIncomingFixture({ orgId: o.orgId, year: Y, lines: [{ ...EU[0], netCents: 10_000 }], mode: "OPEN", docType: "CREDIT_NOTE", issueDate: atOf(`${Y}-07-01`), now: NOW });
    expect((await kz(o, "Q3")).kz).toEqual({ 46: [-10_000, -1_900], 67: [0, -1_900] });
    const wrong = await incomingOpen(o, `${Y}-08-01`, EU);
    await reverseIncomingBooking(o.orgId, wrong.incomingId, { reason: "Falscher Beleg im Test" }, "tester", { now: NOW });
    expect((await kz(o, "Q3")).kz).toEqual({ 46: [-10_000, -1_900], 67: [0, -1_900] });
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { zmPeriod: "QUARTER" } });
    const zm = await getZmReport(o.orgId, { year: Y, period: "Q3", now: NOW });
    expect(zm.rows).toEqual([]);
  });

  it("ohne Beleg im System: Bank, Kasse und Handbuchung buchen § 13b aus dem gezahlten Betrag; Rücknahme gleicht aus", async () => {
    const bank = await bankCategory(o, `${Y}-10-02`, "DBIT", 5_000, "FREMDLEISTUNG_13B_EU");
    expect(await linesOf(bank)).toEqual([[3100, "D", 5_000], [1787, "C", 950], [1577, "D", 950], [1200, "C", 5_000]]);
    expect((await kz(o, "Q4")).kz).toEqual({ 46: [5_000, 950], 67: [0, 950] });
    await bankUndo(o, bank);
    expect((await kz(o, "Q4")).kz).toEqual({ 46: [0, 0], 67: [0, 0] });

    const input = { mode: "CATEGORY", categoryKey: "SOFTWARE", taxCode: "RC13B_OTHER", flow: "OUT", grossCents: 8_437, moneyAccountNumber: 1890, date: `${Y}-10-05`, text: "Cloud Muster, Rechnung in USD", reason: "Fremdwährungsbeleg, gezahlter Euro-Betrag", idempotencyKey: randomUUID() };
    const money = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, systemKey: "CASH" }, select: { number: true } });
    const first = await createManualEntry(o.orgId, { ...input, moneyAccountNumber: money.number }, "tester", { now: NOW });
    expect(first.replayed).toBe(false);
    expect((await createManualEntry(o.orgId, { ...input, moneyAccountNumber: money.number }, "tester", { now: NOW })).replayed).toBe(true);
    expect((await kz(o, "Q4")).kz).toMatchObject({ 84: [8_437, 1_603], 67: [0, 1_603] });

    const cash = await cashBookOf(o);
    await cashEntry(o, cash, `${Y}-11-01`, "IN", 50_000, "PRIVATEINLAGE");
    await cashEntry(o, cash, `${Y}-11-02`, "OUT", 1_000, "FREMDLEISTUNG_13B");
    const q4 = await kz(o, "Q4");
    expect(q4.kz[84]).toEqual([9_437, 1_793]);
    expect(q4.r.kz83Cents).toBe(0);
  });
});

describe("Kleinunternehmer (§ 19 UStG)", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, now: NOW, name: "Dreizehn b klein" });
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: true } });
  });

  it("schuldet die Steuer, zieht sie aber nicht ab (keine Kz 67); Skonto und EÜR stimmen", async () => {
    const eu = await incomingOpen(o, `${Y}-02-10`, EU);
    expect(await linesOf(eu.entryId)).toEqual([[3100, "D", 100_000], [1787, "C", 19_000], [3100, "D", 19_000], [1600, "C", 100_000]]);
    const q1 = await kz(o, "Q1");
    expect(q1.kz).toEqual({ 46: [100_000, 19_000] });
    expect(q1.r.kz83Cents).toBe(19_000);
    await recordIncomingPayment(o.orgId, eu.incomingId, { amountCents: 98_000, skontoCents: 2_000, paidAt: `${Y}-04-06`, moneyAccountNumber: 1890, idempotencyKey: randomUUID() }, "tester", { now: NOW });
    expect((await kz(o, "Q2")).kz).toEqual({ 46: [-2_000, -380] });
    expect(await balance(o, 3100)).toBe(98_000 + 18_620);
    // Handbuchung ebenso ohne Abzug.
    const bank = await bankCategory(o, `${Y}-07-02`, "DBIT", 5_000, "FREMDLEISTUNG_13B_EU");
    expect(await linesOf(bank)).toEqual([[3100, "D", 5_000], [1787, "C", 950], [3100, "D", 950], [1200, "C", 5_000]]);
    // EÜR: gezahltes Netto; die Steuer wirkt erst mit der Zahlung an das Finanzamt (Zeile 59).
    expect((await euer(o))[30]).toBe(-103_000);
    await bankCategory(o, `${Y}-08-10`, "DBIT", 18_620, "UST_ZAHLUNG");
    expect(await euer(o)).toMatchObject({ 30: -103_000, 59: -18_620 });
  });
});
