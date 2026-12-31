/**
 * Lernvorschlag im Bankabgleich: Kategorie wie bei der Mehrheit der letzten Umsätze derselben Gegenkonto-IBAN, Grenzen
 * (Rücknahme, Gleichstand, Richtung, Umbuchung, Zahlungsanbieter, fremde Firma, Kleinunternehmer) und „Regel daraus anlegen“.
 * Testjahr 2440, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { learnedBankSuggestions } from "@/domain/accounting/bank/learn";
import { createRuleFromLearnedCore, loadRowAccounting } from "@/components/bank/bank-accounting-core";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg, type MkAccountingTx } from "../helpers/bank-accounting";

const NOW = new Date("2440-06-01T08:00:00.000Z");
const previousSecret = process.env.AUTH_SECRET;
let day = 0;

beforeAll(() => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
});
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

/** Je Umsatz ein späterer Tag: die Reihenfolge ist eindeutig. */
const mkTx = (o: BankAccountingOrg, t: Partial<MkAccountingTx> = {}): Promise<string> =>
  mkAccountingTx(o, { amountCents: 1_000, day: new Date(Date.UTC(2440, 0, 2 + day++)).toISOString().slice(0, 10), direction: "DBIT", counterpartyIban: TEST_IBANS.C, ...t });

async function assigned(o: BankAccountingOrg, categoryKey: string, t: Partial<MkAccountingTx> = {}, taxCode?: string): Promise<string> {
  const id = await mkTx(o, t);
  await assignBankTransaction(o.orgId, id, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [{ target: "CATEGORY", categoryKey, amountCents: 1_000, ...(taxCode ? { taxCode } : {}) }] }, "tester", { now: NOW, createdBy: "user" });
  return id;
}
const learned = async (o: BankAccountingOrg, t: Partial<MkAccountingTx> = {}) => {
  const id = await mkTx(o, t);
  return (await learnedBankSuggestions(o.orgId, [id])).get(id) ?? null;
};

describe("Vorschlag", () => {
  let o: BankAccountingOrg;
  beforeAll(async () => {
    o = await mkBankAccountingOrg({ year: 2440, name: "Bank lernt" });
  }, 120_000);

  it("Mehrheit der letzten Umsätze, eine Ausnahme prägt nicht; ohne Vorgänger nichts", async () => {
    expect(await learned(o)).toBeNull();
    await assigned(o, "BANKGEBUEHREN");
    expect(await learned(o)).toMatchObject({ categoryKey: "BANKGEBUEHREN", reason: "wie beim letzten Umsatz mit dieser IBAN" });
    await assigned(o, "BANKGEBUEHREN");
    await assigned(o, "SOFTWARE", {}, "VST19");
    expect(await learned(o)).toEqual({ categoryKey: "BANKGEBUEHREN", categoryName: "Bankgebühren", categoryDirection: "EXPENSE", taxCode: "NO_VST", reason: "wie bei 2 der letzten 3 Umsätze mit dieser IBAN", unanimous: false });
    // andere IBAN, andere Richtung, fremde Firma
    expect(await learned(o, { counterpartyIban: TEST_IBANS.D })).toBeNull();
    expect(await learned(o, { direction: "CRDT" })).toBeNull();
    const other = await mkBankAccountingOrg({ year: 2440, name: "Bank lernt fremd" });
    expect(await learned(other)).toBeNull();
    expect((await learnedBankSuggestions(other.orgId, [await mkTx(o)])).size).toBe(0);
  }, 60_000);

  it("Rücknahme zählt nicht; Gleichstand, Umbuchung und Rückgabe: kein Vorschlag", async () => {
    const iban = { counterpartyIban: TEST_IBANS.B };
    const first = await assigned(o, "SOFTWARE", iban, "VST19");
    expect(await learned(o, iban)).toMatchObject({ categoryKey: "SOFTWARE", taxCode: "VST19" });
    const a = await dbInternal.bankAssignment.findFirstOrThrow({ where: { transactionId: first, kind: "ASSIGN" }, select: { id: true } });
    await undoBankAssignment(o.orgId, first, { assignmentId: a.id, reason: "Falsch zugeordnet, bitte neu", idempotencyKey: randomUUID() }, "tester", { now: NOW });
    expect(await learned(o, iban)).toBeNull();
    await assigned(o, "SOFTWARE", iban, "VST19");
    await assigned(o, "BANKGEBUEHREN", iban);
    expect(await learned(o, iban)).toBeNull();
    const transfer = await dbInternal.bookingCategory.findFirstOrThrow({ where: { orgId: o.orgId, direction: "TRANSFER", archived: false }, select: { key: true } });
    await assigned(o, transfer.key, { counterpartyIban: TEST_IBANS.UNMAPPED });
    expect(await learned(o, { counterpartyIban: TEST_IBANS.UNMAPPED })).toBeNull();
    expect(await learned(o, { kind: "OWN_RETURN" })).toBeNull();
  });

  it("Zahlungsanbieter: eine IBAN, viele Empfänger, kein Vorschlag", async () => {
    expect(await learned(o)).not.toBeNull();
    const id = await mkTx(o);
    await dbInternal.bankTransaction.updateMany({ where: { id }, data: { counterpartyName: "PayPal Europe" } });
    expect((await learnedBankSuggestions(o.orgId, [id])).size).toBe(0);
    expect(await learned(o, { remittance: "Mollie Auszahlung" })).toBeNull();
  });

  it("Kleinunternehmer: Kategorie ohne Vorsteuer", async () => {
    const ku = await mkBankAccountingOrg({ year: 2440, name: "Bank lernt KU" });
    await assigned(ku, "SOFTWARE", {}, "VST19");
    await dbInternal.organization.update({ where: { id: ku.orgId }, data: { smallBusiness: true }, select: { id: true } });
    expect(await learned(ku)).toMatchObject({ categoryKey: "SOFTWARE", taxCode: null });
  }, 60_000);
});

