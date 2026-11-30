/**
 * Sondervorauszahlung und USt-Einstellungen je Jahr: Kz 39 im Dezember bei monatlicher Voranmeldung mit Dauerfrist,
 * Fälligkeit 10.02., Quartal ohne Sondervorauszahlung, Vorschlag 1/11 aus vollständigem Vorjahr, PARTIAL -> Eingabe,
 * Sperre nach markierter Meldung, ChangeLog, Rückfall auf die Einstellung der Firma. Testjahre 2483–2484.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { AccountingError } from "@/domain/accounting/errors";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import type { JournalLineDraft } from "@/domain/accounting/journal/draft";
import { createFiscalYear, getFiscalYearVat, setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getSpecialPrepayment, oneEleventh } from "@/domain/accounting/report/vat/prepayment";
import { setupAccountingOrg } from "../helpers/accounting";

const Y = 2483;
const FORM = 2026;
const NOW = new Date("2484-03-01T10:00:00.000Z");

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

async function book(orgId: string, year: number, m: number, d: number, lines: JournalLineDraft[]): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction((tx) =>
      writeJournalEntryWithinTx(
        tx,
        orgId,
        {
          origin: "IMPORT",
          documentDate: berlinMidnight(year, m, d),
          bookingDate: berlinMidnight(year, m, d),
          text: "Testbuchung",
          reason: "Testbuchung für die Sondervorauszahlung",
          idempotencyKey: `t9s-${randomUUID()}`,
          lines,
        },
        { actor: "tester", now: NOW },
      ),
    ),
  );
}

const sale19 = (netCents: number, taxCents: number): JournalLineDraft[] => [
  { accountNumber: 1400, side: "D", amountCents: netCents + taxCents },
  { accountNumber: 8400, side: "C", amountCents: netCents, taxCode: "UST19" },
  { accountNumber: 1776, side: "C", amountCents: taxCents, taxCode: "UST19", vatKz: "81", vatBaseCents: netCents },
];
const input19 = (netCents: number, taxCents: number): JournalLineDraft[] => [
  { accountNumber: 4900, side: "D", amountCents: netCents, taxCode: "VST19" },
  { accountNumber: 1576, side: "D", amountCents: taxCents, taxCode: "VST19", vatKz: "66" },
  { accountNumber: 1600, side: "C", amountCents: netCents + taxCents },
];

let full: string;
let partial: string;

beforeAll(async () => {
  full = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Vollständig" })).orgId;
  await setFiscalYearVat(full, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 5_000 }, "tester", { now: NOW });
  await createFiscalYear(full, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
  // Vorjahr: Januar USt 19.000, Dezember Vorsteuer 1.000 -> Summe Zeile 48 = 18.000.
  await book(full, Y, 1, 20, sale19(100_000, 19_000));
  await book(full, Y, 12, 5, input19(5_263, 1_000));

  partial = (await setupAccountingOrg({ year: Y, start: `${Y}-03-01`, enabled: true, name: "SVZ Teiljahr" })).orgId;
  await createFiscalYear(partial, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
}, 180_000);

describe("Dauerfrist monatlich", () => {
  it("Dezember: Kz 39 = festgesetzte Sondervorauszahlung, Kz 83 = Zeile 48 − Kz 39, Fälligkeit 10.02. des Folgejahres", async () => {
    const r = await getVatReturn(full, { year: Y, period: "12", formYear: FORM, now: NOW });
    const z = (n: number) => r.lines.find((l) => l.line === n)?.taxCents;
    expect(z(48)).toBe(-1_000);
    expect(r.kz39Cents).toBe(5_000);
    expect(z(49)).toBe(5_000);
    expect(r.kz83Cents).toBe(-6_000);
    expect(r.values["Z49.Kz39"]).toBe(5_000);
    expect(r.due).toBe(`${Y + 1}-02-10`);
    expect(r.permanentExtension).toBe(true);
  });

  it("andere Monate ohne Kz 39; Fälligkeit einen Monat später", async () => {
    const r = await getVatReturn(full, { year: Y, period: "01", formYear: FORM, now: NOW });
    expect(r.kz39Cents).toBe(0);
    expect(r.kz83Cents).toBe(19_000);
    expect(r.due).toBe(`${Y}-03-10`);
  });

  it("Vorschlag aus vollständigem Vorjahr: 1/11 × (Σ Kz 83 + Kz 39 Vorjahr), Fälligkeit 10.02., Anrechnung Dezember", async () => {
    await setFiscalYearVat(full, Y + 1, { vatPeriod: "MONTH", permanentExtension: true }, "tester", { now: NOW });
    const s = await getSpecialPrepayment(full, Y + 1, { formYear: FORM, now: NOW });
    // Σ Kz 83 2483 = 19.000 − 1.000 − 5.000 = 13.000; + Kz 39 5.000 = 18.000 Cent; 18.000 / 11 = 1.636,36 Cent -> volle Euro 1.600 Cent.
    expect(s.suggestion).toEqual({ priorYear: Y, formYear: FORM, line8Cents: 18_000, cents: 1_600 });
    expect(s.suggestionMissing).toBeNull();
    expect(s).toMatchObject({ required: true, storedCents: null, due: `${Y + 1}-02-10`, credit: { period: "12", kz: 39, cents: null } });
    expect(s.rounding.verified).toBe(false);

    // Festgesetzter Wert nur in vollen Euro (Kz 38 ohne Cent-Spalte).
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_636 }, "tester", { now: NOW }))).toBe("VALIDATION");
    await setFiscalYearVat(full, Y + 1, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_600 }, "tester", { now: NOW });
    const stored = await getSpecialPrepayment(full, Y + 1, { formYear: FORM, now: NOW });
    expect(stored.storedCents).toBe(1_600);
    expect(stored.credit).toEqual({ period: "12", kz: 39, cents: 1_600 });
    const dec = await getVatReturn(full, { year: Y + 1, period: "12", formYear: FORM, now: NOW });
    expect(dec.kz39Cents).toBe(1_600);
    expect(dec.kz83Cents).toBe(-1_600);
  });

  it("Überschuss im Vorjahr ergibt 0; Vorjahr noch nicht beendet -> Eingabe", async () => {
    expect(oneEleventh(BigInt(-5_000))).toBe(BigInt(0));
    expect(oneEleventh(BigInt(10))).toBe(BigInt(0));
    expect(oneEleventh(BigInt(1_099))).toBe(BigInt(0));
    expect(oneEleventh(BigInt(1_100))).toBe(BigInt(100));
    // Beispiel Review: Zeile 8 = 44.000,50 EUR -> 4.000,00 EUR (nicht 4.000,04).
    expect(oneEleventh(BigInt(4_400_050))).toBe(BigInt(400_000));
    const early = await getSpecialPrepayment(full, Y + 1, { formYear: FORM, now: new Date(`${Y}-12-20T10:00:00.000Z`) });
    expect(early.suggestion).toBeNull();
    expect(early.suggestionMissing).toEqual({ text: "Vorjahr unvollständig", detail: "PRIOR_YEAR_NOT_ENDED" });
  });

  it("Sondervorauszahlung im Dezember nicht erfasst -> Hinweis, Kz 39 = 0", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ ohne Wert" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: true }, "tester", { now: NOW });
    const r = await getVatReturn(o, { year: Y, period: "12", formYear: FORM, now: NOW });
    expect(r.kz39Cents).toBe(0);
    expect(r.notices.map((n) => n.code)).toContain("SPECIAL_PREPAYMENT_MISSING");
  });
});

describe("Quartal", () => {
  it("vierteljährlich mit Dauerfrist: keine Sondervorauszahlung, Kz 39 = 0 im 4. Quartal, Fälligkeit +1 Monat", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Quartal" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "QUARTER", permanentExtension: true }, "tester", { now: NOW });
    await book(o, Y, 11, 3, sale19(10_000, 1_900));
    const r = await getVatReturn(o, { year: Y, period: "Q4", formYear: FORM, now: NOW });
    expect(r.kz39Cents).toBe(0);
    expect(r.kz83Cents).toBe(1_900);
    expect(r.due).toBe(`${Y + 1}-02-10`);
    const s = await getSpecialPrepayment(o, Y, { formYear: FORM, now: NOW });
    expect(s).toMatchObject({ required: false, due: null, credit: null });
  });
});

describe("Vorjahr unvollständig", () => {
  it("PARTIAL-Vorjahr -> kein Vorschlag, Eingabe nötig", async () => {
    expect((await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: partial, year: Y } }, select: { completeness: true } })).completeness).toBe("PARTIAL");
    await setFiscalYearVat(partial, Y + 1, { vatPeriod: "MONTH", permanentExtension: true }, "tester", { now: NOW });
    const s = await getSpecialPrepayment(partial, Y + 1, { formYear: FORM, now: NOW });
    expect(s.suggestion).toBeNull();
    expect(s.suggestionMissing).toEqual({ text: "Vorjahr unvollständig", detail: "PRIOR_YEAR_PARTIAL" });
    expect(s.required).toBe(true);
  });

  it("kein Vorjahr -> PRIOR_YEAR_MISSING; Formularjahr fehlt -> FORM_YEAR_MISSING", async () => {
    expect((await getSpecialPrepayment(full, Y, { formYear: FORM, now: NOW })).suggestionMissing?.detail).toBe("PRIOR_YEAR_MISSING");
    expect((await getSpecialPrepayment(full, Y + 1, { now: NOW })).suggestionMissing?.detail).toBe("FORM_YEAR_MISSING");
  });
});

describe("USt-Einstellungen je Jahr", () => {
  it("Rückfall auf die Einstellung der Firma, solange am Jahr nichts gespeichert ist", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Rückfall" })).orgId;
    expect(await getFiscalYearVat(o, Y)).toMatchObject({ vatPeriod: "QUARTER", permanentExtension: false, specialPrepaymentCents: null, fromSettings: { vatPeriod: true, permanentExtension: true }, locked: false });
  });

  it("ChangeLog FISCAL_YEAR/VAT_SETTINGS mit altem und neuem Stand", async () => {
    const fy = await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: full, year: Y } }, select: { id: true } });
    const log = await dbInternal.changeLog.findMany({ where: { orgId: full, entity: "FISCAL_YEAR", entityId: fy.id, action: "VAT_SETTINGS" }, select: { actor: true, diffJson: true } });
    expect(log).toHaveLength(1);
    expect(log[0].actor).toBe("tester");
    expect(JSON.parse(log[0].diffJson)).toMatchObject({
      year: Y,
      from: { vatPeriod: null, permanentExtension: null, specialPrepaymentCents: null },
      to: { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 5_000 },
    });
  });

  it("ungültige Kombinationen -> VALIDATION; fehlendes Jahr -> FISCAL_YEAR_MISSING; ausgeschaltet -> NOT_ENABLED", async () => {
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "NONE", permanentExtension: true }, "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "QUARTER", permanentExtension: true, specialPrepaymentCents: 100 }, "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: -1 }, "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 2_147_483_648 }, "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(full, Y + 1, { vatPeriod: "WEEK", permanentExtension: false }, "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(full, Y + 2, { vatPeriod: "MONTH", permanentExtension: false }, "tester"))).toBe("FISCAL_YEAR_MISSING");
    const off = (await setupAccountingOrg({ year: Y, enabled: false, name: "SVZ aus" })).orgId;
    expect(await code(setFiscalYearVat(off, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester"))).toBe("NOT_ENABLED");
    expect(await code(getSpecialPrepayment(off, Y))).toBe("NOT_ENABLED");
  });

  it("nach markierter USt-Meldung des Jahres gesperrt (VAT_PERIOD_LOCKED); gleicher Stand bleibt erlaubt", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Sperre" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: NOW });
    await dbInternal.taxReportSnapshot.create({
      data: { orgId: o, kind: "USTVA", year: Y, periodKey: "01", formVersion: "2026", valuesJson: "{}", valuesSha256: "0".repeat(64), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
      select: { id: true },
    });
    expect(await code(setFiscalYearVat(o, Y, { vatPeriod: "QUARTER", permanentExtension: false }, "tester"))).toBe("VAT_PERIOD_LOCKED");
    expect(await code(setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: true }, "tester"))).toBe("VAT_PERIOD_LOCKED");
    expect(await setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester")).toMatchObject({ vatPeriod: "MONTH", locked: true });
    // Andere Jahre bleiben frei.
    await createFiscalYear(o, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
    expect(await setFiscalYearVat(o, Y + 1, { vatPeriod: "QUARTER", permanentExtension: false }, "tester")).toMatchObject({ vatPeriod: "QUARTER", locked: false });
  });

  it("nach Sperre: Jahr ohne eigene Werte darf den wirksamen Stand der Firma festschreiben, aber nicht ändern", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Sperre Rückfall" })).orgId;
    await dbInternal.taxReportSnapshot.create({
      data: { orgId: o, kind: "USTVA", year: Y, periodKey: "Q1", formVersion: "2026", valuesJson: "{}", valuesSha256: "0".repeat(64), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
      select: { id: true },
    });
    expect(await code(setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester"))).toBe("VAT_PERIOD_LOCKED");
    expect(await setFiscalYearVat(o, Y, { vatPeriod: "QUARTER", permanentExtension: false }, "tester")).toMatchObject({ vatPeriod: "QUARTER", locked: true, fromSettings: { vatPeriod: false, permanentExtension: false } });
  });

  it("nach markierter Sondervorauszahlung (SVZ) ebenfalls gesperrt", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Sperre SVZ" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 }, "tester", { now: NOW });
    await dbInternal.taxReportSnapshot.create({
      data: { orgId: o, kind: "SVZ", year: Y, periodKey: "SVZ", formVersion: "2026", valuesJson: "{}", valuesSha256: "0".repeat(64), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
      select: { id: true },
    });
    expect(await code(setFiscalYearVat(o, Y, { vatPeriod: "QUARTER", permanentExtension: true }, "tester"))).toBe("VAT_PERIOD_LOCKED");
    expect((await getFiscalYearVat(o, Y)).locked).toBe(true);
  });

  it("Ruling P7: nach Sperre bleibt die Sondervorauszahlung bei abweichender Festsetzung änderbar, nur mit Begründung", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "SVZ Festsetzung" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 }, "tester", { now: NOW });
    await dbInternal.taxReportSnapshot.create({
      data: { orgId: o, kind: "USTVA", year: Y, periodKey: "01", formVersion: "2026", valuesJson: "{}", valuesSha256: "0".repeat(64), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
      select: { id: true },
    });
    const svz = (cents: number, reason?: string) => ({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: cents, ...(reason ? { reason } : {}) });
    expect(await code(setFiscalYearVat(o, Y, svz(1_200), "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(o, Y, svz(1_200, "kurz"), "tester"))).toBe("VALIDATION");
    expect(await code(setFiscalYearVat(o, Y, { ...svz(1_200, "Festsetzung des Finanzamts weicht ab"), permanentExtension: false, specialPrepaymentCents: undefined }, "tester"))).toBe(
      "VAT_PERIOD_LOCKED",
    );
    const r = await setFiscalYearVat(o, Y, svz(1_200, "Festsetzung des Finanzamts weicht ab"), "tester", { now: NOW });
    expect(r).toMatchObject({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_200, locked: true });
    const fy = await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: o, year: Y } }, select: { id: true } });
    const log = await dbInternal.changeLog.findMany({ where: { orgId: o, entity: "FISCAL_YEAR", entityId: fy.id, action: "VAT_SETTINGS" }, orderBy: { id: "asc" }, select: { diffJson: true } });
    expect(log).toHaveLength(2);
    expect(JSON.parse(log[1].diffJson)).toEqual({
      year: Y,
      from: { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 },
      to: { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_200 },
      reason: "Festsetzung des Finanzamts weicht ab",
      afterSubmission: true,
    });
    expect((await getVatReturn(o, { year: Y, period: "12", formYear: FORM, now: NOW })).kz39Cents).toBe(1_200);
  });
});
