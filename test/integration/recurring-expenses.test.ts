/**
 * Regelmaessige Ausgaben: Vorschlag, Zuordnung von Beleg und Zahlung, was fehlt, Meldungen, pausieren und beenden,
 * Mandantentrennung; es wird nie gebucht. Testjahr 2473.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { createExpense, dismissSuggestion, finishReminder, setExpenseStatus, setOccurrenceSkipped, updateExpense } from "@/domain/expense/manage";
import { processExpenses } from "@/domain/expense/notify";
import { listExpenses, syncExpenses } from "@/domain/expense/overview";
import { expenseForSource, prefillExpense, suggestExpenses } from "@/domain/expense/suggest";
import { dashboardTodo } from "@/domain/dashboard/todo";
import type { NotificationType } from "@/domain/notifications/settings";
import { mkBankAccountingOrg, TEST_IBANS, type BankAccountingOrg } from "../helpers/bank-accounting";
import { mkIncoming } from "../helpers/accounting-incoming";

const at = (day: string) => new Date(`${day}T09:00:00.000Z`);
const ALL = new Set<NotificationType>(["EXPENSE_MISSING", "EXPENSE_REMINDER"]);
let other: BankAccountingOrg;
const org = () => mkBankAccountingOrg({ year: 2473 });

const receipt = (o: BankAccountingOrg, day: string, grossCents: number, supplierName = "Hosting Muster GmbH", more: object = {}) =>
  mkIncoming(o.orgId, { issueDate: at(day), grossCents, supplierName, ...more }).then(async (id) => {
    await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: at(day) } });
    return id;
  });
/** Auszug mit Ausgaben: nur dann gilt eine Zahlung als fehlend. */
const pay = async (o: BankAccountingOrg, day: string, amountCents: number, counterpartyName = "Hosting Muster GmbH", counterpartyIban: string | null = TEST_IBANS.D) => {
  await dbInternal.bankStatementImport.update({ where: { id: o.importId }, data: { debitsIncluded: true } });
  return (await dbInternal.bankTransaction.create({ data: { orgId: o.orgId, importId: o.importId, accountIban: TEST_IBANS.A, fingerprint: randomUUID(), bookingDate: new Date(`${day}T00:00:00.000Z`), amountCents, currency: "EUR", direction: "DBIT", kind: "REGULAR", status: "OPEN", counterpartyName, counterpartyIban, remittance: "Test" }, select: { id: true } })).id;
};
const input = (over: object = {}) => ({ name: "Hosting Muster GmbH", interval: "MONTHLY", amountCents: 4900, nextDue: "2473-03-05", ...over });
const states = async (orgId: string, day: string) => Object.fromEntries((await listExpenses(orgId, at(day)))[0]!.occurrences.map((x) => [x.due, x.state]));

beforeAll(async () => {
  other = await org();
}, 120_000);

