/**
 * A4: Die Buchhaltung blockiert die Fakturierung nie. Fehlende Konten, fehlendes Geschaeftsjahr, unbestaetigte
 * Zuordnung oder ein scheiternder Lauf verhindern weder Festschreiben, Storno, Zahlung noch Gegenbuchung, und der
 * Lauf aendert Rechnungen und Zahlungen nicht. Scheduler-Job `accounting` laeuft nach `payment-rules` unter der
 * Runner-Sperre. Testjahr 2428.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { JOB_ORDER, runScheduledJobs } from "@/domain/scheduler/runner";
import { billingSnapshot, changeMapping, mkPostingInvoice, mkPostingOrg, pay, taskFor, tasksOf, type PostingTestOrg } from "../helpers/posting-fixtures";

const broken = vi.hoisted(() => ({ on: false }));
vi.mock("@/domain/accounting/posting/inputs", async (orig) => {
  const m = await orig<typeof import("@/domain/accounting/posting/inputs")>();
  return {
    ...m,
    loadPostingEnvironment: vi.fn(async (...args: Parameters<typeof m.loadPostingEnvironment>) => {
      if (broken.on) throw new Error("Lauf kaputt");
      return m.loadPostingEnvironment(...args);
    }),
  };
});

const ISSUE = new Date("2428-04-02T10:00:00.000Z");
const PAID = new Date("2428-04-05T10:00:00.000Z");
const NEXT = new Date("2429-02-03T10:00:00.000Z");

/** Festschreiben, Zahlung, Teil-Gegenbuchung, Storno einer zweiten Rechnung: alles muss gelingen. */
async function billingCycle(o: PostingTestOrg, issue: Date, paid: Date): Promise<{ invoiceId: string; paymentId: string; stornoOf: string }> {
  const inv = await mkPostingInvoice(o, issue);
  expect(inv.number).not.toBe("");
  const p = await pay(o, inv.id, inv.grossCents, paid);
  expect(p.payment.status).toBe("PAID");
  const rev = await reversePayment(p.recorded.id, { amountCents: 1000, reason: "Teilerstattung" }, { actor: "tester", orgId: o.orgId, now: paid });
  expect(rev.paidAmountCents).toBe(inv.grossCents - 1000);
  const other = await mkPostingInvoice(o, issue);
  const c = await cancelInvoice(other.id, { orgId: o.orgId, now: paid });
  expect(c).toBeTruthy();
  return { invoiceId: inv.id, paymentId: p.recorded.id, stornoOf: other.id };
}

let o: PostingTestOrg;

beforeAll(async () => {
  o = await mkPostingOrg({ year: 2428, name: "A4 Fakturierung GmbH" });
}, 60_000);

