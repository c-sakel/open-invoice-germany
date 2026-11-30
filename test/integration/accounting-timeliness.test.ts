/**
 * Zeitnaehe-Hinweise (§ 146 Abs. 1 AO): ungebuchte Eingangsbelege und liegengebliebene Buchungsaufgaben aelter als 10 Tage;
 * offene Bankumsaetze, Kasse nicht tagesaktuell, negative Kassentage. Testjahre 2449 und 2467.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { TIMELINESS_DAYS } from "@/domain/accounting/constants";
import { setupAccountingOrg } from "../helpers/accounting";
import { bookedIncomingFixture, mkIncoming } from "../helpers/accounting-incoming";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { BANK_TIMELINESS_DAYS } from "@/domain/accounting/constants";
import { mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount } from "../helpers/bank-accounting";

const DAY = 86_400_000;
const NOW = new Date(Date.UTC(2449, 5, 20, 10));
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

async function receivedDaysAgo(orgId: string, days: number, opts: Parameters<typeof mkIncoming>[1] = { issueDate: ago(days), grossCents: 11900 }): Promise<string> {
  const id = await mkIncoming(orgId, opts);
  await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: ago(days) }, select: { id: true } });
  return id;
}

describe("getTimeliness", () => {
  it("zaehlt ungebuchte Belege ab 11 Tagen, nicht 9 Tage alte, nicht gebuchte", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe Belege" })).orgId;
    const old = await receivedDaysAgo(o, 11);
    await receivedDaysAgo(o, 9);
    await receivedDaysAgo(o, TIMELINESS_DAYS); // genau 10 Tage: nicht aelter
    const booked = await bookedIncomingFixture({
      orgId: o, year: 2449, mode: "OPEN", lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }],
    });
    await dbInternal.incomingInvoice.update({ where: { id: booked.incomingId }, data: { receivedAt: ago(30) }, select: { id: true } });
    const v = await getTimeliness(o, { now: NOW });
    expect(v.enabled).toBe(true);
    expect(v.unbookedDocuments.count).toBe(1);
    expect(v.unbookedDocuments.oldest).toEqual([{ id: old, date: ago(11), amountCents: 11900 }]);
    expect(v.openTasks.count).toBe(0);
  });

  it("schliesst Sonstiges, abgelehnte und Dubletten aus", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe Ausschluss" })).orgId;
    const base = { issueDate: ago(20), grossCents: 500 };
    await receivedDaysAgo(o, 20, { ...base, docType: "OTHER" });
    await receivedDaysAgo(o, 20, { ...base, status: "REJECTED" });
    const orig = await receivedDaysAgo(o, 5, base);
    await receivedDaysAgo(o, 20, { ...base, duplicateOfId: orig });
    const receipt = await receivedDaysAgo(o, 12, { ...base, docType: "RECEIPT" });
    const v = await getTimeliness(o, { now: NOW });
    expect(v.unbookedDocuments.count).toBe(1);
    expect(v.unbookedDocuments.oldest.map((i) => i.id)).toEqual([receipt]);
  });

  it("liefert die aeltesten 20 sortiert, Zahl ist die Gesamtzahl", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe Menge" })).orgId;
    const ids: string[] = [];
    for (let i = 0; i < 23; i++) ids.push(await receivedDaysAgo(o, 11 + i));
    const v = await getTimeliness(o, { now: NOW });
    expect(v.unbookedDocuments.count).toBe(23);
    expect(v.unbookedDocuments.oldest).toHaveLength(20);
    expect(v.unbookedDocuments.oldest[0].id).toBe(ids[22]);
    expect(v.unbookedDocuments.oldest[19].id).toBe(ids[3]);
  });

  it("zaehlt Aufgaben PENDING/BLOCKED ab 11 Tagen mit Betrag, nicht POSTED/SKIPPED", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe Aufgaben" })).orgId;
    const mk = (status: string, days: number, originId: string) =>
      dbInternal.postingTask.create({
        data: { orgId: o, origin: "INVOICE", originId, status, createdBy: "test", createdAt: ago(days) },
        select: { id: true },
      });
    const pending = await mk("PENDING", 11, "inv-pending");
    const blocked = await mk("BLOCKED", 30, "inv-blocked");
    await mk("PENDING", 9, "inv-new");
    await mk("POSTED", 40, "inv-posted");
    await mk("SKIPPED", 40, "inv-skipped");
    const v = await getTimeliness(o, { now: NOW });
    expect(v.openTasks.count).toBe(2);
    expect(v.openTasks.oldest.map((i) => i.id)).toEqual([blocked.id, pending.id]);
    expect(v.openTasks.oldest[0].amountCents).toBeNull(); // Herkunft nicht auffindbar
  });

  it("ist ohne eingeschaltete Buchhaltung leer, auch ohne Einstellungen", async () => {
    const off = (await setupAccountingOrg({ year: 2449, name: "Zeitnaehe aus" })).orgId;
    await receivedDaysAgo(off, 30);
    const v = await getTimeliness(off, { now: NOW });
    expect(v).toMatchObject({ enabled: false, unbookedDocuments: { count: 0, oldest: [] }, openTasks: { count: 0, oldest: [] } });
    const none = (await dbInternal.organization.create({ data: { legalName: "Ohne", addressLine1: "W 1", postalCode: "12345", city: "S" }, select: { id: true } })).id;
    expect((await getTimeliness(none, { now: NOW })).enabled).toBe(false);
  });

  it("zeigt keine Notizen und trennt Firmen", async () => {
    const a = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe A" })).orgId;
    const b = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe B" })).orgId;
    const id = await receivedDaysAgo(a, 15);
    await dbInternal.incomingInvoice.update({ where: { id }, data: { internalNote: "GEHEIM-24B2" }, select: { id: true } });
    expect(JSON.stringify(await getTimeliness(a, { now: NOW }))).not.toContain("GEHEIM-24B2");
    expect((await getTimeliness(b, { now: NOW })).unbookedDocuments.count).toBe(0);
  });

  it("ignoriert Belege und Aufgaben vor dem Buchfuehrungsbeginn", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, start: "2449-06-01", name: "Zeitnaehe Beginn" })).orgId;
    await receivedDaysAgo(o, 30); // 21.05., vor dem Beginn
    const after = await receivedDaysAgo(o, 15); // 05.06.
    const mk = (days: number, originId: string) =>
      dbInternal.postingTask.create({ data: { orgId: o, origin: "INVOICE", originId, status: "PENDING", createdBy: "test", createdAt: ago(days) }, select: { id: true } });
    await mk(30, "inv-vor-start");
    const task = await mk(14, "inv-nach-start");
    const v = await getTimeliness(o, { now: NOW });
    expect(v.unbookedDocuments.oldest.map((i) => i.id)).toEqual([after]);
    expect(v.openTasks.oldest.map((i) => i.id)).toEqual([task.id]);
  });

  it("10-Tage-Grenze folgt dem Berliner Kalendertag", async () => {
    const o = (await setupAccountingOrg({ year: 2449, enabled: true, name: "Zeitnaehe Berlin" })).orgId;
    const now = new Date(Date.UTC(2449, 5, 20, 22, 30)); // 21.06. 00:30 Berlin (MESZ)
    const make = async (iso: string) => {
      const id = await mkIncoming(o, { issueDate: new Date(iso), grossCents: 100 });
      await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: new Date(iso) }, select: { id: true } });
      return id;
    };
    const ten = await make("2449-06-10T22:30:00.000Z"); // 11.06. 00:30 Berlin: 10 Tage -> nicht aelter
    const eleven = await make("2449-06-10T21:30:00.000Z"); // 10.06. 23:30 Berlin: 11 Tage -> aelter
    const v = await getTimeliness(o, { now });
    expect(v.unbookedDocuments.oldest.map((i) => i.id)).toEqual([eleven]);
    expect(v.unbookedDocuments.oldest.map((i) => i.id)).not.toContain(ten);
  });
});

// Bank und Kasse (Testjahr 2467)
const NOW2 = new Date(Date.UTC(2467, 5, 20, 10)); // 20.06.2467
const dayAgo = (n: number) => new Date(NOW2.getTime() - n * DAY).toISOString().slice(0, 10);
const cashOpts = { now: NOW2 };

describe("getTimeliness: Bank und Kasse", () => {
  it("zaehlt offene Bankumsaetze ab 11 Tagen (EUR, OPEN/PARTIAL), nicht 10, nicht 9, nicht erledigte", async () => {
    expect(BANK_TIMELINESS_DAYS).toBe(10);
    const o = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Bank" });
    const eleven = await mkAccountingTx(o, { amountCents: 5000, day: dayAgo(11), direction: "CRDT" });
    await mkAccountingTx(o, { amountCents: 5000, day: dayAgo(10), direction: "CRDT" });
    await mkAccountingTx(o, { amountCents: 5000, day: dayAgo(9), direction: "CRDT" });
    const partial = await mkAccountingTx(o, { amountCents: 3000, day: dayAgo(15), direction: "DBIT", status: "PARTIAL" });
    await dbInternal.bankTransaction.update({ where: { id: partial }, data: { allocatedCents: 1000 }, select: { id: true } });
    await mkAccountingTx(o, { amountCents: 100, day: dayAgo(30), direction: "CRDT", status: "MATCHED" });
    await mkAccountingTx(o, { amountCents: 100, day: dayAgo(30), direction: "CRDT", status: "IGNORED" });
    await mkAccountingTx(o, { amountCents: 100, day: dayAgo(30), direction: "CRDT", currency: "USD" });
    await mkAccountingTx(o, { amountCents: 100, day: dayAgo(30), direction: "CRDT", kind: "OWN_RETURN" });
    const v = await getTimeliness(o.orgId, { now: NOW2 });
    expect(v.openBankTransactions.count).toBe(2);
    expect(v.openBankTransactions.oldest).toEqual([
      { id: partial, date: new Date(`${dayAgo(15)}T00:00:00.000Z`), amountCents: -2000 },
      { id: eleven, date: new Date(`${dayAgo(11)}T00:00:00.000Z`), amountCents: 5000 },
    ]);
    expect(JSON.stringify(v)).not.toContain("Gegenpartei");
    expect(JSON.stringify(v)).not.toContain("Verwendungszweck");
  });

  it("ignoriert Bankumsaetze vor dem Buchfuehrungsbeginn und trennt Firmen", async () => {
    const o = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Bank Beginn" });
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { bookkeepingStart: new Date(`${dayAgo(14)}T00:00:00.000Z`) }, select: { orgId: true } });
    await mkAccountingTx(o, { amountCents: 100, day: dayAgo(20), direction: "CRDT" });
    const after = await mkAccountingTx(o, { amountCents: 200, day: dayAgo(12), direction: "CRDT" });
    const v = await getTimeliness(o.orgId, { now: NOW2 });
    expect(v.openBankTransactions.oldest.map((i) => i.id)).toEqual([after]);
    const b = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Bank Fremd" });
    expect((await getTimeliness(b.orgId, { now: NOW2 })).openBankTransactions.count).toBe(0);
  });

  it("Kasse nicht tagesaktuell: letzter Eintrag in den letzten 30 Tagen, aelter als ein Tag", async () => {
    const o = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Kasse" });
    await mkMoneyAccount(o.orgId, 1010, null);
    await mkMoneyAccount(o.orgId, 1020, null);
    await mkMoneyAccount(o.orgId, 1030, null);
    const stale = (await createCashBook(o.orgId, { name: "Veraltet" }, "t", cashOpts)).id;
    const fresh = (await createCashBook(o.orgId, { name: "Gestern", accountNumber: 1010 }, "t", cashOpts)).id;
    const idle = (await createCashBook(o.orgId, { name: "Ruhend", accountNumber: 1020 }, "t", cashOpts)).id;
    await createCashBook(o.orgId, { name: "Leer", accountNumber: 1030 }, "t", cashOpts);
    const dep = (book: string, date: string) =>
      addCashEntry(o.orgId, { cashBookId: book, date, direction: "IN", amountCents: 1000, categoryKey: "PRIVATEINLAGE", text: "Einlage Muster", idempotencyKey: `k-${randomUUID()}` }, "t", cashOpts);
    await dep(stale, dayAgo(3));
    await dep(fresh, dayAgo(1));
    await dep(idle, dayAgo(40));
    const v = await getTimeliness(o.orgId, { now: NOW2 });
    expect(v.cashNotCurrent).toEqual([{ cashBookId: stale, name: "Veraltet", lastEntryDate: dayAgo(3), ageDays: 3 }]);
    expect(v.negativeCashDays).toEqual({ count: 0, books: [] });
  });

  it("zeigt Tage mit negativem Kassenbestand je Kassenbuch", async () => {
    const o = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Kasse negativ" });
    const book = (await createCashBook(o.orgId, { name: "Ladenkasse" }, "t", cashOpts)).id;
    const acct = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 1000 }, select: { id: true } });
    await addCashEntry(o.orgId, { cashBookId: book, date: dayAgo(5), direction: "IN", amountCents: 1000, categoryKey: "PRIVATEINLAGE", text: "Einlage Muster", idempotencyKey: `k-${randomUUID()}` }, "t", cashOpts);
    // Ausserhalb des Kassenbuchs entstandener Fehlbestand (Direktbuchung): Bestand -4000 ab dem 3. Tag zuvor.
    const entry = await dbInternal.journalEntry.create({
      data: {
        orgId: o.orgId, fiscalYear: 2467, seq: 9001, documentDate: new Date(`${dayAgo(3)}T00:00:00.000Z`), bookingDate: new Date(`${dayAgo(3)}T00:00:00.000Z`),
        text: "Fehlbestand", origin: "MANUAL", originKey: "test-neg-1", contentSha256: "a".repeat(64), actor: "test",
      },
      select: { id: true },
    });
    await dbInternal.journalLine.create({ data: { orgId: o.orgId, entryId: entry.id, lineNo: 1, ledgerAccountId: acct.id, accountNumber: 1000, side: "C", amountCents: 5000 }, select: { id: true } });
    const v = await getTimeliness(o.orgId, { now: NOW2 });
    expect(v.negativeCashDays.count).toBe(1);
    expect(v.negativeCashDays.books).toEqual([{ cashBookId: book, name: "Ladenkasse", days: [dayAgo(3)] }]);
  });

  it("ohne eingeschaltete Buchhaltung leer", async () => {
    const off = await mkBankAccountingOrg({ year: 2467, name: "Zeitnaehe Bank aus", enabled: false });
    await mkAccountingTx(off, { amountCents: 100, day: dayAgo(30), direction: "CRDT" });
    const v = await getTimeliness(off.orgId, { now: NOW2 });
    expect(v).toMatchObject({ enabled: false, openBankTransactions: { count: 0, oldest: [] }, cashNotCurrent: [], negativeCashDays: { count: 0, books: [] } });
  });
});