describe("Regelmaessige Ausgaben", () => {
  it("schlaegt nach drei aehnlichen Belegen vor; angelegt oder abgelehnt nicht mehr", async () => {
    const o = await org();
    for (const [day, cents] of [["2473-01-05", 4900], ["2473-02-05", 4900], ["2473-03-05", 5100]] as const) await receipt(o, day, cents);
    for (const day of ["2473-01-01", "2473-02-01", "2473-03-01"]) await pay(o, day, 80000, "Vermietung Beispiel", TEST_IBANS.C);
    const found = await suggestExpenses(o.orgId, at("2473-03-10"));
    expect(found.map((f) => [f.source.kind, f.name, f.interval, f.amountCents, f.nextDue, f.count])).toEqual([
      ["PAYMENT", "Vermietung Beispiel", "MONTHLY", 80000, "2473-04-01", 3],
      ["RECEIPT", "Hosting Muster GmbH", "MONTHLY", 5100, "2473-04-05", 3],
    ]);
    expect(await suggestExpenses(other.orgId, at("2473-03-10"))).toEqual([]);
    await dismissSuggestion(o.orgId, found[0]!.source, "test", at("2473-03-10"));
    await createExpense(o.orgId, input({ amountCents: 5100, nextDue: "2473-04-05" }), found[1]!.source, "test", at("2473-03-10"));
    expect(await suggestExpenses(o.orgId, at("2473-03-10"))).toEqual([]);
    expect(await listExpenses(o.orgId, at("2473-03-10"))).toHaveLength(1);
  });

  it("ordnet Beleg und Zahlung zu, haelt sie fest und bucht nichts", async () => {
    const o = await org();
    const id = await createExpense(o.orgId, input(), null, "test", at("2473-03-01"));
    const r = await receipt(o, "2473-03-02", 5000);
    const p = await pay(o, "2473-03-06", 5000);
    const foreign = await receipt(o, "2473-03-03", 5000, "Anderer Muster KG");
    const older = await receipt(o, "2473-01-03", 4900);
    await pay(o, "2473-03-06", 25000);
    const entries = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    expect(await states(o.orgId, "2473-03-07")).toMatchObject({ "2473-03-05": "DONE" });
    await syncExpenses(o.orgId, at("2473-03-07"));
    expect(await dbInternal.recurringExpenseOccurrence.findMany({ where: { expenseId: id }, select: { incomingInvoiceId: true, transactionId: true } })).toEqual([{ incomingInvoiceId: r, transactionId: p }]);
    expect(await expenseForSource(o.orgId, { kind: "RECEIPT", id: r })).toMatchObject({ id, linked: true });
    expect(await expenseForSource(o.orgId, { kind: "RECEIPT", id: older })).toMatchObject({ id, linked: false });
    expect(await expenseForSource(o.orgId, { kind: "RECEIPT", id: foreign })).toBeNull();
    expect(await expenseForSource(other.orgId, { kind: "RECEIPT", id: r })).toBeNull();
    // Neuer Preis: Festgehaltenes bleibt.
    await updateExpense(o.orgId, id, input({ amountCents: 9900, nextDue: "2473-04-05" }), "test", at("2473-03-08"));
    expect(await states(o.orgId, "2473-03-08")).toMatchObject({ "2473-03-05": "DONE" });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(entries);
    expect((await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: p } })).status).toBe("OPEN");
  });

  it("meldet, was fehlt, einmal je Termin; eine Zahlung nur, wenn der Kontoauszug weit genug reicht", async () => {
    const o = await org();
    const id = await createExpense(o.orgId, input(), null, "test", at("2473-03-01"));
    expect(await states(o.orgId, "2473-03-15")).toMatchObject({ "2473-03-05": "WAITING" });
    expect(await states(o.orgId, "2473-03-16")).toMatchObject({ "2473-03-05": "MISSING_RECEIPT" });
    await pay(o, "2473-03-20", 100, "Kiosk", null);
    expect(await states(o.orgId, "2473-03-21")).toMatchObject({ "2473-03-05": "MISSING_BOTH" });
    const byType: Record<string, number> = {};
    await processExpenses(o.orgId, at("2473-03-21"), ALL, byType);
    await processExpenses(o.orgId, at("2473-03-22"), ALL, byType);
    expect(byType).toEqual({ EXPENSE_MISSING: 1 });
    expect(await dbInternal.notification.findFirst({ where: { orgId: o.orgId, type: "EXPENSE_MISSING" } })).toMatchObject({ title: "Hosting Muster GmbH: Beleg und Zahlung fehlen (Termin 05.03.2473)", link: `/buchhaltung/regelmaessig/${id}` });
    expect((await dashboardTodo(o.orgId, at("2473-03-21"))).find((t) => t.key === "EXPENSE_MISSING")).toMatchObject({ count: 1 });
    await receipt(o, "2473-03-04", 4900);
    expect(await states(o.orgId, "2473-03-21")).toMatchObject({ "2473-03-05": "MISSING_PAYMENT" });
    await setOccurrenceSkipped(o.orgId, id, "2473-03-05", true, "test", at("2473-03-21"));
    expect(await states(o.orgId, "2473-03-21")).toMatchObject({ "2473-03-05": "SKIPPED" });
    expect((await dashboardTodo(o.orgId, at("2473-03-21"))).some((t) => t.key === "EXPENSE_MISSING")).toBe(false);
  });

  it("ohne Beleg erwartet (Miete) zaehlt nur die Zahlung", async () => {
    const o = await org();
    await createExpense(o.orgId, input({ receiptExpected: false }), null, "test", at("2473-03-01"));
    await pay(o, "2473-03-04", 4900);
    expect(await states(o.orgId, "2473-03-20")).toMatchObject({ "2473-03-05": "DONE" });
  });

  it("pausiert und beendet fordert nichts nach, fortgesetzt gilt der naechste Termin", async () => {
    const o = await org();
    const id = await createExpense(o.orgId, input(), null, "test", at("2473-03-01"));
    await setExpenseStatus(o.orgId, id, "PAUSED", "test", at("2473-03-02"));
    expect((await listExpenses(o.orgId, at("2473-06-20")))[0]).toMatchObject({ status: "PAUSED", nextDue: null, occurrences: [] });
    await setExpenseStatus(o.orgId, id, "ACTIVE", "test", at("2473-06-20"));
    expect((await listExpenses(o.orgId, at("2473-06-20")))[0]).toMatchObject({ status: "ACTIVE", nextDue: "2473-07-05" });
    expect(await states(o.orgId, "2473-06-20")).toEqual({ "2473-07-05": "UPCOMING" });
    await setExpenseStatus(o.orgId, id, "ENDED", "test", at("2473-06-21"));
    expect((await listExpenses(o.orgId, at("2473-09-20")))[0]!.occurrences).toEqual([]);
  });

  it("erinnert an die Kuendigungsfrist, bis sie erledigt ist; ein neues Datum erinnert wieder", async () => {
    const o = await org();
    const id = await createExpense(o.orgId, input({ interval: "YEARLY", nextDue: "2473-12-01", cancelNote: "3 Monate vorher", remindOn: "2473-08-15" }), null, "test", at("2473-03-01"));
    const due = async (day: string) => (await listExpenses(o.orgId, at(day)))[0]!.reminderDue;
    expect([await due("2473-08-14"), await due("2473-08-15")]).toEqual([false, true]);
    const byType: Record<string, number> = {};
    await processExpenses(o.orgId, at("2473-08-15"), ALL, byType);
    expect(byType).toEqual({ EXPENSE_REMINDER: 1 });
    await finishReminder(o.orgId, id, "test", at("2473-08-16"));
    expect(await due("2473-08-17")).toBe(false);
    await updateExpense(o.orgId, id, input({ interval: "YEARLY", nextDue: "2473-12-01", cancelNote: "3 Monate vorher", remindOn: "2474-08-15" }), "test", at("2473-08-17"));
    expect(await due("2474-08-15")).toBe(true);
  });

  it("lehnt Doppeltes und Ungueltiges ab; fremde Firmen kommen nicht heran", async () => {
    const o = await org();
    const id = await createExpense(o.orgId, input(), null, "test", at("2473-03-01"));
    const r = await receipt(o, "2473-03-02", 4900);
    await expect(createExpense(o.orgId, input(), null, "test", at("2473-03-01"))).rejects.toThrow(/schon in der Liste/);
    for (const bad of [{ amountCents: 0 }, { name: " " }, { interval: "WEEKLY" }, { nextDue: "2473-02-30" }]) await expect(createExpense(o.orgId, input({ name: "Neu", ...bad }), null, "test")).rejects.toThrow();
    const no = /nicht gefunden/;
    await expect(createExpense(other.orgId, input(), { kind: "RECEIPT", id: r }, "test", at("2473-03-01"))).rejects.toThrow(no);
    await expect(updateExpense(other.orgId, id, input(), "test")).rejects.toThrow(no);
    await expect(setExpenseStatus(other.orgId, id, "ENDED", "test")).rejects.toThrow(no);
    await expect(setOccurrenceSkipped(other.orgId, id, "2473-03-05", true, "test")).rejects.toThrow(no);
    await expect(finishReminder(other.orgId, id, "test")).rejects.toThrow(no);
    expect(await prefillExpense(other.orgId, { kind: "RECEIPT", id: r }, at("2473-03-10"))).toBeNull();
    expect(await listExpenses(other.orgId, at("2473-03-10"))).toEqual([]);
    await expect(setOccurrenceSkipped(o.orgId, id, "2473-03-06", true, "test", at("2473-03-10"))).rejects.toThrow(/Termin gibt es nicht/);
  });
});
