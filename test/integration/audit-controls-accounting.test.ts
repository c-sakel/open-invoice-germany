/** Kontrollen mit eingeschalteter Buchhaltung und Monatsabschluss von selbst. */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { runControls } from "@/domain/audit/controls/run";
import { bankBalanceResult } from "@/domain/audit/controls/list/bank-balance";
import { statementGaps, statementResult, type BalanceRow } from "@/domain/audit/controls/list/bank-statements";
import { getAutoClose, runAutoCloseJob, setAutoClose } from "@/domain/accounting/auto-close";
import { closePeriod, reopenPeriod } from "@/domain/accounting/period";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import type { AccountBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { atOf, bookSale19, cashBookOf, cashEntry, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx } from "../helpers/bank-accounting";
import { mkPostingInvoice } from "../helpers/posting-fixtures";

const NOW = atOf("2044-04-15");
let o: ReportTestOrg;
const control = async (key: string, now = NOW, org = o) => (await runControls(org.orgId, { now, only: [key] })).rows[0];

beforeAll(async () => {
  process.env.AUTH_SECRET ??= "test-auth-secret-mindestens-16-zeichen";
  o = await mkReportOrg({ year: 2044, now: NOW });
});

describe("Kontrollen der Buchhaltung", () => {
  it("leeres erstes Jahr: kein Alarm außer dem Hinweis auf offene Monate", async () => {
    const r = await runControls(o.orgId, { now: NOW });
    expect(r.action).toBe(0);
    expect(r.rows.find((x) => x.key === "MONTHS_OPEN")).toMatchObject({ state: "HINT", count: 2, text: "2 Monate sind noch offen, der älteste ist Januar 2044." });
    expect(r.rows.find((x) => x.key === "BOOKINGS_LATE")?.state).toBe("OK");
  });

  it("Rechnung: gebucht, noch nicht im Journal, doppelt", async () => {
    const a = await invoiceBooked(o, "2044-01-10", 10000, 19);
    expect(await control("INVOICES_BOOKED")).toMatchObject({ state: "OK", count: 0 });
    const b = await mkPostingInvoice(o, atOf("2044-02-10"), { netCents: 5000 });
    await dbInternal.postingTask.deleteMany({ where: { orgId: o.orgId, originId: b.id } });
    expect(await control("INVOICES_BOOKED")).toMatchObject({ state: "ACTION", count: 1, text: "1 Rechnung fehlt in der Buchhaltung.", details: [{ href: `/rechnungen/${b.id}` }] });
    // Dieselbe Rechnung darf nicht gleichzeitig als „alles gebucht“ gelten, sobald ihr Folgemonat vorbei ist.
    expect(await control("BOOKINGS_LATE", atOf("2044-03-20"))).toMatchObject({ state: "OK" });
    expect(await control("BOOKINGS_LATE")).toMatchObject({ state: "ACTION", count: 1, details: [{ text: "1 Rechnung fehlt in der Buchhaltung", href: "/einstellungen/buchhaltung" }] });
    const entry = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: o.orgId, originId: a.id } });
    const copy = { ...entry, id: `doppelt-${entry.id}`, seq: entry.seq + 5000, originKey: `INVOICE:${a.id}:doppelt` };
    await dbInternal.journalEntry.create({ data: copy });
    expect(await control("INVOICES_BOOKED")).toMatchObject({ state: "ACTION", count: 2 });
    await dbInternal.$executeRaw`DELETE FROM "JournalEntry" WHERE "id" = ${copy.id}`;
    await dbInternal.$executeRaw`DELETE FROM "Invoice" WHERE "id" = ${b.id}`.catch(() => undefined);
  });

  it("offene Aufgabe aus einem überfälligen Monat ist rot, aus dem Vormonat noch nicht", async () => {
    const march = await mkPostingInvoice(o, atOf("2044-03-05"), { netCents: 700 });
    expect((await control("BOOKINGS_LATE")).state).toBe("OK");
    expect(await control("BOOKINGS_LATE", atOf("2044-05-02"))).toMatchObject({ state: "ACTION", count: 1 });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    expect((await control("BOOKINGS_LATE", atOf("2044-05-02"))).state).toBe("OK");
    expect(await dbInternal.postingTask.findFirst({ where: { orgId: o.orgId, originId: march.id } })).toMatchObject({ status: "POSTED" });
  });

  it("Bankumsatz: zehn Tage ruhig, dann Hinweis, dann rot", async () => {
    await mkAccountingTx(o, { amountCents: 4200, day: "2044-04-05", direction: "DBIT" });
    expect((await control("BANK_OPEN")).state).toBe("OK");
    expect(await control("BANK_OPEN", atOf("2044-04-20"))).toMatchObject({ state: "HINT", count: 1 });
    expect(await control("BANK_OPEN", atOf("2044-06-02"))).toMatchObject({ state: "ACTION", count: 1 });
  });

  it("eingetragene Zahlung ohne Umsatz im Zeitraum der Auszüge", async () => {
    await mkAccountingTx(o, { amountCents: 100, day: "2044-01-02", direction: "CRDT" });
    await mkAccountingTx(o, { amountCents: 100, day: "2044-03-30", direction: "CRDT" });
    expect((await control("PAYMENTS_BANK")).state).toBe("OK");
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId: o.orgId, netTotalCents: 10000 } });
    await invoicePaid(o, inv.id, 11900, "2044-02-01");
    expect(await control("PAYMENTS_BANK")).toMatchObject({ state: "HINT", count: 1, details: [{ href: `/rechnungen/${inv.id}` }] });
  });

  it("Kasse: nicht gezählt, im Minus", async () => {
    expect(await control("CASH_DAILY")).toBeUndefined();
    const book = await cashBookOf(o);
    await cashEntry(o, book, "2044-04-15", "IN", 5000, "EINNAHME_19");
    await dbInternal.$executeRaw`UPDATE "CashEntry" SET "createdAt" = ${NOW} WHERE "orgId" = ${o.orgId}`;
    await dbInternal.$executeRaw`UPDATE "CashBook" SET "createdAt" = ${NOW} WHERE "orgId" = ${o.orgId}`;
    expect(await control("CASH_DAILY")).toMatchObject({ state: "OK" });
    expect((await control("CASH_COUNT")).state).toBe("OK");
    expect(await control("CASH_COUNT", atOf("2044-06-01"))).toMatchObject({ state: "HINT", count: 1 });
    await dbInternal.$executeRaw`UPDATE "CashEntry" SET "createdAt" = ${atOf("2044-04-18")} WHERE "orgId" = ${o.orgId}`;
    expect(await control("CASH_DAILY")).toMatchObject({ state: "HINT", count: 1, text: "1 Eintrag kam später als am nächsten Tag." });
  });

  it("Buchhaltung aus: diese Kontrollen verschwinden", async () => {
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    const keys = (await runControls(o.orgId, { now: NOW })).rows.map((r) => r.key);
    for (const k of ["INVOICES_BOOKED", "BOOKINGS_LATE", "MONTHS_OPEN", "CASH_DAILY", "CASH_COUNT", "BANK_BALANCE", "RECEIPTS_MISSING"]) expect(keys).not.toContain(k);
    expect(keys).toContain("BANK_OPEN");
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: true } });
  });
});

