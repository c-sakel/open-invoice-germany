/**
 * Buchungslauf: Wartezeit bei wiederholten Fehlern (INTERNAL, dauerhafte Gruende), Budget je Herkunft fuer blockierte
 * Aufgaben (Vorrang offener Aufgaben bei vollem Blockiert-Budget), Festschreiben/Zahlung in geschlossenem Monat (A4).
 * Testjahr 2447.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { closePeriod } from "@/domain/accounting/period";
import { changeMapping, mkPostingInvoice, mkPostingOrg, pay, taskFor } from "../helpers/posting-fixtures";

const ISSUE = new Date("2447-03-02T10:00:00.000Z");
const PAID = new Date("2447-03-05T10:00:00.000Z");
const T0 = new Date("2447-03-06T10:00:00.000Z");
const minutes = (base: Date, m: number) => new Date(base.getTime() + m * 60_000);

const taskRow = (orgId: string, originId: string) =>
  dbInternal.postingTask.findFirstOrThrow({ where: { orgId, originId }, select: { id: true, status: true, reasonCode: true, attempts: true, retryAfter: true } });

async function fakeInternal(orgId: string, n: number, prefix: string): Promise<void> {
  await dbInternal.postingTask.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      orgId, origin: "INVOICE", originId: `${prefix}-${i}`, status: "BLOCKED", reasonCode: "INTERNAL",
      reasonText: "Interner Fehler beim Buchen, Details im Protokoll", attempts: 1, createdBy: "test", createdAt: new Date("2000-01-01T00:00:00.000Z"),
    })),
  });
}

describe("Wartezeit bei wiederholten Fehlern", () => {
  it("3 x INTERNAL: retryAfter 15/60/240 Minuten, vor Ablauf kein Versuch", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Wartezeit Intern GmbH" });
    await dbInternal.postingTask.create({ data: { orgId: o.orgId, origin: "INVOICE", originId: `fehlt-${o.orgId}`, createdBy: "test" } });
    const id = `fehlt-${o.orgId}`;
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    let t = await taskRow(o.orgId, id);
    expect(t).toMatchObject({ status: "BLOCKED", reasonCode: "INTERNAL", attempts: 1 });
    expect(t.retryAfter?.getTime()).toBe(minutes(T0, 15).getTime());

    await runPostingTasks({ orgId: o.orgId, now: minutes(T0, 10) });
    expect((await taskRow(o.orgId, id)).attempts).toBe(1);

    const t2 = minutes(T0, 16);
    await runPostingTasks({ orgId: o.orgId, now: t2 });
    t = await taskRow(o.orgId, id);
    expect(t.attempts).toBe(2);
    expect(t.retryAfter?.getTime()).toBe(minutes(t2, 60).getTime());

    await runPostingTasks({ orgId: o.orgId, now: minutes(t2, 59) });
    expect((await taskRow(o.orgId, id)).attempts).toBe(2);
    const t3 = minutes(t2, 61);
    await runPostingTasks({ orgId: o.orgId, now: t3 });
    t = await taskRow(o.orgId, id);
    expect(t.attempts).toBe(3);
    expect(t.retryAfter?.getTime()).toBe(minutes(t3, 240).getTime());
  }, 60_000);

  it("dauerhafter Grund: erster Versuch ohne Wartezeit, wiederholtes gleiches Ergebnis mit Wartezeit; Erfolg setzt sie zurueck", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Wartezeit Dauerhaft GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    let t = await taskRow(o.orgId, inv.id);
    expect(t).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_MAPPING", attempts: 1, retryAfter: null });

    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|7", 8300, true);
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    t = await taskRow(o.orgId, inv.id);
    expect(t.attempts).toBe(2);
    expect(t.retryAfter?.getTime()).toBe(minutes(T0, 15).getTime());

    // Behoben, aber die Wartezeit laeuft noch: kein Versuch; danach gebucht und retryAfter geloescht.
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8400, true);
    await runPostingTasks({ orgId: o.orgId, now: minutes(T0, 5) });
    expect((await taskRow(o.orgId, inv.id)).status).toBe("BLOCKED");
    await runPostingTasks({ orgId: o.orgId, now: minutes(T0, 16) });
    expect(await taskRow(o.orgId, inv.id)).toMatchObject({ status: "POSTED", retryAfter: null });
  }, 60_000);

  it("dauerhafter Grund: Stufen 240 und 1440 Minuten, hoechste Stufe bleibt", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Wartezeit Deckel GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    const id = (await taskRow(o.orgId, inv.id)).id;
    const day = 24 * 60;
    let now = T0;
    for (const [attempts, expected] of [[3, 240], [4, 1440], [9, 1440]] as const) {
      // Versuchszaehler setzen, danach Konfiguration aendern (updatedAt der Aufgabe liegt davor), Wartezeit abwarten.
      await dbInternal.postingTask.update({ where: { id }, data: { attempts, retryAfter: null }, select: { id: true } });
      await new Promise((r) => setTimeout(r, 20));
      await changeMapping(o.orgId, "REVENUE", "REGULAR|S|7", 8300 + attempts, true);
      now = minutes(now, 2 * day);
      await runPostingTasks({ orgId: o.orgId, now });
      const t = await taskRow(o.orgId, inv.id);
      expect(t.attempts).toBe(attempts + 1);
      expect(t.retryAfter?.getTime()).toBe(minutes(now, expected).getTime());
    }
  }, 60_000);

  it("DEPENDENCY ohne Wartezeit", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Wartezeit Abhaengig GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    const p = await pay(o, inv.id, inv.grossCents, PAID);
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    expect((await taskRow(o.orgId, p.recorded.id)).retryAfter).toBeNull();
  }, 60_000);
});

describe("Budget je Herkunft (R1/R3)", () => {
  it("600 INTERNAL-Rechnungsaufgaben: neue offene Rechnung wird gebucht, blockierte Zahlung (Abhaengigkeit gelöst) erhaelt Budget", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Budget Herkunft GmbH" });
    const first = await mkPostingInvoice(o, ISSUE);
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    expect(await taskFor(o.orgId, "INVOICE", first.id)).toMatchObject({ status: "POSTED" });
    const p = await pay(o, first.id, first.grossCents, PAID);
    await dbInternal.postingTask.updateMany({
      where: { orgId: o.orgId, origin: "PAYMENT", originId: p.recorded.id },
      data: { status: "BLOCKED", reasonCode: "DEPENDENCY", reasonText: "Wartet auf die Buchung eines anderen Vorgangs", updatedAt: new Date("2000-01-01T00:00:00.000Z") },
    });
    await fakeInternal(o.orgId, 600, `alt-${o.orgId}`);
    const neu = await mkPostingInvoice(o, ISSUE);

    const r = await runPostingTasks({ orgId: o.orgId, now: T0, limit: 2 });
    expect(await taskFor(o.orgId, "INVOICE", neu.id)).toMatchObject({ status: "POSTED" });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
    expect(r.posted).toBe(2);
    expect(r.blockedOpen).toBe(600);
  }, 120_000);
});

describe("A4: geschlossener Monat blockiert die Fakturierung nicht", () => {
  it("Festschreiben und Zahlung im geschlossenen Monat gelingen, die Aufgaben sind PERIOD_CLOSED", async () => {
    const o = await mkPostingOrg({ year: 2447, name: "Periode Fakturierung GmbH" });
    for (const m of [1, 2]) await closePeriod(o.orgId, 2447, m, "tester", { now: new Date("2447-04-01T10:00:00.000Z") });
    const inv = await mkPostingInvoice(o, new Date("2447-02-10T10:00:00.000Z"));
    expect(inv.number).not.toBe("");
    const p = await pay(o, inv.id, inv.grossCents, new Date("2447-02-12T10:00:00.000Z"));
    expect(p.payment.status).toBe("PAID");
    await runPostingTasks({ orgId: o.orgId, now: T0 });
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", reasonCode: "PERIOD_CLOSED" });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
  }, 60_000);
});
