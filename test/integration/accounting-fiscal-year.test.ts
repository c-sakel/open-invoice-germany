/**
 * Geschaeftsjahre: naechstes Jahr, Versteuerung, Vollstaendigkeit (E6), Erinnerung ab 01.12. Testjahr 2426.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { AccountingError } from "@/domain/accounting/errors";
import { checkFiscalYearReminder, confirmFiscalYearComplete, createFiscalYear, listFiscalYears, setTaxation, suggestNextFiscalYear } from "@/domain/accounting/fiscal-year";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { setupAccountingOrg } from "../helpers/accounting";

const YEAR = 2426;
const NOW = new Date(Date.UTC(YEAR, 5, 1, 8, 0, 0));

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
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
            { accountNumber: 1400, side: "D", amountCents: 5000 },
            { accountNumber: 8400, side: "C", amountCents: 5000 },
          ],
        },
        { actor: "test", now: NOW },
      ),
    ),
  );
}

describe("Geschaeftsjahre", () => {
  it("naechstes Jahr mit Vorbelegung aus dem Vorjahr; Versteuerung ist Pflichtwahl", async () => {
    const org = await setupAccountingOrg({ year: YEAR, taxation: "IST", name: "FY Neu" });
    expect(await suggestNextFiscalYear(org.orgId)).toEqual({ year: YEAR + 1, taxation: "IST" });
    // Pflichtwahl: ohne Versteuerung abgelehnt
    expect(await code(createFiscalYear(org.orgId, { year: YEAR + 1, completeness: "COMPLETE" }, "tester", { now: NOW }))).toBe("VALIDATION");
    // nur das naechste Jahr
    expect(await code(createFiscalYear(org.orgId, { year: YEAR + 2, taxation: "IST", completeness: "COMPLETE" }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(createFiscalYear(org.orgId, { year: YEAR, taxation: "IST", completeness: "COMPLETE" }, "tester", { now: NOW }))).toBe("VALIDATION");
    const created = await createFiscalYear(org.orgId, { year: YEAR + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
    expect(created).toEqual({ year: YEAR + 1, taxation: "SOLL", completeness: "COMPLETE" });
    expect((await listFiscalYears(org.orgId)).map((y) => y.year)).toEqual([YEAR, YEAR + 1]);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org.orgId, entity: "FISCAL_YEAR", action: "CREATE" }, select: { actor: true } });
    expect(log.actor).toBe("tester");
  });

  it("ohne Einrichtung: NOT_SET_UP, kein Vorschlag", async () => {
    const orgId = (await dbInternal.organization.create({ data: { legalName: "FY ohne Setup", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
    expect(await suggestNextFiscalYear(orgId)).toEqual({ year: null, taxation: null });
    expect(await code(createFiscalYear(orgId, { year: YEAR, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW }))).toBe("NOT_SET_UP");
  });

  it("Versteuerung aendern: ohne Buchung im Jahr erlaubt, danach TAXATION_LOCKED", async () => {
    const org = await setupAccountingOrg({ year: YEAR, name: "FY Versteuerung" });
    await createFiscalYear(org.orgId, { year: YEAR + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
    const changed = await setTaxation(org.orgId, YEAR + 1, "IST", "tester", { now: NOW });
    expect(changed.taxation).toBe("IST");
    await book(org.orgId, "INV-T", berlinMidnight(YEAR, 5, 5));
    expect(await code(setTaxation(org.orgId, YEAR, "IST", "tester", { now: NOW }))).toBe("TAXATION_LOCKED");
    expect((await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: org.orgId, year: YEAR } }, select: { taxation: true } })).taxation).toBe("SOLL");
    // unveraendert: keine Aenderung, auch mit Buchung kein Fehler
    expect((await setTaxation(org.orgId, YEAR, "SOLL", "tester", { now: NOW })).taxation).toBe("SOLL");
    expect(await code(setTaxation(org.orgId, YEAR + 5, "SOLL", "tester", { now: NOW }))).toBe("FISCAL_YEAR_MISSING");
  });

  it("Vollstaendigkeit bestaetigen: ohne Grund abgelehnt, mit Grund COMPLETE + ChangeLog, nie rueckwaerts", async () => {
    const org = await setupAccountingOrg({ year: YEAR, start: `${YEAR}-09-18`, name: "FY Partial" });
    expect((await listFiscalYears(org.orgId))[0].completeness).toBe("PARTIAL");
    expect(await code(confirmFiscalYearComplete(org.orgId, YEAR, "", "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(confirmFiscalYearComplete(org.orgId, YEAR, "zu kurz", "tester", { now: NOW }))).toBe("VALIDATION");
    expect((await listFiscalYears(org.orgId))[0].completeness).toBe("PARTIAL");

    const reason = "Ausgaben und Bankumsätze vollständig erfasst";
    const done = await confirmFiscalYearComplete(org.orgId, YEAR, reason, "tester", { now: NOW });
    expect(done.completeness).toBe("COMPLETE");
    const row = await dbInternal.fiscalYear.findUniqueOrThrow({
      where: { orgId_year: { orgId: org.orgId, year: YEAR } },
      select: { completeness: true, completenessConfirmedAt: true, completenessConfirmedBy: true, completenessReason: true },
    });
    expect(row).toMatchObject({ completeness: "COMPLETE", completenessConfirmedBy: "tester", completenessReason: reason });
    expect(row.completenessConfirmedAt?.getTime()).toBe(NOW.getTime());
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org.orgId, entity: "FISCAL_YEAR", action: "COMPLETE" }, select: { diffJson: true } });
    expect(log.diffJson).toContain(reason);
    // bereits vollstaendig / fehlendes Jahr
    expect(await code(confirmFiscalYearComplete(org.orgId, YEAR, reason, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(confirmFiscalYearComplete(org.orgId, YEAR + 3, reason, "tester", { now: NOW }))).toBe("FISCAL_YEAR_MISSING");
  });

  it("Erinnerung ab 01.12. bei fehlendem Folgejahr, je Jahr einmal", async () => {
    const org = await setupAccountingOrg({ year: YEAR, name: "FY Erinnerung" });
    const november = new Date(Date.UTC(YEAR, 10, 30, 12));
    const december = new Date(Date.UTC(YEAR, 11, 1, 12));
    expect(await checkFiscalYearReminder(org.orgId, november)).toBe(0);
    expect(await checkFiscalYearReminder(org.orgId, december)).toBe(1);
    expect(await checkFiscalYearReminder(org.orgId, december)).toBe(0);
    const n = await dbInternal.notification.findMany({ where: { orgId: org.orgId, type: "FISCAL_YEAR_MISSING" }, select: { dedupeKey: true, title: true, link: true } });
    expect(n).toEqual([{ dedupeKey: `FISCAL_YEAR_MISSING:${YEAR + 1}`, title: `Geschäftsjahr ${YEAR + 1} fehlt`, link: "/einstellungen/buchhaltung" }]);
    // Folgejahr angelegt: keine Meldung mehr (naechstes Jahr nach Jahreswechsel waere wieder faellig)
    await createFiscalYear(org.orgId, { year: YEAR + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: NOW });
    expect(await checkFiscalYearReminder(org.orgId, new Date(Date.UTC(YEAR, 11, 15, 12)))).toBe(0);
    // ohne Einrichtung nie
    const bare = (await dbInternal.organization.create({ data: { legalName: "FY ohne Setup 2", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
    expect(await checkFiscalYearReminder(bare, december)).toBe(0);
  });
});