describe("Kontoauszüge und Kontostand (rein)", () => {
  const row = (importId: string, code: string, day: string, amountCents: number): BalanceRow => ({ importId, statementRef: "1", accountIban: "DE89370400440532013000", code, balanceDate: new Date(`${day}T00:00:00.000Z`), amountCents });
  it("Endstand gleich nächster Anfangsstand; eine Lücke fällt auf; Überlappung und einzelne Auszüge nicht", () => {
    const jan = [row("a", "OPBD", "2044-01-01", 100), row("a", "CLBD", "2044-01-31", 500)];
    expect(statementResult(jan)).toBeNull();
    expect(statementGaps([...jan, row("b", "OPBD", "2044-02-01", 500), row("b", "CLBD", "2044-02-29", 700)])).toEqual({ gaps: [], compared: 1 });
    expect(statementGaps([...jan, row("b", "PRCD", "2044-01-31", 500), row("b", "CLBD", "2044-02-29", 700)]).gaps).toEqual([]);
    const gap = statementResult([...jan, row("b", "OPBD", "2044-03-01", 650), row("b", "CLBD", "2044-03-31", 700)]);
    expect(gap).toMatchObject({ state: "HINT", count: 1 });
    expect(gap?.details?.[0].text).toContain("zwischen 31.01.2044 und 01.03.2044");
    expect(statementGaps([...jan, ...jan.map((r) => ({ ...r, importId: "nochmal" }))]).gaps).toEqual([]);
  });

  it("Abweichung ohne offene Umsätze ist rot, mit offenen nur ein Hinweis", () => {
    const acc = (differenceCents: number, open: number) => ({ accountName: "Bank", ibanMasked: "DE** 3000", status: differenceCents === 0 ? "OK" : "DEVIATION", differenceCents, openTransactions: { count: open }, openTransit: { count: 0 } }) as unknown as AccountBalanceCheck;
    expect(bankBalanceResult([{ ...acc(0, 0), status: "NO_STATEMENT" }])).toBeNull();
    expect(bankBalanceResult([acc(0, 0)])?.state).toBe("OK");
    expect(bankBalanceResult([acc(50, 2)])?.state).toBe("HINT");
    expect(bankBalanceResult([acc(-50, 0)])).toMatchObject({ state: "ACTION", count: 1 });
  });
});

