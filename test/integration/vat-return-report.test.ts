/**
 * Werte der USt-Voranmeldung je Zeitraum aus den Kennzahl-Zeilen des Journals: Goldtest Soll (jede Kz = Summe der
 * Kz-Zeilen), Zeilen 37/45/48/50, Ist (Kz 81 erst mit Zahlung, Skonto mindert), Formularwert volle Euro mit Kennzeichen,
 * Hinweise (Ist + Kz 45, Kleinunternehmer, abweichender Leistungszeitraum), Klaerposten, Schutz. Testjahr 2483.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { AccountingError } from "@/domain/accounting/errors";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { getVatReturn, truncateToEuro, valuesSha256, type VatReturnReport } from "@/domain/accounting/report/vat/report";
import { vatReturnDue } from "@/domain/accounting/report/deadlines";
import { createDraftInvoice } from "@/domain/invoice/create";
import { setupAccountingOrg } from "../helpers/accounting";
import { invoiceInput, mkPostingInvoice, mkPostingOrg, pay, type PostingTestOrg } from "../helpers/posting-fixtures";

const Y = 2483;
const FORM = 2026;
const NOW = new Date("2484-03-01T10:00:00.000Z");
const day = (m: number, d: number) => berlinMidnight(Y, m, d);
const at = (m: number, d: number) => new Date(Date.UTC(Y, m - 1, d, 10));

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

async function book(orgId: string, m: number, d: number, lines: JournalLineDraft[], extra: Partial<JournalEntryDraft> = {}): Promise<string> {
  const draft: JournalEntryDraft = {
    origin: "IMPORT",
    documentDate: day(m, d),
    bookingDate: day(m, d),
    text: "Testbuchung",
    reason: "Testbuchung für die Voranmeldung",
    idempotencyKey: `t9-${randomUUID()}`,
    lines,
    ...extra,
  };
  const r = await withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, orgId, draft, { actor: "tester", now: NOW })));
  return r.id;
}

const report = (orgId: string, period: string, extra: { formYear?: number; now?: Date } = {}) =>
  getVatReturn(orgId, { year: Y, period, formYear: extra.formYear ?? FORM, now: extra.now ?? NOW });

const kz = (r: VatReturnReport, n: number) => r.kz.find((k) => k.kz === n) ?? { kz: n, baseCents: 0, taxCents: 0 };
const line = (r: VatReturnReport, n: number) => {
  const l = r.lines.find((x) => x.line === n);
  if (!l) throw new Error(`Zeile ${n} fehlt`);
  return l;
};

/** Unabhaengige Gegenrechnung: Summe der Bemessungsgrundlagen je Kennzahl aller Zeilen des Zeitraums. */
async function baseSumsFromDb(orgId: string, from: Date, to: Date): Promise<Map<number, number>> {
  const rows = await dbInternal.journalLine.findMany({
    where: { orgId, vatKz: { not: null }, entry: { bookingDate: { gte: from, lt: to } } },
    select: { vatKz: true, vatBaseCents: true },
  });
  const m = new Map<number, number>();
  for (const r of rows) m.set(Number(r.vatKz), (m.get(Number(r.vatKz)) ?? 0) + (r.vatBaseCents ?? 0));
  return m;
}

let soll: PostingTestOrg;
let ist: PostingTestOrg;
let ige7In: number;
let ige7Out: number;

