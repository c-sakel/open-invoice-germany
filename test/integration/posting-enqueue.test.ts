/**
 * Buchungsaufgaben (Outbox): Festschreiben, Storno, Teilgutschrift, Zahlung, Skonto, Gegenbuchung, Bankbestaetigung
 * und Komplett-Anlage legen bei eingeschalteter Buchhaltung genau eine Aufgabe je Beleg bzw. Zahlungszeile an,
 * ausgeschaltet keine. Testjahr 2428.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { enqueuePostingWithinTx } from "@/domain/accounting/posting/enqueue";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { createInvoiceComplete } from "@/domain/invoice/create-complete";
import { confirmBankMatch } from "@/domain/bank/confirm";
import { mkBankTx } from "../helpers/bank-fixtures";
import { invoiceInput, mkPostingInvoice, mkPostingOrg, pay, taskFor, tasksOf, type PostingTestOrg } from "../helpers/posting-fixtures";

const ISSUE = new Date("2428-03-02T10:00:00.000Z");
const PAID = new Date("2428-03-05T10:00:00.000Z");

let on: PostingTestOrg;
let off: PostingTestOrg;

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  on = await mkPostingOrg({ year: 2428, name: "Outbox An GmbH" });
  off = await mkPostingOrg({ year: 2428, enabled: false, name: "Outbox Aus GmbH" });
}, 60_000);

const countFor = (orgId: string, originId: string) => dbInternal.postingTask.count({ where: { orgId, originId } });

describe("Buchhaltung aus: keine Aufgaben", () => {
  it("Festschreiben, Zahlung, Gegenbuchung, Storno erzeugen keine Aufgabe", async () => {
    const inv = await mkPostingInvoice(off, ISSUE);
    const r = await pay(off, inv.id, 5000, PAID);
    await reversePayment(r.recorded.id, { reason: "Fehlbuchung" }, { actor: "tester", orgId: off.orgId, now: PAID });
    await cancelInvoice(inv.id, { orgId: off.orgId, now: PAID });
    expect(await tasksOf(off.orgId)).toHaveLength(0);
  });

  it("eingerichtet, aber wieder ausgeschaltet: keine Aufgabe", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Outbox Wieder Aus GmbH" });
    await setAccountingEnabled(o.orgId, false, "tester");
    await mkPostingInvoice(o, ISSUE);
    expect(await tasksOf(o.orgId)).toHaveLength(0);
  });
});

describe("Wiedereinschalten holt die Aus-Phase nach", () => {
  const ENV = { env: { ACCOUNTING_ENABLE: "1" } };

  it("aus -> festschreiben + zahlen -> an: Aufgaben vorhanden (Beleg vor Zahlung), vorher gebuchte nicht doppelt", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Outbox Nachholen GmbH" });
    const before = await mkPostingInvoice(o, ISSUE);
    expect(await countFor(o.orgId, before.id)).toBe(1);
    await setAccountingEnabled(o.orgId, false, "tester");
    const inv = await mkPostingInvoice(o, ISSUE);
    const r = await pay(o, inv.id, 5000, PAID);
    expect(await countFor(o.orgId, inv.id)).toBe(0);
    await setAccountingEnabled(o.orgId, true, "tester", ENV);
    const tasks = await tasksOf(o.orgId);
    expect(tasks.map((t) => [t.origin, t.originId, t.status])).toEqual([
      ["INVOICE", before.id, "PENDING"],
      ["INVOICE", inv.id, "PENDING"],
      ["PAYMENT", r.recorded.id, "PENDING"],
    ]);
    expect(tasks[1].createdBy).toBe("tester");
    const log = await dbInternal.changeLog.findFirst({ where: { orgId: o.orgId, action: "ENABLE" }, orderBy: { id: "desc" }, select: { diffJson: true } });
    expect(JSON.parse(log!.diffJson)).toMatchObject({ enabled: true, caughtUpTasks: 2 });
    // Erneutes Aus/An legt nichts doppelt an.
    await setAccountingEnabled(o.orgId, false, "tester");
    await setAccountingEnabled(o.orgId, true, "tester", ENV);
    expect(await tasksOf(o.orgId)).toHaveLength(3);
  });

  it("erstes Einschalten legt für den Bestand keine Aufgaben an (Bestandsaufbau)", async () => {
    const o = await mkPostingOrg({ year: 2428, enabled: false, name: "Outbox Erstes An GmbH" });
    await mkPostingInvoice(o, ISSUE);
    await saveDatevSettings(o.orgId, { consultantNumber: 1001, clientNumber: 1 }, "test");
    await confirmDatevMapping(o.orgId, "Zuordnung geprüft", "test");
    await setAccountingEnabled(o.orgId, true, "tester", ENV);
    expect(await tasksOf(o.orgId)).toHaveLength(0);
  });
});

describe("Buchhaltung an: genau eine Aufgabe je Beleg und Zahlungszeile", () => {
  it("Festschreiben: eine INVOICE-Aufgabe mit Akteur, zweiter Aufruf legt keine weitere an", async () => {
    const inv = await mkPostingInvoice(on, ISSUE);
    const t = await dbInternal.postingTask.findMany({ where: { orgId: on.orgId, originId: inv.id }, select: { origin: true, createdBy: true } });
    expect(t).toEqual([{ origin: "INVOICE", createdBy: "tester" }]);
    const again = await dbInternal.$transaction((tx) => enqueuePostingWithinTx(tx, { orgId: on.orgId, origin: "INVOICE", originId: inv.id, createdBy: "tester" }));
    expect(again).toBe(false);
    expect(await countFor(on.orgId, inv.id)).toBe(1);
  });

  it("Zahlung mit Skonto: je Zahlungszeile eine PAYMENT-Aufgabe (Zahlung + Skontozeile)", async () => {
    const inv = await mkPostingInvoice(on, ISSUE, { skonto: true });
    const r = await pay(on, inv.id, inv.grossCents - Math.round(inv.grossCents * 0.02), PAID, { applySkonto: true });
    expect(r.skontoPayment).toBeDefined();
    expect(await taskFor(on.orgId, "PAYMENT", r.recorded.id)).not.toBeNull();
    expect(await taskFor(on.orgId, "PAYMENT", r.skontoPayment!.id)).not.toBeNull();
    expect(await dbInternal.postingTask.count({ where: { orgId: on.orgId, origin: "PAYMENT", originId: { in: [r.recorded.id, r.skontoPayment!.id] } } })).toBe(2);
  });

  it("Gegenbuchung mit Skonto: Gegenbuchung und Skonto-Gegenbuchung je eine Aufgabe", async () => {
    const inv = await mkPostingInvoice(on, ISSUE, { skonto: true });
    const r = await pay(on, inv.id, inv.grossCents - Math.round(inv.grossCents * 0.02), PAID, { applySkonto: true });
    const rev = await reversePayment(r.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: on.orgId, now: PAID });
    expect(rev.skontoReversal).toBeDefined();
    expect(await taskFor(on.orgId, "PAYMENT", rev.reversal.id)).not.toBeNull();
    expect(await taskFor(on.orgId, "PAYMENT", rev.skontoReversal!.id)).not.toBeNull();
  });

  it("Teilgutschrift mit Verrechnung: Gutschrift (INVOICE) und Verrechnungszeile (PAYMENT)", async () => {
    const inv = await mkPostingInvoice(on, ISSUE);
    await createPartialCreditNote(
      inv.id,
      { lines: [{ description: "Nachlass", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 2000, taxRate: 19, taxCategory: "S" }] },
      { orgId: on.orgId, now: PAID, actor: "tester" },
    );
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv.id }, select: { id: true } });
    const offset = await dbInternal.payment.findFirstOrThrow({ where: { invoiceId: inv.id, method: "CREDIT_NOTE" }, select: { id: true } });
    expect(await countFor(on.orgId, credit.id)).toBe(1);
    expect(await taskFor(on.orgId, "PAYMENT", offset.id)).not.toBeNull();
  });

  it("Storno: Stornobeleg bekommt eine INVOICE-Aufgabe", async () => {
    const inv = await mkPostingInvoice(on, ISSUE);
    await cancelInvoice(inv.id, { orgId: on.orgId, now: PAID });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv.id }, select: { id: true } });
    expect(await taskFor(on.orgId, "INVOICE", storno.id)).not.toBeNull();
  });

  it("Bankbestaetigung: Zahlung aus dem Bankabgleich bekommt eine Aufgabe", async () => {
    const inv = await mkPostingInvoice(on, ISSUE);
    const txId = await mkBankTx(on, { amountCents: inv.grossCents, bookingDate: PAID });
    const r = await confirmBankMatch(on.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossCents }], expectedAllocatedCents: 0 }, { actor: "tester", createdBy: "user", now: PAID });
    expect(await taskFor(on.orgId, "PAYMENT", r.payments[0]!.paymentId)).not.toBeNull();
  });

  it("Komplett-Anlage (Anlegen + Festschreiben + Zahlung): je eine Aufgabe", async () => {
    const res = await createInvoiceComplete(on.orgId, invoiceInput(on, ISSUE), { payment: { method: "TRANSFER", paidAt: PAID }, actor: "tester", createdBy: "api", now: ISSUE });
    expect(res.paymentId).not.toBeNull();
    expect(await taskFor(on.orgId, "INVOICE", res.invoice.id)).not.toBeNull();
    expect(await taskFor(on.orgId, "PAYMENT", res.paymentId!)).not.toBeNull();
  });
});
