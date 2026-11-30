/**
 * 10-Tage-Regel (§ 11 Abs. 1 S. 2, Abs. 2 S. 2 EStG): Vorschläge nur für Zahlungen vom 22.12. bis 10.01. mit
 * wiederkehrender Kategorie oder USt-Zahlung (Zieljahr aus der Fälligkeit des Belegs bzw. der Kategorie), Bestätigung
 * je Buchung (append-only, Widerruf mit Verweis, Idempotenz, ChangeLog), Wirkung im EÜR-Bericht, Fehlerfälle
 * (Fenster, Kategorie, fremde Buchung). Testjahre 2481–2482.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { getEuerReport, type EuerReport } from "@/domain/accounting/report/euer/report";
import { decideTenDay, listTenDayCandidates, EUER_YEAR_ENTITY } from "@/domain/accounting/report/euer/ten-day";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { bankCategory, bankIncomingPayment, bankUndo, incomingOpen, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const Y = 2481;
const NEXT = 2482;
const FORM = 2026;
const NOW = new Date("2483-03-01T10:00:00.000Z");
const k = (): string => `td-${randomUUID()}`;

const code = async (p: () => Promise<unknown>): Promise<string> => {
  try {
    await p();
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    return `OTHER:${String(e)}`;
  }
  return "OK";
};

const report = (orgId: string, year: number) => getEuerReport(orgId, { year, formYear: FORM, now: NOW });
const form = (r: EuerReport, lineKey: string): number => r.lines.find((l) => l.lineKey === lineKey)?.formCents ?? 0;

describe("10-Tage-Regel", () => {
  let o: ReportTestOrg;
  let ust: string;
  let rentPay: string;
  let rentOutside: string;
  let fee: string;
  let foreign: string;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Zehn Tage GmbH" });
    // USt-Zahlung am 10.01. (wirtschaftlich Vorjahr).
    ust = await bankCategory(o, `${NEXT}-01-10`, "DBIT", 30_000, "UST_ZAHLUNG");
    // Miete für Januar: Beleg vom 15.12. mit Fälligkeit 01.01., bezahlt am 28.12.
    const rent = await incomingOpen(o, `${Y}-12-15`, [{ categoryKey: "MIETE", netCents: 50_000, taxCode: "VST19" }], `${NEXT}-01-01`);
    rentPay = await bankIncomingPayment(o, `${Y}-12-28`, rent.incomingId, rent.grossCents);
    // Miete am 15.12. (außerhalb des Fensters) und Bankgebühr im Fenster (nicht wiederkehrend).
    rentOutside = await bankCategory(o, `${Y}-12-15`, "DBIT", 59_500, "MIETE");
    fee = await bankCategory(o, `${Y}-12-30`, "DBIT", 990, "BANKGEBUEHREN");
    const other = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Zehn Tage Fremd GmbH" });
    foreign = await bankCategory(other, `${NEXT}-01-08`, "DBIT", 20_000, "UST_ZAHLUNG");
  }, 180_000);

  it("schlägt nur Zahlungen im Fenster mit wiederkehrender Kategorie oder USt-Zahlung vor", async () => {
    const list = await listTenDayCandidates(o.orgId, Y);
    const ids = list.map((c) => c.entryId);
    expect(ids).toContain(ust);
    expect(ids).toContain(rentPay);
    expect(ids).not.toContain(rentOutside);
    expect(ids).not.toContain(fee);
    expect(ids).not.toContain(foreign);
    const u = list.find((c) => c.entryId === ust);
    expect(u).toMatchObject({ bookingDate: `${NEXT}-01-10`, bookingYear: NEXT, categoryKeys: ["UST_ZAHLUNG"], amountCents: -30_000, decision: null });
    expect(u?.suggestion).toEqual({ targetYear: Y, dueDate: `${NEXT}-01-10`, basis: "CATEGORY" });
    const m = list.find((c) => c.entryId === rentPay);
    expect(m?.categoryKeys).toContain("MIETE");
    expect(m?.suggestion).toEqual({ targetYear: NEXT, dueDate: `${NEXT}-01-01`, basis: "DUE_DATE" });
    // Dasselbe Fenster gehört auch zum Folgejahr.
    expect((await listTenDayCandidates(o.orgId, NEXT)).map((c) => c.entryId)).toEqual(expect.arrayContaining([ust, rentPay]));
  });

  it("lässt den Bericht ohne Bestätigung unverändert (nie automatisch)", async () => {
    const y = await report(o.orgId, Y);
    expect(form(y, "Z40:ABZ")).toBe(100_000);
    expect(form(y, "Z59:ABZ")).toBe(0);
    const n = await report(o.orgId, NEXT);
    expect(form(n, "Z40:ABZ")).toBe(0);
    expect(form(n, "Z59:ABZ")).toBe(30_000);
    expect(y.notices.map((x) => x.code)).toContain("TEN_DAY_OPEN");
  });

  it("bestätigt die USt-Zahlung ins Vorjahr (Zeile 59) und widerruft sie wieder", async () => {
    const key = k();
    const input = { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED" as const, reason: "Vorauszahlung Dezember", idempotencyKey: key };
    const c = await decideTenDay(o.orgId, input, "tester", { now: NOW });
    expect(c).toMatchObject({ journalEntryId: ust, decision: "CONFIRMED", targetYear: Y, dueDate: `${NEXT}-01-10`, categoryKey: "UST_ZAHLUNG", refDecisionId: null, replayed: false });

    const y = await report(o.orgId, Y);
    expect(form(y, "Z59:ABZ")).toBe(30_000);
    expect(y.lines.find((l) => l.lineKey === "Z59:ABZ")?.breakdown[0]).toMatchObject({ entryId: ust, yearShifted: true, bookingDate: `${NEXT}-01-10` });
    expect(form(await report(o.orgId, NEXT), "Z59:ABZ")).toBe(0);
    const cand = (await listTenDayCandidates(o.orgId, Y)).find((x) => x.entryId === ust);
    expect(cand?.decision).toMatchObject({ id: c.id, targetYear: Y, dueDate: `${NEXT}-01-10`, categoryKey: "UST_ZAHLUNG" });

    // Idempotenz: gleiche Anfrage = gleiche Entscheidung, abweichender Inhalt = Konflikt, zweite Bestätigung gesperrt.
    const replay = await decideTenDay(o.orgId, input, "tester", { now: NOW });
    expect(replay).toMatchObject({ id: c.id, replayed: true });
    expect(await code(() => decideTenDay(o.orgId, { ...input, dueDate: `${NEXT}-01-09` }, "tester", { now: NOW }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(() => decideTenDay(o.orgId, { ...input, idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_STATE");

    const revokeInput = { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "REVOKED" as const, idempotencyKey: k() };
    const r = await decideTenDay(o.orgId, revokeInput, "tester", { now: NOW });
    expect(r).toMatchObject({ decision: "REVOKED", refDecisionId: c.id, targetYear: Y, replayed: false });
    expect(form(await report(o.orgId, Y), "Z59:ABZ")).toBe(0);
    expect(form(await report(o.orgId, NEXT), "Z59:ABZ")).toBe(30_000);
    expect(await code(() => decideTenDay(o.orgId, { ...revokeInput, idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_STATE");

    // Append-only: beide Einträge bleiben; ChangeLog ohne Freitext.
    const rows = await dbInternal.euerYearDecision.findMany({ where: { orgId: o.orgId, journalEntryId: ust }, select: { id: true, decision: true, refDecisionId: true } });
    expect(rows).toHaveLength(2);
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: EUER_YEAR_ENTITY }, select: { action: true, entityId: true, diffJson: true }, orderBy: { id: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["CONFIRM", "REVOKE"]);
    expect(logs.every((l) => l.entityId === ust)).toBe(true);
    expect(logs.some((l) => l.diffJson.includes("Vorauszahlung"))).toBe(false);

    // Nach dem Widerruf ist eine neue Bestätigung möglich.
    const again = await decideTenDay(o.orgId, { ...input, idempotencyKey: k() }, "tester", { now: NOW });
    expect(again.replayed).toBe(false);
    expect(form(await report(o.orgId, Y), "Z59:ABZ")).toBe(30_000);
  });

  it("verschiebt die Miete für Januar nach Bestätigung ins Folgejahr", async () => {
    await decideTenDay(o.orgId, { journalEntryId: rentPay, targetYear: NEXT, dueDate: `${NEXT}-01-01`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW });
    expect(form(await report(o.orgId, Y), "Z40:ABZ")).toBe(50_000);
    const n = await report(o.orgId, NEXT);
    expect(form(n, "Z40:ABZ")).toBe(50_000);
    expect(form(n, "Z58:ABZ")).toBe(9_500);
  });

  it("lehnt Buchungen und Fälligkeiten außerhalb des Fensters sowie ein falsches Zieljahr ab", async () => {
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: rentOutside, targetYear: NEXT, dueDate: `${NEXT}-01-01`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_WINDOW");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: fee, targetYear: NEXT, dueDate: `${NEXT}-01-15`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_WINDOW");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: fee, targetYear: Y - 1, dueDate: `${NEXT}-01-02`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("VALIDATION");
  });

  it("lehnt Kategorien ohne wiederkehrende Zahlung ab", async () => {
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: fee, targetYear: NEXT, dueDate: `${NEXT}-01-02`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_CATEGORY");
  });

  it("findet fremde und unbekannte Buchungen nicht (404) und prüft die Eingaben", async () => {
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: foreign, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: "unbekannt", targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: ust, targetYear: Y, dueDate: "10.01.2482", decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: ust }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, " ", { now: NOW }))).toBe("VALIDATION");
    expect(await code(() => listTenDayCandidates(o.orgId, 1999))).toBe("VALIDATION");
  });
});

describe("10-Tage-Regel: Storno, Dauerfristverlängerung, Einnahmenseite", () => {
  let o: ReportTestOrg;
  let u1: string;
  let u2: string;
  let u3: string;
  let income: string;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Zehn Tage Storno GmbH" });
    u1 = await bankCategory(o, `${NEXT}-01-07`, "DBIT", 12_300, "UST_ZAHLUNG");
    u2 = await bankCategory(o, `${NEXT}-01-08`, "DBIT", 4_500, "UST_ZAHLUNG");
    u3 = await bankCategory(o, `${NEXT}-01-09`, "DBIT", 7_700, "UST_ZAHLUNG");
    // Regelmäßig wiederkehrende Einnahme (§ 11 Abs. 1 S. 2 EStG): Kategorie im Test als wiederkehrend gekennzeichnet.
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o.orgId, key: "EINNAHME_19" } }, data: { recurring: true }, select: { id: true } });
    income = await bankCategory(o, `${Y}-12-29`, "CRDT", 11_900, "EINNAHME_19");
  }, 180_000);

  it("lässt den Storno einer bestätigten Zahlung im selben Fenster der Bestätigung folgen", async () => {
    await decideTenDay(o.orgId, { journalEntryId: u1, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW });
    expect(form(await report(o.orgId, Y), "Z59:ABZ")).toBe(12_300);
    const rev = await bankUndo(o, u1);
    // Zahlung und Storno im selben Jahr: kein Rest im Vorjahr, keine Minderung im Folgejahr.
    expect(form(await report(o.orgId, Y), "Z59:ABZ")).toBe(0);
    expect(form(await report(o.orgId, NEXT), "Z59:ABZ")).toBe(4_500 + 7_700);
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: rev, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_STATE");
  });

  it("lehnt die Bestätigung einer stornierten Zahlung ab", async () => {
    await bankUndo(o, u2);
    expect(await code(() => decideTenDay(o.orgId, { journalEntryId: u2, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW }))).toBe("EUER_DECISION_STATE");
    expect((await listTenDayCandidates(o.orgId, Y)).map((c) => c.entryId)).not.toContain(u2);
  });

  it("berücksichtigt die Dauerfristverlängerung im Vorschlag der USt-Zahlung", async () => {
    const sugg = async () => (await listTenDayCandidates(o.orgId, Y)).find((c) => c.entryId === u3)?.suggestion;
    expect(await sugg()).toEqual({ targetYear: Y, dueDate: `${NEXT}-01-10`, basis: "CATEGORY" });
    expect((await report(o.orgId, Y)).notices.map((n) => n.code)).toContain("TEN_DAY_OPEN");
    // Vierteljährlich mit Dauerfrist: 4. Quartal erst am 10.02. fällig → kein Vorschlag, kein Dauerhinweis.
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "QUARTER", permanentExtension: true }, "tester", { now: NOW });
    expect(await sugg()).toEqual({ targetYear: null, dueDate: null, basis: null });
    expect((await report(o.orgId, Y)).notices.map((n) => n.code)).not.toContain("TEN_DAY_OPEN");
    // Monatlich mit Dauerfrist: nur die November-Voranmeldung ist am 10.01. fällig.
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "MONTH", permanentExtension: true }, "tester", { now: NOW });
    expect(await sugg()).toEqual({ targetYear: Y, dueDate: `${NEXT}-01-10`, basis: "CATEGORY_NOVEMBER" });
  });

  it("gilt auch für regelmäßig wiederkehrende Einnahmen", async () => {
    const c = (await listTenDayCandidates(o.orgId, Y)).find((x) => x.entryId === income);
    expect(c).toMatchObject({ categoryKeys: ["EINNAHME_19"], amountCents: 11_900, allowedTargetYear: NEXT });
    expect(c?.suggestion).toEqual({ targetYear: null, dueDate: null, basis: null });
    expect(form(await report(o.orgId, Y), "Z15:ABZ")).toBe(10_000);
    await decideTenDay(o.orgId, { journalEntryId: income, targetYear: NEXT, dueDate: `${NEXT}-01-02`, decision: "CONFIRMED", idempotencyKey: k() }, "tester", { now: NOW });
    expect(form(await report(o.orgId, Y), "Z15:ABZ")).toBe(0);
    const n = await report(o.orgId, NEXT);
    expect(form(n, "Z15:ABZ")).toBe(10_000);
    expect(form(n, "Z17:ABZ")).toBe(1_900);
  });
});
