/**
 * Neues Geschaeftsjahr von selbst: mit dem Jahreswechsel, mit der ersten Buchung und per Knopf, alles wie im Vorjahr. Testjahr 2437.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { AccountingError } from "@/domain/accounting/errors";
import { createYearLikeLast, ensureFiscalYears, listFiscalYears, setTaxation } from "@/domain/accounting/fiscal-year";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { assertBookableWithinTx } from "@/domain/accounting/journal/bookable";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { runAccountingJob } from "@/domain/accounting/posting/runner";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { berlinMidnight } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { setupAccountingOrg, type AccountingTestOrg, type SetupAccountingOrgOptions } from "../helpers/accounting";
import { mkIncoming } from "../helpers/accounting-incoming";

const YEAR = 2437;
const NEXT = YEAR + 1;
const NOVEMBER = new Date(Date.UTC(YEAR, 10, 30, 12));
const DECEMBER = new Date(Date.UTC(YEAR, 11, 1, 12));
/** 1. Januar, 00:30 Uhr in Berlin: in UTC noch das alte Jahr. */
const NEW_YEAR = new Date(Date.UTC(YEAR, 11, 31, 23, 30));
const JANUARY = new Date(Date.UTC(NEXT, 0, 5, 10));

const mk = (name: string, opts: Partial<SetupAccountingOrgOptions> = {}): Promise<AccountingTestOrg> => setupAccountingOrg({ year: YEAR, enabled: true, name, ...opts });
const years = async (orgId: string): Promise<number[]> => (await listFiscalYears(orgId)).map((y) => y.year);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    throw e;
  }
  return "OK";
}

