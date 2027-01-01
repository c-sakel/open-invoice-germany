/**
 * BWA, GuV, Summen und Salden und EÜR gegeneinander (je Cent), für SKR03 und SKR04, Soll- und Ist-Versteuerung:
 * - BWA-Ergebnis = GuV-Ergebnis = Erfolgskonten in Summen und Salden.
 * - EÜR-Überschuss = BWA-Ergebnis plus erklärte Unterschiede (offene Posten, Umsatzsteuer, nicht abziehbare Kosten).
 * Dazu Zeitraum, Vorjahr, Aufriss, nicht zugeordnete Konten, Kontenblatt, Fehlerfälle, Firmentrennung.
 * Testjahre 2740 bis 2749. Fiktive Werte, kein Netz.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { getAccountSheet, listBookedAccounts } from "@/domain/accounting/report/account-sheet";
import { getBwa, type BwaReport, type BwaRow } from "@/domain/accounting/report/bwa/bwa";
import { getGuv, type GuvReport } from "@/domain/accounting/report/bwa/guv";
import { getReconciliation, type ReconcileReport } from "@/domain/accounting/report/bwa/reconcile";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { bankCategory, bankIncomingPayment, bookJournal, incomingOpen, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { setupAccountingOrg } from "../helpers/accounting";

const code = async (p: () => Promise<unknown>): Promise<string> => {
  try {
    await p();
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};
const bwaRow = (r: BwaReport, key: string): BwaRow => {
  const x = r.rows.find((y) => y.key === key);
  if (!x) throw new Error(`Zeile ${key} fehlt`);
  return x;
};
const guvRow = (r: GuvReport, key: string) => r.rows.find((y) => y.key === key)?.cents ?? null;
const step = (r: ReconcileReport, key: string): number => r.steps.find((s) => s.key === key)?.cents ?? 0;

/** Alle vier Berichte eines Jahres rechnen und die festen Gleichungen prüfen. */
async function checkYear(orgId: string, year: number, now: Date) {
  const [bwa, guv, balances, euer, rec] = [
    await getBwa(orgId, { year, period: "YEAR", now }),
    await getGuv(orgId, { year, period: "YEAR", now }),
    await getAccountBalances(orgId, year),
    await getEuerReport(orgId, { year, formYear: 2026, now }),
    await getReconciliation(orgId, { year, formYear: 2026, now }),
  ];
  const ledger = -balances.rows.filter((r) => r.kind === "REVENUE" || r.kind === "EXPENSE").reduce((s, r) => s + r.balanceCents, 0);
  expect(bwa.totals.resultCents, "BWA = Summen und Salden").toBe(ledger);
  expect(bwaRow(bwa, "ergebnis").period.cents).toBe(ledger);
  expect(guv.resultCents, "GuV = Summen und Salden").toBe(ledger);
  expect(rec.resultCents).toBe(ledger);
  expect(rec.surplusCents, "Abstimmung = EÜR").toBe(euer.totals.surplusCents);
  expect(rec.resultCents + rec.steps.reduce((s, x) => s + x.cents, 0), "BWA + Unterschiede = EÜR").toBe(euer.totals.surplusCents);
  // Jede Zeile = Summe ihrer Konten; zwölf Monate = Jahr; vier Quartale = Jahr.
  for (const r of bwa.rows.filter((x) => x.type === "LINE")) expect(r.accounts.reduce((s, a) => s + a.periodCents, 0), r.key).toBe(r.period.cents);
  expect(bwa.monthly.resultCents.reduce((s, c) => s + c, 0)).toBe(ledger);
  let quarters = 0;
  for (const q of ["Q1", "Q2", "Q3", "Q4"]) quarters += (await getBwa(orgId, { year, period: q, now })).totals.resultCents;
  expect(quarters).toBe(ledger);
  let guvMonths = 0;
  for (let m = 1; m <= 12; m += 1) guvMonths += (await getGuv(orgId, { year, period: String(m).padStart(2, "0"), now })).resultCents;
  expect(guvMonths).toBe(ledger);
  return { bwa, guv, balances, euer, rec };
}