describe("Regel daraus anlegen", () => {
  it("Regel mit IBAN (nur Prüfwert) und Richtung, ohne Autobuchung; danach schlägt die Regel vor", async () => {
    const o = await mkBankAccountingOrg({ year: 2440, name: "Bank Regel" });
    await assigned(o, "SOFTWARE", {}, "VST19");
    const id = await mkTx(o);
    const before = await loadRowAccounting(o.orgId, [id], true);
    expect(before.learned.get(id)).toMatchObject({ categoryKey: "SOFTWARE" });
    const entries = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });

    const r = await createRuleFromLearnedCore(o.orgId, "tester", id);
    expect(r.ok).toBe(true);
    const rules = await dbInternal.bankRule.findMany({ where: { orgId: o.orgId } });
    expect(rules).toEqual([expect.objectContaining({ name: "Gegenpartei Muster", direction: "DBIT", categoryKey: "SOFTWARE", taxCode: "VST19", active: true, autoBook: false, accountIban: null, textContains: null, createdBy: "tester" })]);
    expect(JSON.stringify(rules)).not.toContain(TEST_IBANS.C.slice(4));
    const after = await loadRowAccounting(o.orgId, [id], true);
    expect(after.rules.get(id)?.ruleId).toBe(rules[0]!.id);
    expect(after.learned.size).toBe(0);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(entries);

    // Zweiter Klick, fremder Umsatz, ungültige Id: keine weitere Regel.
    expect(await createRuleFromLearnedCore(o.orgId, "tester", id)).toMatchObject({ ok: false });
    const other = await mkBankAccountingOrg({ year: 2440, name: "Bank Regel fremd" });
    expect(await createRuleFromLearnedCore(other.orgId, "tester", id)).toMatchObject({ ok: false });
    expect(await createRuleFromLearnedCore(o.orgId, "tester", { id })).toMatchObject({ ok: false });
    expect(await dbInternal.bankRule.count({ where: { orgId: { in: [o.orgId, other.orgId] } } })).toBe(1);
  }, 120_000);
});