describe("Monate von selbst abschließen", () => {
  let p: ReportTestOrg;
  const status = async () => Object.fromEntries((await dbInternal.accountingPeriod.findMany({ where: { orgId: p.orgId } })).map((r) => [r.month, r.status]));
  const notes = () => dbInternal.notification.findMany({ where: { orgId: p.orgId, type: "PERIOD_AUTO_CLOSE" }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    p = await mkReportOrg({ year: 2045, now: atOf("2045-03-01") });
    await bookSale19(p, "2045-01-15", 10000);
  });

  it("Standard aus; Einschalten wird protokolliert", async () => {
    expect(await getAutoClose(p.orgId)).toBe(false);
    await runAutoCloseJob(atOf("2045-03-01"));
    expect(await notes()).toHaveLength(0);
    await setAutoClose(p.orgId, { enabled: true }, "chef");
    expect(await getAutoClose(p.orgId)).toBe(true);
    expect(await dbInternal.changeLog.count({ where: { orgId: p.orgId, action: "AUTO_CLOSE", actor: "chef" } })).toBe(1);
  });

  it("erst Vorwarnung, nach sieben Tagen Abschluss, jede Meldung nur einmal", async () => {
    await runAutoCloseJob(atOf("2045-03-01"));
    await runAutoCloseJob(atOf("2045-03-04"));
    expect((await notes()).map((n) => n.title)).toEqual(["Januar 2045 wird am 8. März 2045 abgeschlossen"]);
    expect(await status()).toEqual({});
    await runAutoCloseJob(atOf("2045-03-09"));
    expect(await status()).toEqual({ 1: "CLOSED" });
    expect(await dbInternal.accountingPeriod.findFirst({ where: { orgId: p.orgId } })).toMatchObject({ closedBy: "scheduler" });
  });

  it("der nächste Monat kündigt sich im Folgemonat an und schließt zu dessen Ende; Offenes hält auf", async () => {
    await runAutoCloseJob(atOf("2045-03-25"));
    expect((await notes()).at(-1)?.title).toBe("Februar 2045 wird am 1. April 2045 abgeschlossen");
    await runAutoCloseJob(atOf("2045-03-31"));
    expect(await status()).toEqual({ 1: "CLOSED" });
    const tx = await mkAccountingTx(p, { amountCents: 100, day: "2045-02-10", direction: "DBIT" });
    await runAutoCloseJob(atOf("2045-04-02"));
    await runAutoCloseJob(atOf("2045-04-03"));
    expect(await status()).toEqual({ 1: "CLOSED" });
    expect((await notes()).filter((n) => n.title === "Februar 2045 ist noch nicht abgeschlossen")).toHaveLength(1);
    await dbInternal.bankTransaction.delete({ where: { id: tx } });
    await runAutoCloseJob(atOf("2045-04-04"));
    expect(await status()).toEqual({ 1: "CLOSED", 2: "CLOSED" });
  });

  it("ein wieder geöffneter Monat bekommt eine neue Vorwarnung; in einen geschlossenen kommt keine Buchung", async () => {
    await expect(bookSale19({ ...p, now: atOf("2045-04-05") }, "2045-02-15", 100)).rejects.toThrow();
    await reopenPeriod(p.orgId, 2045, 2, { reason: "Beleg fehlte noch", supplement: false }, "chef", { now: atOf("2045-04-05") });
    await runAutoCloseJob(atOf("2045-04-06"));
    expect((await status())[2]).not.toBe("CLOSED");
    expect((await notes()).at(-1)?.title).toBe("Februar 2045 wird am 13. April 2045 abgeschlossen");
    await runAutoCloseJob(atOf("2045-04-14"));
    expect((await status())[2]).toBe("CLOSED");
  });

  it("Festschreibung: Zeitpunkt und Person stehen fest, Wiederöffnen braucht einen Grund, beides im Protokoll", async () => {
    await closePeriod(p.orgId, 2045, 3, "chef", { now: atOf("2045-05-02") });
    expect(await dbInternal.accountingPeriod.findFirst({ where: { orgId: p.orgId, month: 3 } })).toMatchObject({ status: "CLOSED", closedBy: "chef", closedAt: atOf("2045-05-02") });
    await expect(reopenPeriod(p.orgId, 2045, 3, { reason: " ", supplement: false }, "chef")).rejects.toThrow();
    expect(await dbInternal.changeLog.count({ where: { orgId: p.orgId, entity: "ACCOUNTING_PERIOD" } })).toBeGreaterThanOrEqual(4);
  });
});