beforeAll(async () => {
  soll = await mkPostingOrg({ year: Y, taxation: "SOLL", name: "USt-VA Soll GmbH" });
  ist = await mkPostingOrg({ year: Y, taxation: "IST", name: "USt-VA Ist GmbH" });
  for (const o of [soll, ist]) await setFiscalYearVat(o.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: NOW });

  // Konten für den ig. Erwerb 7 % fehlen im Kontenrahmenauszug (Nummer null): im Test mit fiktiver Nummer anlegen.
  ige7In = 90_000_701;
  ige7Out = 90_000_702;
  await dbInternal.ledgerAccount.createMany({
    data: [
      { orgId: soll.orgId, number: ige7In, name: "Vorsteuer ig. Erwerb 7 %", kind: "TAX", systemKey: "INPUT_VAT_IGE_7", euerKey: "BA_VORSTEUER", system: true },
      { orgId: soll.orgId, number: ige7Out, name: "Umsatzsteuer ig. Erwerb 7 %", kind: "TAX", systemKey: "VAT_OUT_IGE_7", euerKey: "BE_UST_VEREINNAHMT", system: true },
    ],
  });

  // Soll, Mai: Rechnungen 19 % und 7 % über den Buchungslauf.
  await mkPostingInvoice(soll, at(5, 4));
  await mkPostingInvoice(soll, at(5, 5), { taxRate: 7, netCents: 20_000 });
  await runPostingTasks({ orgId: soll.orgId, now: at(5, 6) });
  // IGL, Ausfuhr, Drittland-Leistung (Erlöse mit 0-%-Kennzahl und Basis).
  await book(soll.orgId, 5, 7, [
    { accountNumber: 1400, side: "D", amountCents: 120_000 },
    { accountNumber: 8125, side: "C", amountCents: 50_000, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: 50_000 },
    { accountNumber: 8120, side: "C", amountCents: 30_000, taxCode: "UST0_AUSFUHR", vatKz: "43", vatBaseCents: 30_000 },
    { accountNumber: 8338, side: "C", amountCents: 40_000, taxCode: "UST0_NICHT_STEUERBAR", vatKz: "45", vatBaseCents: 40_000 },
  ]);
  // Unentgeltliche Wertabgabe 19 % (Kz 81 mit Basis).
  await bookWithdrawal(
    soll.orgId,
    { categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-05-12`, netCents: 10_000, reason: "Ware für den Privatbedarf entnommen", idempotencyKey: `wd-${randomUUID()}` },
    "tester",
    { now: NOW },
  );
  // Eingangsbeleg mit Vorsteuer 19 % (Kz 66).
  await book(soll.orgId, 5, 13, [
    { accountNumber: 4900, side: "D", amountCents: 10_000, taxCode: "VST19" },
    { accountNumber: 1576, side: "D", amountCents: 1_900, taxCode: "VST19", vatKz: "66" },
    { accountNumber: 1600, side: "C", amountCents: 11_900 },
  ]);
  // § 13b EU-Leistung: Kz 46 mit Steuer auf dem USt-Konto, Vorsteuer Kz 67.
  await book(soll.orgId, 5, 14, [
    { accountNumber: 4900, side: "D", amountCents: 20_000, taxCode: "RC13B_EU" },
    { accountNumber: 1577, side: "D", amountCents: 3_800, taxCode: "RC13B_EU", vatKz: "67" },
    { accountNumber: 1787, side: "C", amountCents: 3_800, taxCode: "RC13B_EU", vatKz: "46", vatBaseCents: 20_000 },
    { accountNumber: 1600, side: "C", amountCents: 20_000 },
  ]);
  // Innergemeinschaftlicher Erwerb 19 %: Kz 89 mit Steuer, Vorsteuer Kz 61.
  await book(soll.orgId, 5, 15, [
    { accountNumber: 3400, side: "D", amountCents: 30_000, taxCode: "IGE19" },
    { accountNumber: 1574, side: "D", amountCents: 5_700, taxCode: "IGE19", vatKz: "61" },
    { accountNumber: 1774, side: "C", amountCents: 5_700, taxCode: "IGE19", vatKz: "89", vatBaseCents: 30_000 },
    { accountNumber: 1600, side: "C", amountCents: 30_000 },
  ]);
  // EU-Leistung (Kz 21) und § 13b-Umsatz des leistenden Unternehmers (Kz 60).
  await book(soll.orgId, 5, 17, [
    { accountNumber: 1400, side: "D", amountCents: 40_000 },
    { accountNumber: 8336, side: "C", amountCents: 15_000, taxCode: "UST0_IG_LEISTUNG", vatKz: "21", vatBaseCents: 15_000 },
    { accountNumber: 8400, side: "C", amountCents: 25_000, taxCode: "UST0_13B", vatKz: "60", vatBaseCents: 25_000 },
  ]);
  // Andere § 13b-Leistung (Kz 84 mit Steuer auf dem USt-Konto) und eine reine Steuerzeile Kz 85.
  await book(soll.orgId, 5, 18, [
    { accountNumber: 4900, side: "D", amountCents: 10_000, taxCode: "RC13B_OTHER" },
    { accountNumber: 1577, side: "D", amountCents: 1_900, taxCode: "RC13B_OTHER", vatKz: "67" },
    { accountNumber: 1787, side: "C", amountCents: 1_900, taxCode: "RC13B_OTHER", vatKz: "84", vatBaseCents: 10_000 },
    { accountNumber: 1600, side: "C", amountCents: 10_000 },
  ]);
  await book(soll.orgId, 5, 19, [
    { accountNumber: 1577, side: "D", amountCents: 500, taxCode: "RC13B_OTHER", vatKz: "67" },
    { accountNumber: 1787, side: "C", amountCents: 500, taxCode: "RC13B_OTHER", vatKz: "85" },
  ]);
  // Innergemeinschaftlicher Erwerb 7 %: Kz 93 mit Steuer, Vorsteuer Kz 61.
  await book(soll.orgId, 5, 20, [
    { accountNumber: 3400, side: "D", amountCents: 10_000, taxCode: "IGE7" },
    { accountNumber: ige7In, side: "D", amountCents: 700, taxCode: "IGE7", vatKz: "61" },
    { accountNumber: ige7Out, side: "C", amountCents: 700, taxCode: "IGE7", vatKz: "93", vatBaseCents: 10_000 },
    { accountNumber: 1600, side: "C", amountCents: 10_000 },
  ]);
  // Einfuhrumsatzsteuer (Kz 62).
  await book(soll.orgId, 5, 16, [
    { accountNumber: 1588, side: "D", amountCents: 1_234, taxCode: "EUST", vatKz: "62" },
    { accountNumber: 1200, side: "C", amountCents: 1_234 },
  ]);
  // Grenzen: letzter Tag April und erster Tag Juni zählen nicht zum Mai.
  for (const [m, d] of [
    [4, 30],
    [6, 1],
  ] as const) {
    await book(soll.orgId, m, d, [
      { accountNumber: 1400, side: "D", amountCents: 11_900 },
      { accountNumber: 8400, side: "C", amountCents: 10_000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1_900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10_000 },
    ]);
  }
}, 180_000);

describe("Soll-Monat Mai: Goldtest", () => {
  it("jede Kennzahl = Summe der Kz-Zeilen des Zeitraums, Steuer je Kennzahl", async () => {
    const r = await report(soll.orgId, "05");
    const expected = await baseSumsFromDb(soll.orgId, day(5, 1), day(6, 1));
    for (const [n, base] of expected) expect(kz(r, n).baseCents, `Kz ${n}`).toBe(base);
    expect(r.kz.map((k) => k.kz)).toEqual([...expected.keys()].sort((a, b) => a - b));

    expect(kz(r, 81)).toEqual({ kz: 81, baseCents: 20_000, taxCents: 3_800 });
    expect(kz(r, 86)).toEqual({ kz: 86, baseCents: 20_000, taxCents: 1_400 });
    expect(kz(r, 41)).toEqual({ kz: 41, baseCents: 50_000, taxCents: 0 });
    expect(kz(r, 43)).toEqual({ kz: 43, baseCents: 30_000, taxCents: 0 });
    expect(kz(r, 45)).toEqual({ kz: 45, baseCents: 40_000, taxCents: 0 });
    expect(kz(r, 46)).toEqual({ kz: 46, baseCents: 20_000, taxCents: 3_800 });
    expect(kz(r, 89)).toEqual({ kz: 89, baseCents: 30_000, taxCents: 5_700 });
    expect(kz(r, 21)).toEqual({ kz: 21, baseCents: 15_000, taxCents: 0 });
    expect(kz(r, 60)).toEqual({ kz: 60, baseCents: 25_000, taxCents: 0 });
    expect(kz(r, 84)).toEqual({ kz: 84, baseCents: 10_000, taxCents: 1_900 });
    expect(kz(r, 85)).toEqual({ kz: 85, baseCents: 0, taxCents: 500 });
    expect(kz(r, 93)).toEqual({ kz: 93, baseCents: 10_000, taxCents: 700 });
    expect(kz(r, 66).taxCents).toBe(1_900);
    expect(kz(r, 67).taxCents).toBe(3_800 + 1_900 + 500);
    expect(kz(r, 61).taxCents).toBe(5_700 + 700);
    expect(kz(r, 62).taxCents).toBe(1_234);
  });

  it("Formularzeilen: 37 = Σ Steuer, 45 = 37 − Vorsteuer, 48 = 45, Kz 39 = 0, Kz 83 = 48", async () => {
    const r = await report(soll.orgId, "05");
    expect(line(r, 13)).toMatchObject({ kz: 81, baseCents: 20_000, baseEuro: 200, taxCents: 3_800 });
    expect(line(r, 14)).toMatchObject({ kz: 86, baseCents: 20_000, baseEuro: 200, taxCents: 1_400 });
    expect(line(r, 19)).toMatchObject({ kz: 41, baseEuro: 500, taxCents: null });
    expect(line(r, 22)).toMatchObject({ kz: 43, baseEuro: 300 });
    expect(line(r, 36)).toMatchObject({ kz: 45, baseEuro: 400 });
    expect(line(r, 25)).toMatchObject({ kz: 89, baseEuro: 300, taxCents: 5_700 });
    expect(line(r, 30)).toMatchObject({ kz: 46, taxKz: 47, baseEuro: 200, taxCents: 3_800 });
    expect(line(r, 26)).toMatchObject({ kz: 93, baseEuro: 100, taxCents: 700 });
    expect(line(r, 32)).toMatchObject({ kz: 84, taxKz: 85, baseEuro: 100, taxCents: 2_400 });
    expect(line(r, 34)).toMatchObject({ kz: 60, baseEuro: 250 });
    expect(line(r, 35)).toMatchObject({ kz: 21, baseEuro: 150 });
    expect(line(r, 37).taxCents).toBe(3_800 + 1_400 + 5_700 + 700 + 3_800 + 2_400);
    expect(line(r, 38).taxCents).toBe(1_900);
    expect(line(r, 39).taxCents).toBe(6_400);
    expect(line(r, 40).taxCents).toBe(1_234);
    expect(line(r, 41).taxCents).toBe(6_200);
    expect(line(r, 45).taxCents).toBe(17_800 - 15_734);
    expect(line(r, 48).taxCents).toBe(2_066);
    expect(r.kz39Cents).toBe(0);
    expect(line(r, 49).taxCents).toBe(0);
    expect(r.kz83Cents).toBe(2_066);
    expect(line(r, 50).taxCents).toBe(2_066);
    // Zeile 23 (Kz 48) bleibt leer (§ 19 UStG ohne Kennzahl im Journal).
    expect(line(r, 23)).toMatchObject({ kz: 48, baseCents: null, notReported: true });
  });

  it("Kopf, Fälligkeit, Werte-Hash reproduzierbar, Schlüssel nach Zeile und Kennzahl", async () => {
    const r = await report(soll.orgId, "05");
    expect(r).toMatchObject({ year: Y, period: "05", formYear: FORM, vatPeriod: "MONTH", taxation: "SOLL", partial: false, from: `${Y}-05-01`, to: `${Y}-05-31` });
    expect(r.header).toEqual({ disclaimer: "Vorerfassung, verbindlich ist die Buchführung der Kanzlei", partialWarning: null });
    expect(r.due).toBe(vatReturnDue(Y, "05", false).toISOString().slice(0, 10));
    expect(r.due).toBe(`${Y}-06-10`);
    expect(r.complete).toBe(true);
    expect(r.values["Z13.Kz81"]).toBe(20_000);
    expect(r.values["Z13.Steuer"]).toBe(3_800);
    expect(r.values["Z30.Kz46"]).toBe(20_000);
    expect(r.values["Z30.Kz47"]).toBe(3_800);
    expect(r.values["Z32.Kz85"]).toBe(2_400);
    expect(r.values["Z35.Kz21"]).toBe(15_000);
    expect(r.values["Z50.Kz83"]).toBe(2_066);
    expect(r.values["Z49.Kz39"]).toBe(0);
    expect(Object.keys(r.values).some((k) => k.includes("Kz48"))).toBe(false);
    expect(r.valuesSha256).toBe(valuesSha256(r.values));
    expect((await report(soll.orgId, "05")).valuesSha256).toBe(r.valuesSha256);
    expect(r.notices.map((n) => n.code)).not.toContain("IST_TIMING_UNRESOLVED");
  });

  it("Monatsgrenzen: 30.04. zählt im April, 01.06. im Juni", async () => {
    expect(kz(await report(soll.orgId, "04"), 81).baseCents).toBe(10_000);
    expect(kz(await report(soll.orgId, "06"), 81).baseCents).toBe(10_000);
  });

  it("Storno im Zeitraum hebt die Kennzahl auf (Summe der Zeilen)", async () => {
    const id = await book(soll.orgId, 9, 3, [
      { accountNumber: 1400, side: "D", amountCents: 11_900 },
      { accountNumber: 8400, side: "C", amountCents: 10_000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1_900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10_000 },
    ]);
    const { reverseJournalEntryWithinTx } = await import("@/domain/accounting/journal/write");
    await withChangeLogRetry(() => dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, soll.orgId, id, { actor: "tester", now: NOW, reason: "Testkorrektur" })));
    const r = await report(soll.orgId, "09");
    expect(kz(r, 81)).toEqual({ kz: 81, baseCents: 0, taxCents: 0 });
    expect(r.kz83Cents).toBe(0);
  });
});

describe("Formularwert volle Euro", () => {
  it("1.234,99 EUR -> 1.234 mit Kennzeichen, Cent daneben; negativ Richtung 0", async () => {
    await book(soll.orgId, 7, 2, [
      { accountNumber: 1400, side: "D", amountCents: 123_499 },
      { accountNumber: 8120, side: "C", amountCents: 123_499, taxCode: "UST0_AUSFUHR", vatKz: "43", vatBaseCents: 123_499 },
    ]);
    const r = await report(soll.orgId, "07");
    expect(line(r, 22)).toMatchObject({ baseCents: 123_499, baseEuro: 1_234 });
    expect(r.rounding).toMatchObject({ base: "TRUNCATE", verified: false });
    expect(r.notices.map((n) => n.code)).toContain("ROUNDING_UNVERIFIED");
    expect(truncateToEuro(-123_499)).toBe(-1_234);
    expect(truncateToEuro(-99)).toBe(0);
  });
});

describe("Ist-Versteuerung", () => {
  it("Kz 81 erst mit Zahlung; Skonto mindert Bemessungsgrundlage und Steuer", async () => {
    const a = await mkPostingInvoice(ist, at(3, 2));
    const b = await mkPostingInvoice(ist, at(3, 3), { skonto: true });
    await runPostingTasks({ orgId: ist.orgId, now: at(3, 4) });
    const march = await report(ist.orgId, "03");
    expect(kz(march, 81)).toEqual({ kz: 81, baseCents: 0, taxCents: 0 });
    expect(march.kz83Cents).toBe(0);

    await pay(ist, a.id, a.grossCents, at(4, 5));
    await pay(ist, b.id, 11_662, at(3, 10), { applySkonto: true });
    await runPostingTasks({ orgId: ist.orgId, now: at(4, 6) });
    const marchPaid = await report(ist.orgId, "03");
    expect(kz(marchPaid, 81)).toEqual({ kz: 81, baseCents: 9_800, taxCents: 1_862 });
    const april = await report(ist.orgId, "04");
    expect(kz(april, 81)).toEqual({ kz: 81, baseCents: 10_000, taxCents: 1_900 });
    expect(april.taxation).toBe("IST");
  });

  it("Ist + Kz 45 ≠ 0 -> Kennzeichen IST_TIMING_UNRESOLVED; ohne Kz 45/60 kein Kennzeichen", async () => {
    await book(ist.orgId, 5, 7, [
      { accountNumber: 1400, side: "D", amountCents: 40_000 },
      { accountNumber: 8338, side: "C", amountCents: 40_000, taxCode: "UST0_NICHT_STEUERBAR", vatKz: "45", vatBaseCents: 40_000 },
    ]);
    const r = await report(ist.orgId, "05");
    expect(r.notices.find((n) => n.code === "IST_TIMING_UNRESOLVED")?.text).toContain("Kz 45 und Kz 60");
    expect((await report(ist.orgId, "04")).notices.map((n) => n.code)).not.toContain("IST_TIMING_UNRESOLVED");
  });
});

describe("Hinweise und Klärposten", () => {
  it("Kleinunternehmer-Zeilen im Zeitraum -> fester Hinweis, Kz 48 nicht befüllt", async () => {
    await book(soll.orgId, 8, 4, [
      { accountNumber: 1400, side: "D", amountCents: 5_000 },
      { accountNumber: 8400, side: "C", amountCents: 5_000, taxCode: "UST0_KU" },
    ]);
    const r = await report(soll.orgId, "08");
    expect(r.notices.find((n) => n.code === "KU_NOT_REPORTED")?.text).toBe("Umsätze nach § 19 UStG (Zeile 23, Kz 48) nicht ausgewiesen");
    expect(line(r, 23).baseCents).toBeNull();
    expect(r.complete).toBe(true);
  });

  it("Kennzahl ohne Formularzeile -> Klärposten, nie Standardzeile", async () => {
    const id = await book(soll.orgId, 10, 6, [
      { accountNumber: 1400, side: "D", amountCents: 7_000 },
      { accountNumber: 8400, side: "C", amountCents: 7_000, vatKz: "48", vatBaseCents: 7_000 },
    ]);
    const r = await report(soll.orgId, "10");
    expect(r.complete).toBe(false);
    expect(r.clarifications).toEqual([{ code: "KZ_NOT_IN_FORM", text: "Kennzahl nicht in der Formulartabelle, Buchung prüfen", kz: 48, journalEntryId: id }]);
    expect(line(r, 23).baseCents).toBeNull();
    expect(r.values).not.toHaveProperty("Z23.Kz48");
  });

  /** Rechnungsbuchung (Herkunft INVOICE) zu einer Entwurfsrechnung mit Leistungsdatum. */
  async function invoiceEntry(m: number, d: number, delivered: Date, kzLine: JournalLineDraft): Promise<string> {
    const draft = await createDraftInvoice(soll.orgId, { ...invoiceInput(soll, at(m, d)), deliveryDate: delivered }, { now: at(m, d) });
    await book(soll.orgId, m, d, [{ accountNumber: 1400, side: "D", amountCents: kzLine.amountCents }, kzLine], {
      origin: "INVOICE",
      originId: draft.id,
      idempotencyKey: null,
      reason: null,
    });
    return draft.id;
  }
  const igl = (cents: number): JournalLineDraft => ({ accountNumber: 8125, side: "C", amountCents: cents, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: cents });

  it("Kz 41 (§ 18b Satz 2): Lieferung 20.10., Rechnung 03.11. -> kein Hinweis; Rechnung 05.12. -> spätestens November", async () => {
    await invoiceEntry(11, 3, at(10, 20), igl(60_000));
    const nov = await report(soll.orgId, "11");
    expect(nov.notices.filter((x) => x.code === "INVOICE_AFTER_FOLLOWING_MONTH" || x.code === "DELIVERY_PERIOD_DIFFERS")).toEqual([]);
    expect(kz(nov, 41).baseCents).toBe(60_000);

    await invoiceEntry(12, 5, at(10, 20), igl(30_000));
    const dec = await report(soll.orgId, "12");
    const n = dec.notices.filter((x) => x.code === "INVOICE_AFTER_FOLLOWING_MONTH");
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ kz: 41, targetPeriod: `${Y}-11` });
    expect(n[0].text).toContain("spätestens");
    expect(n[0].text).toContain("§ 18b Satz 2 UStG");
    expect(dec.notices.map((x) => x.code)).not.toContain("DELIVERY_PERIOD_DIFFERS");
  });

  it("Kz 21 (§ 18b Satz 3): Ausführung im Oktober, Rechnung im November -> Hinweis Zeitraum der Ausführung", async () => {
    await invoiceEntry(11, 10, at(10, 28), { accountNumber: 8336, side: "C", amountCents: 8_000, taxCode: "UST0_IG_LEISTUNG", vatKz: "21", vatBaseCents: 8_000 });
    const n = (await report(soll.orgId, "11")).notices.filter((x) => x.code === "DELIVERY_PERIOD_DIFFERS");
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ kz: 21, targetPeriod: `${Y}-10` });
    expect(n[0].text).toContain("Zeitraum der Ausführung");
  });

  it("laufender Zeitraum -> Hinweis; Zeitraum vor Buchführungsbeginn -> Hinweis", async () => {
    expect((await report(soll.orgId, "12", { now: at(12, 15) })).notices.map((n) => n.code)).toContain("PERIOD_NOT_ENDED");
    const late = await setupAccountingOrg({ year: Y, start: `${Y}-03-15`, enabled: true, name: "USt-VA Spätstart" });
    const r = await getVatReturn(late.orgId, { year: Y, period: "Q1", formYear: FORM, now: NOW });
    expect(r.vatPeriod).toBe("QUARTER");
    expect(r.partial).toBe(true);
    expect(r.header.partialWarning).toBe("unvollständig, nicht zur Abgabe");
    expect(r.notices.map((n) => n.code)).toContain("PERIOD_BEFORE_START");
  });

  it("Formularjahr ohne Tabelle -> nur Kennzahlen, Hinweis FORM_YEAR_MISSING", async () => {
    const r = await report(soll.orgId, "05", { formYear: 2999 });
    expect(r.lines).toEqual([]);
    expect(r.kz83Cents).toBeNull();
    expect(r.notices.map((n) => n.code)).toContain("FORM_YEAR_MISSING");
    expect(r.values["Kz81.Bemessung"]).toBe(20_000);
  });
});

describe("Schutz", () => {
  it("Zeitraumschlüssel muss zur Zeitraumart passen; ungültige Eingaben -> VALIDATION", async () => {
    expect(await code(report(soll.orgId, "Q2"))).toBe("VALIDATION");
    expect(await code(report(soll.orgId, "13"))).toBe("VALIDATION");
    expect(await code(getVatReturn(soll.orgId, { year: 1999, period: "01", now: NOW }))).toBe("VALIDATION");
  });

  it("ohne Voranmeldung (NONE) -> VALIDATION; fremde Firma ohne Buchhaltung -> NOT_SET_UP; ausgeschaltet -> NOT_ENABLED", async () => {
    const none = await setupAccountingOrg({ year: Y, enabled: true, name: "USt-VA ohne" });
    await setFiscalYearVat(none.orgId, Y, { vatPeriod: "NONE", permanentExtension: false }, "tester", { now: NOW });
    expect(await code(getVatReturn(none.orgId, { year: Y, period: "01", formYear: FORM, now: NOW }))).toBe("VALIDATION");
    const off = await setupAccountingOrg({ year: Y, enabled: false, name: "USt-VA aus" });
    expect(await code(getVatReturn(off.orgId, { year: Y, period: "Q1", formYear: FORM, now: NOW }))).toBe("NOT_ENABLED");
    const plain = await dbInternal.organization.create({ data: { legalName: "Ohne Buchhaltung", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    expect(await code(getVatReturn(plain.id, { year: Y, period: "01", formYear: FORM, now: NOW }))).toBe("NOT_SET_UP");
    expect(await code(getVatReturn(soll.orgId, { year: Y + 3, period: "01", formYear: FORM, now: NOW }))).toBe("FISCAL_YEAR_MISSING");
  });
});
