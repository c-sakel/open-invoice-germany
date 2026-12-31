/**
 * Einrichtungsassistent: Seed, Kontenrahmen-Abgleich, Jahre, Eroeffnung, Sperren, Ein-/Ausschalten. Testjahr 2426.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { applyDatevTemplate } from "@/domain/export/datev/mapping";
import { getDatevSettings, saveDatevSettings } from "@/domain/export/datev/settings";
import { DatevError } from "@/domain/export/datev/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { chartRows } from "@/domain/accounting/chart";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { changeBookkeepingStart, completeAccountingSetup, previewAccountingSetup } from "@/domain/accounting/setup";
import { getAccountingStatus, setAccountingEnabled } from "@/domain/accounting/settings";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { setupAccountingOrg } from "../helpers/accounting";

const YEAR = 2426;
const NOW = new Date(Date.UTC(YEAR, 5, 1, 8, 0, 0));
const ENV_ON = { ACCOUNTING_ENABLE: "1" };

function input(over: Record<string, unknown> = {}) {
  return {
    chart: "SKR03",
    bookkeepingStart: `${YEAR}-01-01`,
    years: [{ year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }],
    vatPeriod: "QUARTER",
    permanentExtension: false,
    creditorMode: "COLLECTIVE",
    ...over,
  };
}

async function newOrg(name: string): Promise<string> {
  return (
    await dbInternal.organization.create({
      data: { legalName: name, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
      select: { id: true },
    })
  ).id;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError || e instanceof DatevError) return e.code;
    throw e;
  }
  return "OK";
}

async function book(orgId: string, originId: string, date: Date): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction((tx) =>
      writeJournalEntryWithinTx(
        tx,
        orgId,
        {
          origin: "INVOICE",
          originId,
          documentDate: date,
          bookingDate: date,
          text: "Test",
          lines: [
            { accountNumber: 1400, side: "D", amountCents: 11900 },
            { accountNumber: 8400, side: "C", amountCents: 10000 },
            { accountNumber: 1776, side: "C", amountCents: 1900 },
          ],
        },
        { actor: "test", now: NOW },
      ),
    ),
  );
}

describe("Einrichtung der Buchhaltung", () => {
  it("SKR03: legt Konten und Kategorien an, ein zweiter Lauf nichts doppelt", async () => {
    const orgId = await newOrg("Setup SKR03");
    const first = await completeAccountingSetup(orgId, input(), "tester", { now: NOW });
    const numbered = chartRows("SKR03").filter((r) => r.number !== null).length;
    expect(first.accountsCreated).toBe(numbered);
    expect(first.categoriesCreated).toBe(SYSTEM_CATEGORIES.length);
    expect(first.yearsCreated).toEqual([YEAR]);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(numbered);
    // Kategorie mit Kontenverknuepfung
    const miete = await dbInternal.bookingCategory.findUniqueOrThrow({
      where: { orgId_key: { orgId, key: "MIETE" } },
      select: { ledgerAccount: { select: { number: true } }, system: true },
    });
    expect(miete.ledgerAccount?.number).toBe(4210);
    expect(miete.system).toBe(true);

    // Bezeichnung aendern: ein zweiter Lauf ueberschreibt sie nicht
    await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId, number: 1200 } }, data: { name: "Hausbank" }, select: { id: true } });
    const second = await completeAccountingSetup(orgId, input(), "tester", { now: NOW });
    expect(second.accountsCreated).toBe(0);
    expect(second.categoriesCreated).toBe(0);
    expect(second.yearsCreated).toEqual([]);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(numbered);
    expect(await dbInternal.bookingCategory.count({ where: { orgId } })).toBe(SYSTEM_CATEGORIES.length);
    expect((await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId, number: 1200 } }, select: { name: true } })).name).toBe("Hausbank");

    const settings = await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { chart: true, setupCompletedAt: true, setupBy: true, bookkeepingStart: true } });
    expect(settings.chart).toBe("SKR03");
    expect(settings.setupBy).toBe("tester");
    expect(settings.bookkeepingStart?.getTime()).toBe(berlinMidnight(YEAR, 1, 1).getTime());
    // DATEV-Rahmen wurde mit uebernommen
    const datev = await dbInternal.datevSettings.findUniqueOrThrow({ where: { orgId }, select: { chartOfAccounts: true } });
    expect(datev.chartOfAccounts).toBe("SKR03");
    const log = await dbInternal.changeLog.findMany({ where: { orgId, entity: "ACCOUNTING_SETTINGS", action: "SETUP" }, select: { id: true } });
    expect(log).toHaveLength(2);
  });

  it("DATEV-Rahmen SKR04 und Setup SKR03: CHART_MISMATCH, nichts angelegt", async () => {
    const orgId = await newOrg("Setup Mismatch");
    await applyDatevTemplate(orgId, "SKR04", "tester");
    const preview = await previewAccountingSetup(orgId, input(), { now: NOW });
    expect(preview.chartMismatch).toBe(true);
    expect(preview.canComplete).toBe(false);
    expect(await code(completeAccountingSetup(orgId, input(), "tester", { now: NOW }))).toBe("CHART_MISMATCH");
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.accountingSettings.count({ where: { orgId } })).toBe(0);
    // gleicher Rahmen funktioniert
    await completeAccountingSetup(orgId, input({ chart: "SKR04" }), "tester", { now: NOW });
    expect((await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { chart: true } })).chart).toBe("SKR04");
  });

  it("Jahr ohne Versteuerung wird abgelehnt (E2), ebenso doppelte Jahre und Jahre vor dem Beginn", async () => {
    const orgId = await newOrg("Setup Jahre");
    const twoYears = input({ bookkeepingStart: `${YEAR - 1}-01-01` });
    const preview = await previewAccountingSetup(orgId, twoYears, { now: NOW });
    expect(preview.yearsWithoutTaxation).toEqual([YEAR - 1]);
    expect(preview.canComplete).toBe(false);
    expect(await code(completeAccountingSetup(orgId, twoYears, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(completeAccountingSetup(orgId, input({ years: [{ year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }, { year: YEAR, taxation: "IST", completeness: "COMPLETE" }] }), "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(completeAccountingSetup(orgId, input({ years: [{ year: YEAR - 1, taxation: "SOLL", completeness: "COMPLETE" }, { year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }] }), "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await dbInternal.fiscalYear.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(0);
    // beide Jahre gewaehlt: gueltig
    await completeAccountingSetup(orgId, input({ bookkeepingStart: `${YEAR - 1}-01-01`, years: [{ year: YEAR - 1, taxation: "SOLL", completeness: "COMPLETE" }, { year: YEAR, taxation: "IST", completeness: "COMPLETE" }] }), "tester", { now: NOW });
    const years = await dbInternal.fiscalYear.findMany({ where: { orgId }, select: { year: true, taxation: true }, orderBy: { year: "asc" } });
    expect(years).toEqual([{ year: YEAR - 1, taxation: "SOLL" }, { year: YEAR, taxation: "IST" }]);
  });

  it("Beginn 18.09.: Beginnjahr ist PARTIAL, bei 01.01. gilt die Eingabe", async () => {
    const partial = await setupAccountingOrg({ year: YEAR, start: `${YEAR}-09-18`, name: "Start 18.09." });
    const y = await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: partial.orgId, year: YEAR } }, select: { completeness: true, taxation: true } });
    expect(y).toEqual({ completeness: "PARTIAL", taxation: "SOLL" });
    const full = await setupAccountingOrg({ year: YEAR, name: "Start 01.01." });
    const f = await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: full.orgId, year: YEAR } }, select: { completeness: true } });
    expect(f.completeness).toBe("COMPLETE");
  });

  it("Ist-Versteuerung ohne Konto 'nicht faellig': Vorschau meldet fehlend, Setup ohne Eingabe abgelehnt", async () => {
    const rows = chartRows("SKR03").map((r) => (r.systemKey === "VAT_OUT_NOT_DUE_19" || r.systemKey === "VAT_OUT_NOT_DUE_7" ? { ...r, number: null } : r));
    const orgId = await newOrg("Setup Ist");
    const ist = input({ years: [{ year: YEAR, taxation: "IST", completeness: "COMPLETE" }] });
    const preview = await previewAccountingSetup(orgId, ist, { now: NOW, chartRowsOverride: rows });
    expect(preview.gaps.system.map((g) => g.systemKey).sort()).toEqual(["VAT_OUT_NOT_DUE_19", "VAT_OUT_NOT_DUE_7"]);
    expect(preview.canComplete).toBe(false);
    expect(await code(completeAccountingSetup(orgId, ist, "tester", { now: NOW, chartRowsOverride: rows }))).toBe("VALIDATION");
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(0);

    // Soll-Jahr: die Nicht-faellig-Konten werden nicht gebraucht
    const soll = await previewAccountingSetup(orgId, input(), { now: NOW, chartRowsOverride: rows });
    expect(soll.gaps.system).toEqual([]);

    // mit Eingabe: Konto wird mit Systemschluessel angelegt
    const given = { ...ist, missingAccounts: [{ systemKey: "VAT_OUT_NOT_DUE_19", number: 1766, name: "USt nicht fällig 19 %" }, { systemKey: "VAT_OUT_NOT_DUE_7", number: 1761, name: "USt nicht fällig 7 %" }] };
    await completeAccountingSetup(orgId, given, "tester", { now: NOW, chartRowsOverride: rows });
    const acc = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_systemKey: { orgId, systemKey: "VAT_OUT_NOT_DUE_19" } }, select: { number: true, kind: true, system: true } });
    expect(acc).toEqual({ number: 1766, kind: "TAX", system: true });
  });

  it("Systemkonto mit bereits belegter Nummer: Luecke bleibt offen, Setup abgelehnt", async () => {
    const rows = chartRows("SKR03").map((r) => (r.systemKey === "VAT_OUT_NOT_DUE_19" ? { ...r, number: null } : r));
    const orgId = await newOrg("Setup Nummer belegt");
    const ist = input({
      years: [{ year: YEAR, taxation: "IST", completeness: "COMPLETE" }],
      missingAccounts: [{ systemKey: "VAT_OUT_NOT_DUE_19", number: 8400, name: "Falsch" }, { systemKey: "VAT_OUT_NOT_DUE_7", number: 1761, name: "USt nicht fällig 7 %" }],
    });
    const preview = await previewAccountingSetup(orgId, ist, { now: NOW, chartRowsOverride: rows });
    expect(preview.gaps.system.map((g) => g.systemKey)).toEqual(["VAT_OUT_NOT_DUE_19"]);
    expect(preview.gaps.numberTaken).toEqual([{ systemKey: "VAT_OUT_NOT_DUE_19", number: 8400 }]);
    expect(preview.canComplete).toBe(false);
    expect(await code(completeAccountingSetup(orgId, ist, "tester", { now: NOW, chartRowsOverride: rows }))).toBe("VALIDATION");
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(0);
  });

  it("Zweiter Lauf mit abweichenden Eroeffnungswerten: OPENING_DIFFERS, gleiche Werte bleiben idempotent", async () => {
    const day = `${YEAR}-09-18`;
    const org = await setupAccountingOrg({ year: YEAR, start: day, name: "Eroeffnung abweichend", openingBalances: [{ accountNumber: 1200, cents: 10_000, side: "D" }] });
    const base = { chart: "SKR03", bookkeepingStart: day, years: [{ year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }], vatPeriod: "QUARTER", permanentExtension: false, creditorMode: "COLLECTIVE" };
    expect(await code(completeAccountingSetup(org.orgId, { ...base, openingBalances: [{ accountNumber: 1200, cents: 20_000, side: "D" }] }, "tester", { now: org.now }))).toBe("OPENING_DIFFERS");
    expect(await code(completeAccountingSetup(org.orgId, { ...base, openingBalances: [{ accountNumber: 1200, cents: 10_000, side: "D" }] }, "tester", { now: org.now }))).toBe("OK");
    expect(await dbInternal.journalEntry.count({ where: { orgId: org.orgId } })).toBe(1);
  });

  it("Konto der DATEV-Konfiguration ohne Sachkonto im Rahmen wird abgefragt und mit passender Art angelegt", async () => {
    const orgId = await newOrg("Setup Datev-Konto");
    await applyDatevTemplate(orgId, "SKR03", "tester");
    await saveDatevSettings(orgId, { bankAccount: 1210 }, "tester");
    const preview = await previewAccountingSetup(orgId, input(), { now: NOW });
    expect(preview.gaps.datev).toEqual([{ number: 1210, kind: "MONEY", sources: ["Bankkonto"] }]);
    expect(await code(completeAccountingSetup(orgId, input(), "tester", { now: NOW }))).toBe("VALIDATION");
    await completeAccountingSetup(orgId, input({ missingAccounts: [{ number: 1210, name: "Zweitbank" }] }), "tester", { now: NOW });
    const acc = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId, number: 1210 } }, select: { kind: true, systemKey: true } });
    expect(acc).toEqual({ kind: "MONEY", systemKey: null });
  });

  it("Eroeffnungswerte: eine ausgeglichene Buchung (IMPORT), zweiter Lauf legt keine zweite an", async () => {
    const day = `${YEAR}-09-18`;
    const openingBalances = [
      { accountNumber: 1200, cents: 150_000, side: "D" as const },
      { accountNumber: 1000, cents: 5_000, side: "D" as const },
    ];
    const org = await setupAccountingOrg({ year: YEAR, start: day, openingBalances, name: "Eroeffnung" });
    const entries = await dbInternal.journalEntry.findMany({
      where: { orgId: org.orgId },
      select: { id: true, origin: true, originId: true, text: true, bookingDate: true, documentDate: true, lines: { select: { accountNumber: true, side: true, amountCents: true } } },
    });
    expect(entries).toHaveLength(1);
    const e = entries[0];
    expect(e.origin).toBe("IMPORT");
    expect(e.originId).toBe(`opening:${day}`);
    expect(e.text).toBe("Eröffnung");
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 9, 18).getTime());
    expect(e.documentDate.getTime()).toBe(berlinMidnight(YEAR, 9, 18).getTime());
    const debit = e.lines.filter((l) => l.side === "D").reduce((s, l) => s + l.amountCents, 0);
    const credit = e.lines.filter((l) => l.side === "C").reduce((s, l) => s + l.amountCents, 0);
    expect(debit).toBe(155_000);
    expect(credit).toBe(155_000);
    expect(e.lines.find((l) => l.side === "C")).toMatchObject({ accountNumber: 9000, amountCents: 155_000 });

    // Zweiter Lauf mit denselben Werten (Guard erlaubt unveraenderten Rahmen und Beginn nach der Buchung)
    const again = await completeAccountingSetup(org.orgId, {
      chart: "SKR03",
      bookkeepingStart: day,
      years: [{ year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }],
      vatPeriod: "QUARTER",
      permanentExtension: false,
      creditorMode: "COLLECTIVE",
      openingBalances,
    }, "tester", { now: org.now });
    expect(again.openingExisted).toBe(true);
    expect(again.openingEntryId).toBeNull();
    expect(await dbInternal.journalEntry.count({ where: { orgId: org.orgId } })).toBe(1);
  });

  it("Eroeffnung mit Soll- und Haben-Zeilen: Gegenkonto gleicht die Differenz aus", async () => {
    const org = await setupAccountingOrg({
      year: YEAR,
      start: `${YEAR}-09-18`,
      name: "Eroeffnung Mix",
      openingBalances: [
        { accountNumber: 1200, cents: 100_000, side: "D" },
        { accountNumber: 1600, cents: 30_000, side: "C" },
      ],
    });
    const lines = await dbInternal.journalLine.findMany({ where: { orgId: org.orgId }, select: { accountNumber: true, side: true, amountCents: true } });
    expect(lines.find((l) => l.accountNumber === 9000)).toMatchObject({ side: "C", amountCents: 70_000 });
  });

  it("Fehler bei der Eroeffnung rollt die ganze Einrichtung zurueck (auch Vorlage und DATEV-Rahmen)", async () => {
    const orgId = await newOrg("Setup Rollback");
    const bad = input({ openingBalances: [{ accountNumber: 5555, cents: 100, side: "D" }] });
    expect(await code(completeAccountingSetup(orgId, bad, "tester", { now: NOW }))).toBe("ACCOUNT_UNKNOWN");
    expect(await dbInternal.accountingSettings.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.bookingCategory.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.fiscalYear.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.datevSettings.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.changeLog.count({ where: { orgId } })).toBe(0);
    // ungueltige Eingabe: feste Meldung, nichts geschrieben
    expect(await code(completeAccountingSetup(orgId, { chart: "SKR99" }, "tester", { now: NOW }))).toBe("VALIDATION");
  });

  it("Kontenrahmen und Beginn nach der ersten Buchung gesperrt", async () => {
    const org = await setupAccountingOrg({ year: YEAR, name: "Sperre nach Buchung" });
    await book(org.orgId, "INV-1", berlinMidnight(YEAR, 3, 10));
    const same = input();
    // unveraendert: erlaubt; vatPeriod-Aenderung steht mit Altwert im ChangeLog
    await completeAccountingSetup(org.orgId, { ...same, vatPeriod: "MONTH" }, "tester", { now: NOW });
    const last = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org.orgId, entity: "ACCOUNTING_SETTINGS", action: "SETUP" }, orderBy: { id: "desc" }, select: { diffJson: true } });
    expect(last.diffJson).toContain('"previous":{"creditorMode":"COLLECTIVE","permanentExtension":false,"vatPeriod":"QUARTER"}');
    await completeAccountingSetup(org.orgId, same, "tester", { now: NOW });
    expect(await code(completeAccountingSetup(org.orgId, input({ chart: "SKR04" }), "tester", { now: NOW }))).toBe("CHART_LOCKED");
    expect(await code(completeAccountingSetup(org.orgId, input({ bookkeepingStart: `${YEAR}-02-01` }), "tester", { now: NOW }))).toBe("START_LOCKED");
    // DATEV: Kontenrahmenwechsel gesperrt (Einstellungen und Vorlage)
    expect(await code(saveDatevSettings(org.orgId, { chartOfAccounts: "SKR04" }, "tester"))).toBe("CHART_LOCKED");
    expect(await code(applyDatevTemplate(org.orgId, "SKR04", "tester"))).toBe("CHART_LOCKED");
    // andere DATEV-Einstellungen bleiben aenderbar
    await saveDatevSettings(org.orgId, { consultantNumber: 1234 }, "tester");
    expect((await dbInternal.datevSettings.findUniqueOrThrow({ where: { orgId: org.orgId }, select: { chartOfAccounts: true } })).chartOfAccounts).toBe("SKR03");
  });

  it("USt-Zeitraum/Dauerfrist der Firma nach markierter USt-Meldung eines Jahres ohne eigene Werte gesperrt (VAT_PERIOD_LOCKED)", async () => {
    const org = await setupAccountingOrg({ year: YEAR, name: "Sperre USt Firma" });
    const markUstva = (year: number) =>
      dbInternal.taxReportSnapshot.create({
        data: { orgId: org.orgId, kind: "USTVA", year, periodKey: "Q1", formVersion: "2026", valuesJson: "{}", valuesSha256: "0".repeat(64), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
        select: { id: true },
      });
    await markUstva(YEAR);
    // Jahr ohne eigene Werte übernimmt QUARTER/ohne Dauerfrist aus der Firma: Änderung gesperrt, nichts geschrieben.
    expect(await code(completeAccountingSetup(org.orgId, input({ vatPeriod: "MONTH" }), "tester", { now: NOW }))).toBe("VAT_PERIOD_LOCKED");
    expect(await code(completeAccountingSetup(org.orgId, input({ permanentExtension: true }), "tester", { now: NOW }))).toBe("VAT_PERIOD_LOCKED");
    expect(await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId: org.orgId }, select: { vatPeriod: true, permanentExtension: true } })).toEqual({ vatPeriod: "QUARTER", permanentExtension: false });
    // Gleicher Stand bleibt erlaubt.
    expect(await code(completeAccountingSetup(org.orgId, input(), "tester", { now: NOW }))).toBe("OK");
    // Jahr mit eigenen Werten hängt nicht an der Firma: Änderung erlaubt, das Jahr rechnet weiter mit seinen Werten.
    await dbInternal.fiscalYear.update({ where: { orgId_year: { orgId: org.orgId, year: YEAR } }, data: { vatPeriod: "QUARTER", permanentExtension: false }, select: { id: true } });
    expect(await code(completeAccountingSetup(org.orgId, input({ vatPeriod: "MONTH" }), "tester", { now: NOW }))).toBe("OK");
  });

  it("Rahmenwechsel nach Setup, aber vor der ersten Buchung, ist moeglich (Fehlgriff korrigierbar)", async () => {
    const orgId = await newOrg("Setup Korrektur");
    await completeAccountingSetup(orgId, input(), "tester", { now: NOW });
    await applyDatevTemplate(orgId, "SKR04", "tester", { overwriteEdited: true });
    expect(await code(completeAccountingSetup(orgId, input({ chart: "SKR04" }), "tester", { now: NOW }))).toBe("OK");
    expect((await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { chart: true } })).chart).toBe("SKR04");
  });

  it("Buchfuehrungsbeginn nach der Einrichtung aendern: Jahr wird unvollstaendig und zurueck, nach der ersten Buchung nur noch bis zu deren Tag nach hinten", async () => {
    const orgId = await newOrg("Beginn aendern");
    expect(await code(changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR}-02-01` }, "tester", { now: NOW }))).toBe("NOT_SET_UP");
    await completeAccountingSetup(orgId, input(), "tester", { now: NOW });
    const state = async () => ({
      start: (await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { bookkeepingStart: true } })).bookkeepingStart,
      completeness: (await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId, year: YEAR } }, select: { completeness: true } })).completeness,
    });
    const before = await state();
    expect(before.completeness).toBe("COMPLETE");
    await changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR}-02-01` }, "tester", { now: NOW });
    expect(await state()).toEqual({ start: berlinMidnight(YEAR, 2, 1), completeness: "PARTIAL" });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, action: "BOOKKEEPING_START" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toEqual({ from: `${YEAR}-01-01`, to: `${YEAR}-02-01`, years: [{ year: YEAR, completeness: "PARTIAL" }] });
    await changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR}-01-01` }, "tester", { now: NOW });
    expect(await state()).toEqual(before);

    // Unbekanntes Jahr, Zukunft und Unsinn aendern nichts.
    expect(await code(changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR - 1}-12-01` }, "tester", { now: NOW }))).toBe("FISCAL_YEAR_MISSING");
    expect(await code(changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR + 1}-01-01` }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(changeBookkeepingStart(orgId, { bookkeepingStart: "18.09." }, "tester", { now: NOW }))).toBe("VALIDATION");
    await book(orgId, "INV-1", berlinMidnight(YEAR, 3, 10));
    const change = (day: string) => code(changeBookkeepingStart(orgId, { bookkeepingStart: `${YEAR}-${day}` }, "tester", { now: NOW }));
    expect(await change("03-11")).toBe("START_AFTER_BOOKING");
    await dbInternal.accountingPeriod.create({ data: { orgId, year: YEAR, month: 1, status: "CLOSED" } });
    expect(await change("03-10")).toBe("START_PERIOD_CLOSED");
    expect(await state()).toEqual(before);
    await dbInternal.accountingPeriod.updateMany({ where: { orgId }, data: { status: "OPEN" } });
    await dbInternal.postingTask.create({ data: { orgId, origin: "INVOICE", originId: "blocked", status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", createdBy: "tester" } });
    const journal = await dbInternal.journalEntry.findMany({ where: { orgId } });
    expect(await change("03-10")).toBe("OK");
    expect(await state()).toEqual({ start: berlinMidnight(YEAR, 3, 10), completeness: "PARTIAL" });
    expect(await dbInternal.journalEntry.findMany({ where: { orgId } })).toEqual(journal);
    expect(await dbInternal.postingTask.findFirst({ where: { orgId, originId: "blocked" }, select: { status: true, reasonCode: true } })).toEqual({ status: "PENDING", reasonCode: null });
    expect(await change("03-09")).toBe("START_LOCKED");
  });

  it("DATEV-Kontenrahmenwechsel ohne Buchung bleibt moeglich", async () => {
    const orgId = await newOrg("Datev Wechsel frei");
    await applyDatevTemplate(orgId, "SKR03", "tester");
    await applyDatevTemplate(orgId, "SKR04", "tester");
    expect((await dbInternal.datevSettings.findUniqueOrThrow({ where: { orgId }, select: { chartOfAccounts: true } })).chartOfAccounts).toBe("SKR04");
  });
});

describe("Ein- und Ausschalten", () => {
  it("vor der Einrichtung: NOT_SET_UP", async () => {
    const orgId = await newOrg("Enable ohne Setup");
    expect(await code(setAccountingEnabled(orgId, true, "tester", { env: ENV_ON }))).toBe("NOT_SET_UP");
    const status = await getAccountingStatus(orgId, { env: ENV_ON });
    expect(status.canEnable).toBe(false);
    expect(status.canEnableReason).toBe("NOT_SET_UP");
  });

  it("ACCOUNTING_ENABLE=0 sperrt (ENABLE_LOCKED); ohne Sperre geht es direkt nach der Einrichtung, ohne DATEV-Bestaetigung", async () => {
    const org = await setupAccountingOrg({ year: YEAR, name: "Enable Kette" });
    let message = "";
    try {
      await setAccountingEnabled(org.orgId, true, "tester", { env: { ACCOUNTING_ENABLE: "0" } });
    } catch (e) {
      if (e instanceof AccountingError) message = e.message;
    }
    expect(message).toBe("Der Betreiber hat das Einschalten der Buchhaltung gesperrt");
    expect((await getAccountingStatus(org.orgId, { env: { ACCOUNTING_ENABLE: "0" } })).canEnableReason).toBe("ENABLE_LOCKED");

    expect((await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId: org.orgId }, select: { enabled: true } })).enabled).toBe(false);

    expect((await getDatevSettings(org.orgId)).confirmed).toBe(false);
    expect(await getAccountingStatus(org.orgId, { env: {} })).toMatchObject({ canEnable: true, canEnableReason: null });
    expect((await setAccountingEnabled(org.orgId, true, "tester", { env: {} })).enabled).toBe(true);
  });

  it("mit Variable und bestaetigter Zuordnung eingeschaltet, Ausschalten jederzeit, ChangeLog ENABLE/DISABLE", async () => {
    const org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Enable ok" });
    const on = await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId: org.orgId }, select: { enabled: true, enabledAt: true, enabledBy: true } });
    expect(on.enabled).toBe(true);
    expect(on.enabledBy).toBe("test");
    const status = await getAccountingStatus(org.orgId, { env: ENV_ON });
    expect(status.settings.enabled).toBe(true);
    expect(status.canEnable).toBe(true);
    expect(status.years).toMatchObject([{ year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }]);
    expect(status.tasks).toEqual({ PENDING: 0, POSTED: 0, BLOCKED: 0, SKIPPED: 0 });
    expect(status.missingAccounts.system).toEqual([]);
    expect(status.missingAccounts.datev).toEqual([]);

    // Ausschalten ohne Variable erlaubt, Journal bleibt
    await book(org.orgId, "INV-OFF", berlinMidnight(YEAR, 4, 2));
    const off = await setAccountingEnabled(org.orgId, false, "tester", { env: {} });
    expect(off.enabled).toBe(false);
    expect(await dbInternal.journalEntry.count({ where: { orgId: org.orgId } })).toBe(1);
    // wiederholtes Ausschalten schreibt nichts
    await setAccountingEnabled(org.orgId, false, "tester", { env: {} });
    const actions = (await dbInternal.changeLog.findMany({ where: { orgId: org.orgId, entity: "ACCOUNTING_SETTINGS" }, select: { action: true }, orderBy: { id: "asc" } })).map((c) => c.action);
    expect(actions).toEqual(["SETUP", "ENABLE", "DISABLE"]);
    // erneutes Einschalten
    expect((await setAccountingEnabled(org.orgId, true, "tester", { env: ENV_ON })).enabled).toBe(true);
  });

  it("Aenderung an den DATEV-Einstellungen nach der Bestaetigung haelt das Wiedereinschalten nicht auf", async () => {
    const org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Enable stale" });
    await setAccountingEnabled(org.orgId, false, "tester", { env: {} });
    await saveDatevSettings(org.orgId, { cashAccount: 1010 }, "tester");
    expect((await getDatevSettings(org.orgId)).confirmed).toBe(false);
    expect((await setAccountingEnabled(org.orgId, true, "tester", { env: ENV_ON })).enabled).toBe(true);
  });
});
