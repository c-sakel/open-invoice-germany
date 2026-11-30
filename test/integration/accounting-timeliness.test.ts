/**
 * Zeitnaehe-Hinweise (§ 146 Abs. 1 AO): ungebuchte Eingangsbelege und liegengebliebene Buchungsaufgaben aelter als 10 Tage.
 * Testjahr 2449.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { TIMELINESS_DAYS } from "@/domain/accounting/constants";
import { setupAccountingOrg } from "../helpers/accounting";
import { bookedIncomingFixture, mkIncoming } from "../helpers/accounting-incoming";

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