describe("A4: Fakturierung läuft unverändert", () => {
  it("fehlende Konten + unbestätigte Zuordnung: alle Vorgänge gelingen, Lauf blockiert nur die Aufgaben und ändert keine Rechnung", async () => {
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, false);
    const c = await billingCycle(o, ISSUE, PAID);
    expect((await tasksOf(o.orgId)).length).toBeGreaterThanOrEqual(5);
    const before = await billingSnapshot(o.orgId);
    await runPostingTasks({ orgId: o.orgId, now: PAID });
    expect(await billingSnapshot(o.orgId)).toBe(before);
    expect(await taskFor(o.orgId, "INVOICE", c.invoiceId)).toMatchObject({ status: "BLOCKED", reasonCode: "MAPPING_UNCONFIRMED" });

    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    await runPostingTasks({ orgId: o.orgId, now: PAID });
    expect(await billingSnapshot(o.orgId)).toBe(before);
    expect(await taskFor(o.orgId, "INVOICE", c.invoiceId)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_MAPPING" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8400, true);
  });

  it("fehlendes Geschäftsjahr: Vorgänge im neuen Jahr gelingen, Aufgaben FISCAL_YEAR_MISSING", async () => {
    const c = await billingCycle(o, NEXT, NEXT);
    const before = await billingSnapshot(o.orgId);
    await runPostingTasks({ orgId: o.orgId, now: NEXT });
    expect(await billingSnapshot(o.orgId)).toBe(before);
    expect(await taskFor(o.orgId, "INVOICE", c.invoiceId)).toMatchObject({ status: "BLOCKED", reasonCode: "FISCAL_YEAR_MISSING" });
  });

  it("scheiternder Lauf: Fakturierung gelingt weiter, Aufgaben INTERNAL, Rechnungen unverändert", async () => {
    const x = await mkPostingOrg({ year: 2428, name: "A4 Lauffehler GmbH" });
    broken.on = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const c = await billingCycle(x, ISSUE, PAID);
      const before = await billingSnapshot(x.orgId);
      const r = await runPostingTasks({ orgId: x.orgId, now: PAID });
      expect(r.posted).toBe(0);
      expect(r.blocked).toBeGreaterThanOrEqual(4);
      expect(await billingSnapshot(x.orgId)).toBe(before);
      expect(await taskFor(x.orgId, "PAYMENT", c.paymentId)).toMatchObject({ status: "BLOCKED", reasonCode: "INTERNAL", reasonText: "Interner Fehler beim Buchen, Details im Protokoll" });
      // Weiterhin festschreiben und zahlen, während der Lauf kaputt ist.
      await billingCycle(x, ISSUE, PAID);
    } finally {
      broken.on = false;
      spy.mockRestore();
    }
    // Nach der Wartezeit (15 Minuten) wird erneut versucht.
    const r2 = await runPostingTasks({ orgId: x.orgId, now: new Date(PAID.getTime() + 20 * 60_000) });
    expect(r2.blocked).toBe(0);
    expect((await tasksOf(x.orgId)).every((t) => t.status === "POSTED" || t.status === "SKIPPED")).toBe(true);
  });
});

describe("Scheduler-Job accounting", () => {
  it("steht in der Reihenfolge direkt nach payment-rules", () => {
    const i = JOB_ORDER.indexOf("accounting");
    expect(i).toBeGreaterThan(0);
    expect(JOB_ORDER[i - 1]).toBe("payment-rules");
  });

  it("Sperre des Runners: gesperrt bucht nichts; danach bucht der Job und erinnert an das fehlende Folgejahr", async () => {
    const y = await mkPostingOrg({ year: 2428, name: "A4 Scheduler GmbH" });
    const inv = await mkPostingInvoice(y, ISSUE);
    const now = new Date("2428-12-05T10:00:00.000Z");
    await dbInternal.schedulerLock.create({ data: { job: "accounting", runId: "test-sperre", lockedAt: new Date() } });
    try {
      const locked = await runScheduledJobs({ jobs: ["accounting"], trigger: "MANUAL", now });
      expect(locked[0]).toMatchObject({ job: "accounting", ok: true, summary: { skipped: "locked" } });
      expect((await taskFor(y.orgId, "INVOICE", inv.id))?.status).not.toBe("POSTED");
    } finally {
      await dbInternal.schedulerLock.deleteMany({ where: { job: "accounting", runId: "test-sperre" } });
    }
    const [res] = await runScheduledJobs({ jobs: ["accounting"], trigger: "MANUAL", now });
    expect(res).toMatchObject({ job: "accounting", ok: true });
    expect(res.summary).toEqual(expect.objectContaining({ posted: expect.any(Number), blocked: expect.any(Number), skippedTasks: expect.any(Number) }));
    expect(res.summary.skipped).toBeUndefined();
    expect(await taskFor(y.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED" });
    expect(await dbInternal.notification.count({ where: { orgId: y.orgId, type: "FISCAL_YEAR_MISSING", dedupeKey: "FISCAL_YEAR_MISSING:2429" } })).toBe(1);
  }, 60_000);
});