describe.each([
  { chart: "SKR03", taxation: "SOLL", year: 2740, rent: 4210, food: 4650, material: 3400, wages: 4120, depreciation: 4830, asset: 420, bank: 1200, interest: 2110 },
  { chart: "SKR04", taxation: "IST", year: 2742, rent: 6310, food: 6640, material: 5400, wages: 6020, depreciation: 6220, asset: 650, bank: 1800, interest: 7310 },
] as const)("Abstimmung $chart, $taxation-Versteuerung", ({ chart, taxation, year, ...acc }) => {
  const now = new Date(`${year + 2}-03-01T10:00:00.000Z`);
  let o: ReportTestOrg;
  let moneyAccount: number;

  beforeAll(async () => {
    o = await mkReportOrg({ year, nextYear: true, now, chart, taxation, name: `Abstimmung ${chart}` });
    const numbers = new Set((await dbInternal.ledgerAccount.findMany({ where: { orgId: o.orgId }, select: { number: true } })).map((a) => a.number));
    for (const n of [acc.food, acc.material, acc.wages, acc.depreciation, acc.asset, acc.interest]) {
      if (!numbers.has(n)) await dbInternal.ledgerAccount.create({ data: { orgId: o.orgId, number: n, name: `Testkonto ${n}`, kind: n === acc.asset ? "ASSET" : "EXPENSE", euerKey: n === acc.asset ? "NEUTRAL_ANLAGE" : "BA_SONSTIGE" } });
    }
    moneyAccount = acc.bank;
    // März: Rechnung 1.000 € bezahlt im April. Dezember: Rechnung 2.000 €, bezahlt erst im Folgejahr (Soll/Ist-Unterschied).
    const a = await invoiceBooked(o, `${year}-03-10`, 100_000, 19);
    await invoicePaid(o, a.id, a.grossCents, `${year}-04-02`);
    const b = await invoiceBooked(o, `${year}-12-15`, 200_000, 19);
    await invoicePaid(o, b.id, b.grossCents, `${year + 1}-01-20`);
    // Miete 595 € brutto per Bank, nicht abziehbare Bewirtung, Büro als offener Beleg (erst im Folgejahr bezahlt).
    await bankCategory(o, `${year}-07-01`, "DBIT", 59_500, "MIETE");
    await bankCategory(o, `${year}-08-03`, "DBIT", 11_900, "BEWIRTUNG_NICHT_ABZ");
    const open = await incomingOpen(o, `${year}-12-20`, [{ categoryKey: "BUEROBEDARF", netCents: 20_000, taxCode: "VST19" }] as never);
    await bankIncomingPayment(o, `${year + 1}-01-25`, open.incomingId, open.grossCents);
    // Folgejahr: Umsatz und Miete für den Vorjahresvergleich.
    await bankCategory(o, `${year + 1}-07-01`, "DBIT", 71_400, "MIETE");
    await bankCategory(o, `${year + 1}-03-04`, "CRDT", 357_000, "EINNAHME_19");
  }, 240_000);

  it("Geschäftsjahr: BWA = GuV = Summen und Salden; EÜR-Unterschied voll erklärt, kein Rest", async () => {
    const { bwa, guv, rec } = await checkYear(o.orgId, year, now);
    expect(bwaRow(bwa, "umsatz").period.cents).toBe(300_000);
    expect(guvRow(guv, "1")).toBe(300_000);
    expect(bwaRow(bwa, "raum").period.cents).toBe(50_000);
    expect(bwaRow(bwa, "sonst_kosten").period.cents).toBe(20_000);
    expect(bwa.totals.resultCents).toBe(300_000 - 50_000 - 10_000 - 20_000);
    expect(step(rec, "receivables"), "offene Rechnung brutto").toBe(-238_000);
    expect(step(rec, "payables"), "offener Beleg brutto").toBe(23_800);
    expect(step(rec, "not_deductible")).toBe(10_000);
    // Umsatzsteuer: 57.000 entstanden, Vorsteuer 9.500 + 1.900 + 3.800.
    expect(step(rec, "vat")).toBe(57_000 - 9_500 - 1_900 - 3_800);
    expect(step(rec, "rest")).toBe(0);
  });

  it("Folgejahr: die Zahlung der alten Rechnung zählt nur in der EÜR, Vergleich mit dem Vorjahr", async () => {
    const { bwa, rec } = await checkYear(o.orgId, year + 1, now);
    expect(bwaRow(bwa, "umsatz").period.cents).toBe(300_000);
    expect(step(rec, "receivables")).toBe(238_000);
    expect(step(rec, "payables")).toBe(-23_800);
    expect(step(rec, "rest")).toBe(0);
    const raum = bwaRow(bwa, "raum");
    expect(raum.period).toEqual({ cents: 60_000, shareTenths: 200, previousCents: 50_000, deviationCents: 10_000 });
    expect(raum.accounts).toEqual([{ accountNumber: acc.rent, name: expect.any(String), periodCents: 60_000, previousCents: 50_000, cumulativeCents: 60_000, cumulativePreviousCents: 50_000 }]);
  });

  it("freie Buchungen (Material, Lohn, AfA, Zins) landen in ihrer Zeile und halten alle Gleichungen", async () => {
    const j = (iso: string, debit: number, credit: number, cents: number) => bookJournal(o, iso, [{ accountNumber: debit, side: "D", amountCents: cents }, { accountNumber: credit, side: "C", amountCents: cents }]);
    await j(`${year + 1}-05-10`, acc.material, moneyAccount, 40_000);
    await j(`${year + 1}-05-31`, acc.wages, moneyAccount, 90_000);
    await j(`${year + 1}-12-31`, acc.depreciation, acc.asset, 12_345);
    await j(`${year + 1}-06-30`, acc.interest, moneyAccount, 1_111);
    const { bwa, guv } = await checkYear(o.orgId, year + 1, now);
    expect(bwaRow(bwa, "material").period.cents).toBe(40_000);
    expect(bwaRow(bwa, "rohertrag").period.cents).toBe(260_000);
    expect(bwaRow(bwa, "personal").period.cents).toBe(90_000);
    expect(bwaRow(bwa, "abschreibung").period.cents).toBe(12_345);
    expect(bwaRow(bwa, "zinsaufwand").period.cents).toBe(1_111);
    expect(bwaRow(bwa, "neutraler_aufwand").period.cents).toBe(1_111);
    expect(bwaRow(bwa, "vor_steuern").period.cents - bwaRow(bwa, "betriebsergebnis").period.cents).toBe(-1_111);
    expect(guvRow(guv, "5")).toBe(-40_000);
    expect(guvRow(guv, "6a")).toBe(-90_000);
    expect(guvRow(guv, "7a")).toBe(-12_345);
    expect(guvRow(guv, "13")).toBe(-1_111);
  });

  it("Kontenblatt: Endstand jedes Kontos = Summen und Salden, Saldo läuft mit, Belege verlinkt", async () => {
    const balances = await getAccountBalances(o.orgId, year + 1);
    for (const b of balances.rows) {
      const s = await getAccountSheet(o.orgId, { account: b.accountNumber, year: year + 1 });
      expect(s.openingCents, `${b.accountNumber} Vortrag`).toBe(b.openingCents);
      expect(s.closingCents, `${b.accountNumber} Saldo`).toBe(b.balanceCents);
      expect(s.debitCents).toBe(b.debitCents);
      expect(s.creditCents).toBe(b.creditCents);
      let bal = s.openingCents;
      for (const r of s.rows) {
        bal += r.debitCents - r.creditCents;
        expect(r.balanceCents).toBe(bal);
      }
      // Zwei Hälften des Jahres schließen aneinander an.
      const q2 = await getAccountSheet(o.orgId, { account: b.accountNumber, year: year + 1, period: "Q2" });
      const q3 = await getAccountSheet(o.orgId, { account: b.accountNumber, year: year + 1, period: "Q3" });
      expect(q3.openingCents).toBe(q2.closingCents);
    }
    const receivables = chart === "SKR03" ? 1400 : 1200;
    const s = await getAccountSheet(o.orgId, { account: receivables, year });
    expect(s.rows.map((r) => r.document?.href)).toEqual([expect.stringMatching(/^\/rechnungen\//), expect.stringMatching(/^\/rechnungen\//), expect.stringMatching(/^\/rechnungen\//)]);
    expect(s.rows[0].counterAccounts.length).toBeGreaterThan(0);
    const payables = chart === "SKR03" ? 1600 : 3300;
    const p = await getAccountSheet(o.orgId, { account: payables, year: year + 1 });
    expect(p.rows[0].document?.href).toMatch(/^\/eingang\//);
    const page = await getAccountSheet(o.orgId, { account: receivables, year, offset: 1, limit: 1 });
    expect(page.rows).toEqual([s.rows[1]]);
    expect(page.total).toBe(3);
    expect((await listBookedAccounts(o.orgId)).map((a) => a.number)).toContain(receivables);
  });
});

describe("BWA: Zeitraum, Vergleich, Sätze, Lücken", () => {
  const Y = 2745;
  const now = new Date("2746-02-10T10:00:00.000Z");
  let o: ReportTestOrg;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now, start: `${Y}-04-01`, name: "BWA Zeitraum" });
    await bankCategory(o, `${Y}-04-10`, "CRDT", 119_000, "EINNAHME_19");
    await bankCategory(o, `${Y}-12-10`, "CRDT", 238_000, "EINNAHME_19");
    await bankCategory(o, `${Y}-12-11`, "DBIT", 59_500, "MIETE");
    await bankCategory(o, `${Y + 1}-01-12`, "DBIT", 59_500, "MIETE");
  }, 120_000);

  it("Monat, aufgelaufen, Prozent der Gesamtleistung und Sätze in Alltagssprache", async () => {
    const r = await getBwa(o.orgId, { year: Y, period: "12", now });
    expect(bwaRow(r, "raum").period).toEqual({ cents: 50_000, shareTenths: 250, previousCents: null, deviationCents: null });
    expect(bwaRow(r, "raum").cumulative.shareTenths).toBe(167);
    expect(r.totals).toEqual({ revenueCents: 200_000, resultCents: 150_000, cumulativeRevenueCents: 300_000, cumulativeResultCents: 250_000 });
    const text = r.sentences.join(" ").replace(/\u00a0/g, " ");
    expect(text).toBe(`Im Dezember ${Y} blieben dir nach allen gebuchten Kosten 1.500,00 €. Von 100 € Leistung bleiben dir 75,00 €. Am meisten hast du für „Raumkosten“ ausgegeben: 500,00 €. Seit Jahresbeginn sind es 2.500,00 € Gewinn.`);
    expect(r.monthly.revenueCents[3]).toBe(100_000);
    expect(r.monthly.resultCents[11]).toBe(150_000);
  });

  it("Vorjahr nur, wenn der ganze Zeitraum gebucht war (Beginn im April)", async () => {
    const jan = await getBwa(o.orgId, { year: Y + 1, period: "01", now });
    expect(jan.comparable).toEqual({ period: false, cumulative: false });
    expect(bwaRow(jan, "raum").period.previousCents).toBeNull();
    expect(jan.sentences[0]).toContain("waren die Kosten um");
    expect(bwaRow(jan, "raum").period.shareTenths).toBeNull();
    const apr = await getBwa(o.orgId, { year: Y + 1, period: "04", now });
    expect(apr.comparable).toEqual({ period: true, cumulative: false });
    expect(apr.sentences).toEqual([`Im April ${Y + 1} ist noch nichts gebucht.`]);
    expect(bwaRow(apr, "umsatz").period.previousCents).toBe(100_000);
    expect(apr.notes.map((n) => n.key)).toContain("running");
    expect((await getGuv(o.orgId, { year: Y + 1, period: "01", now })).previousResultCents).toBeNull();
  });

  it("Erfolgskonto ohne Zeile steht sichtbar unter „Noch nicht zugeordnet“ und zählt mit", async () => {
    await dbInternal.ledgerAccount.create({ data: { orgId: o.orgId, number: 5123, name: "Eigenes Konto", kind: "EXPENSE", euerKey: "BA_SONSTIGE" } });
    await bookJournal(o, `${Y}-11-03`, [{ accountNumber: 5123, side: "D", amountCents: 7_700 }, { accountNumber: 1200, side: "C", amountCents: 7_700 }]);
    const { bwa, guv } = await checkYear(o.orgId, Y, now);
    expect(bwaRow(bwa, "ohne").period.cents).toBe(-7_700);
    expect(bwaRow(bwa, "ohne").accounts.map((a) => a.accountNumber)).toEqual([5123]);
    expect(guvRow(guv, "ohne")).toBe(-7_700);
    expect(bwa.notes.map((n) => n.key)).toContain("unassigned");
  });

  it("offene Buchungsaufgaben stehen als Hinweis mit Weg", async () => {
    await dbInternal.postingTask.create({ data: { orgId: o.orgId, origin: "INVOICE", originId: "offen-1", createdBy: "test" } });
    const r = await getBwa(o.orgId, { year: Y, period: "YEAR", now });
    expect(r.notes.find((n) => n.key === "open_tasks")).toMatchObject({ text: "Ein Beleg ist noch nicht gebucht und fehlt in den Zahlen.", href: "/buchhaltung/klaeren" });
  });

  it("feste Fehler: Zeitraum, Jahr, Konto, nicht eingeschaltet, fremde Firma", async () => {
    expect(await code(() => getBwa(o.orgId, { year: Y, period: "13", now }))).toBe("VALIDATION");
    expect(await code(() => getGuv(o.orgId, { year: Y - 1, period: "YEAR", now }))).toBe("FISCAL_YEAR_MISSING");
    expect(await code(() => getAccountSheet(o.orgId, { account: 7777, year: Y }))).toBe("ACCOUNT_UNKNOWN");
    const other = await mkReportOrg({ year: Y, now, name: "Andere Firma" });
    const r = await getBwa(other.orgId, { year: Y, period: "YEAR", now });
    expect(r.totals.resultCents).toBe(0);
    expect(r.sentences).toEqual([`Im Jahr ${Y} ist noch nichts gebucht.`]);
    expect((await getAccountSheet(other.orgId, { account: 1200, year: Y })).rows).toEqual([]);
    const off = await setupAccountingOrg({ year: Y });
    await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false } });
    expect(await code(() => getBwa(off.orgId, { year: Y, period: "YEAR", now }))).toBe("NOT_ENABLED");
  });
});