describe("Jahreswechsel", () => {
  it("bis November nichts, ab Dezember das nächste Jahr, nur einmal und mit einer Nachricht", async () => {
    const o = await mk("Jahr Dezember");
    expect(await ensureFiscalYears(o.orgId, NOVEMBER)).toEqual([]);
    expect(await ensureFiscalYears(o.orgId, DECEMBER)).toEqual([NEXT]);
    expect(await ensureFiscalYears(o.orgId, DECEMBER)).toEqual([]);
    expect(await ensureFiscalYears(o.orgId, JANUARY)).toEqual([]);
    const n = await dbInternal.notification.findMany({ where: { orgId: o.orgId, type: "FISCAL_YEAR_MISSING" }, select: { dedupeKey: true, title: true, link: true } });
    expect(n).toEqual([{ dedupeKey: `FISCAL_YEAR_CREATED:${NEXT}`, title: `Geschäftsjahr ${NEXT} ist angelegt`, link: "/einstellungen/buchhaltung" }]);
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });

  it("am 1. Januar zählt die Berliner Zeit", async () => {
    const o = await mk("Jahr Mitternacht");
    await ensureFiscalYears(o.orgId, NEW_YEAR);
    expect(await years(o.orgId)).toEqual([YEAR, NEXT]);
  });

  it("übernimmt Ist-Versteuerung, Voranmeldung und Dauerfrist, nicht die Sondervorauszahlung", async () => {
    const o = await mk("Jahr Ist", { taxation: "IST" });
    await dbInternal.fiscalYear.update({ where: { orgId_year: { orgId: o.orgId, year: YEAR } }, data: { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 12300 }, select: { id: true } });
    await ensureFiscalYears(o.orgId, JANUARY);
    const fy = await dbInternal.fiscalYear.findUniqueOrThrow({ where: { orgId_year: { orgId: o.orgId, year: NEXT } } });
    expect(fy).toMatchObject({ taxation: "IST", vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: null, completeness: "COMPLETE" });
    const note = await dbInternal.notification.findFirstOrThrow({ where: { orgId: o.orgId, type: "FISCAL_YEAR_MISSING" }, select: { body: true } });
    expect(note.body).toContain("800.000");
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "FISCAL_YEAR", entityId: fy.id }, select: { action: true, actor: true, diffJson: true } });
    expect(log).toMatchObject({ action: "CREATE", actor: "system" });
    expect(log.diffJson).toContain(`"copiedFrom":${YEAR}`);
  });

  it("mehrere übersprungene Jahre entstehen zusammen; ohne Einrichtung entsteht keins", async () => {
    const o = await mk("Jahr Pause");
    expect(await ensureFiscalYears(o.orgId, new Date(Date.UTC(YEAR + 2, 3, 1)))).toEqual([NEXT, NEXT + 1]);
    const bare = await dbInternal.organization.create({ data: { legalName: "Jahr ohne Einrichtung", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    expect(await ensureFiscalYears(bare.id, JANUARY)).toEqual([]);
  });

  it("der Buchungslauf legt es für Firmen mit eingeschalteter Buchhaltung an", async () => {
    const on = await mk("Jahr Lauf an");
    const off = await mk("Jahr Lauf aus", { enabled: false });
    await runAccountingJob(JANUARY);
    expect(await years(on.orgId)).toContain(NEXT);
    expect(await years(off.orgId)).not.toContain(NEXT);
  });
});

describe("Erste Buchung im neuen Jahr", () => {
  it("Kasse: der Eintrag geht, das Jahr entsteht dabei", async () => {
    const o = await mk("Jahr Kasse");
    const book = await createCashBook(o.orgId, { name: "Kasse" }, "tester", { now: JANUARY });
    await addCashEntry(o.orgId, { cashBookId: book.id, date: `${NEXT}-01-04`, direction: "IN", amountCents: 5000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: `k-${randomUUID()}` }, "tester", { now: JANUARY });
    expect(await years(o.orgId)).toEqual([YEAR, NEXT]);
  });

  it("Handbuchung: geht ebenso", async () => {
    const o = await mk("Jahr Handbuchung");
    await createManualEntry(o.orgId, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, date: `${NEXT}-01-03`, text: "Umbuchung", reason: "Beleg liegt in Papierform vor", idempotencyKey: `manual-${randomUUID()}` }, "tester", { now: JANUARY });
    expect(await years(o.orgId)).toContain(NEXT);
  });

  it("Beleg bei Ist-Versteuerung: bucht nach der Versteuerung des neuen Jahres", async () => {
    const o = await mk("Jahr Beleg", { taxation: "IST" });
    const id = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(NEXT, 0, 3, 10)), grossCents: 11900 });
    await saveIncomingAllocation(o.orgId, id, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }] }, "tester", { now: JANUARY });
    await bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "tester", { now: JANUARY });
    expect((await listFiscalYears(o.orgId)).find((y) => y.year === NEXT)?.taxation).toBe("IST");
  });

  it("ein Datum weit in der Zukunft legt kein Jahr an; nur ansehen schreibt nichts", async () => {
    const o = await mk("Jahr Grenzen");
    const check = (year: number, readOnly: boolean) => code(dbInternal.$transaction((tx) => assertBookableWithinTx(tx, o.orgId, berlinMidnight(year, 1, 4), "POST", { now: JANUARY, readOnly })));
    expect(await check(NEXT + 1, false)).toBe("FISCAL_YEAR_MISSING");
    expect(await check(NEXT, true)).toBe("OK");
    expect(await years(o.orgId)).toEqual([YEAR]);
    expect(await check(NEXT, false)).toBe("OK");
    expect(await years(o.orgId)).toEqual([YEAR, NEXT]);
  });
});

describe("Knopf „anlegen, alles wie im Vorjahr“", () => {
  it("legt das nächste Jahr an, zweimal drücken ändert nichts, weiter in die Zukunft geht nicht", async () => {
    const o = await mk("Jahr Knopf", { taxation: "IST" });
    const now = NOVEMBER;
    expect(await createYearLikeLast(o.orgId, NEXT, "inhaber", { now })).toEqual([NEXT]);
    expect(await createYearLikeLast(o.orgId, NEXT, "inhaber", { now })).toEqual([]);
    expect(await code(createYearLikeLast(o.orgId, NEXT + 1, "inhaber", { now }))).toBe("VALIDATION");
    expect(await code(createYearLikeLast(o.orgId, YEAR - 1, "inhaber", { now }))).toBe("FISCAL_YEAR_MISSING");
    expect(await dbInternal.notification.count({ where: { orgId: o.orgId, type: "FISCAL_YEAR_MISSING" } })).toBe(0);
    // Die Versteuerung ist danach noch aenderbar, solange nichts gebucht ist.
    expect(await setTaxation(o.orgId, NEXT, "SOLL", "inhaber", { now })).toMatchObject({ taxation: "SOLL" });
  });
});
