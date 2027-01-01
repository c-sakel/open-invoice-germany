/** Schon eingetragene Zahlungen auf dem PayPal-Konto: erkennen, verbinden, buchen, sperren. Nur Attrappen, alle Angaben erfunden. */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { confirmBankMatch } from "@/domain/bank/confirm";
import { importFeedStatement } from "@/domain/bank/import";
import { linkRecordedPayments, recordedHits, recordedNotes } from "@/domain/bank/recorded";
import { bankProposals } from "@/domain/accounting/bank/proposal";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { reconcileAttempt } from "@/domain/online-payment/reconcile";
import { connectShop, saveShopSettings } from "@/domain/shop/store";
import { runShopNow } from "@/domain/shop/run";
import type { ShopSettingsInput } from "@/schemas/shop";
import { accountBalance, allocationInvariant, closeMonth, failureCode, linesOf, mkAccountingTx, mkMoneyAccount, TEST_IBANS } from "../helpers/bank-accounting";
import { mkPostingInvoice, mkPostingOrg } from "../helpers/posting-fixtures";
import { FakeWoo, type WooInput } from "../helpers/shop-fixtures";

const YEAR = 2031;
const PAYPAL = 1361;
const TRANSIT = 1360;
const at = (day: string, time = "10:00:00") => new Date(`${YEAR}-${day}T${time}.000Z`);
process.env.AUTH_SECRET = "recorded-test-geheimnis-0123456789abcdef";
let n = 0;

async function setup(settings: Partial<ShopSettingsInput> = {}, opts: { enabled?: boolean; account?: boolean } = {}) {
  const org = await mkPostingOrg({ year: YEAR, enabled: opts.enabled ?? true });
  if (opts.account !== false) await mkMoneyAccount(org.orgId, PAYPAL, PAYPAL_ACCOUNT_ID);
  const woo = new FakeWoo();
  const deps = { http: woo.http, wait: async () => {} };
  const { id } = await connectShop(org.orgId, { provider: "WOOCOMMERCE", name: "Tassenladen", address: `konto${++n}.example.com`, key: "ck_test", secret: "cs_test" }, "tester", { now: at("02-01"), deps });
  await saveShopSettings(org.orgId, id, { mode: "INVOICE", invoiceAction: "FINAL", importFrom: `${YEAR}-01-01`, ...settings }, { activate: true, now: at("02-01") });
  const run = (now: Date) => runShopNow(org.orgId, id, "tester", now, deps);
  const paypal = (over: { amountCents?: number; endToEndId?: string; remittance?: string; day?: string } = {}) =>
    mkAccountingTx(org, { amountCents: 2_380, direction: "CRDT", accountIban: PAYPAL_ACCOUNT_ID, endToEndId: "TX1001", remittance: "Zahlung", day: `${YEAR}-02-03`, ...over });
  const link = (now = at("02-05")) => linkRecordedPayments(org.orgId, { now });
  const post = (now = at("02-05")) => runPostingTasks({ orgId: org.orgId, now });
  return { ...org, woo, run, paypal, link, post };
}

const order = (id: number, day = "02-03", over: Partial<WooInput> = {}): WooInput => ({ id, day: at(day).toISOString(), total: "23.80", tax: "3.80", items: [{ id: id * 10, net: "20.00", tax: "3.80" }], ...over });
const active = (txId: string) => dbInternal.bankAssignment.findMany({ where: { transactionId: txId, kind: "ASSIGN", undoneBy: { is: null } } });
const status = async (id: string) => (await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id } })).status;
const payments = (orgId: string) => dbInternal.payment.count({ where: { invoice: { orgId } } });

describe("Onlineshop und PayPal-Konto", () => {
  it("verbindet über die Vorgangsnummer, bucht PayPal an Geldtransit und legt keine zweite Zahlung an", async () => {
    const s = await setup();
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const tx = await s.paypal();
    await s.post();
    const [a] = await active(tx);
    expect(a).toMatchObject({ target: "RECORDED", amountCents: 2_380, createdBy: "system" });
    expect(a!.text).toMatch(/^Bestellung 1001, Rechnung PR/);
    expect(await linesOf(a!.journalEntryId!)).toEqual([[PAYPAL, "D", 2_380], [TRANSIT, "C", 2_380]]);
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(0);
    expect(await accountBalance(s.orgId, PAYPAL)).toBe(2_380);
    expect(await payments(s.orgId)).toBe(1);
    expect(await status(tx)).toBe("MATCHED");
    expect((await allocationInvariant(s.orgId, tx)).ok).toBe(true);
    // Beliebig oft ohne Wirkung.
    await s.post();
    expect(await s.link()).toEqual({ linked: 0, booked: 0 });
    expect(await dbInternal.bankAssignment.count({ where: { transactionId: tx } })).toBe(1);
  });

  it("erkennt ohne passende Vorgangsnummer Bestellnummer und Betrag, sonst nichts", async () => {
    const s = await setup();
    s.woo.orders = [order(4711), order(4712), order(4713)];
    await s.run(at("02-04"));
    const good = await s.paypal({ endToEndId: "9AB12345CD678901E", remittance: "Rechnung WC-4711" });
    const amount = await s.paypal({ endToEndId: "9AB12345CD678902E", remittance: "Rechnung WC-4712", amountCents: 2_381 });
    const late = await s.paypal({ endToEndId: "9AB12345CD678903E", remittance: "Rechnung WC-4713", day: `${YEAR}-02-20` });
    const text = await s.paypal({ endToEndId: "9AB12345CD678904E", remittance: "Danke" });
    await dbInternal.shopOrder.updateMany({ where: { orgId: s.orgId, number: "4712" }, data: { transactionId: "1ZZ99999ZZ999999Z" } });
    const other = await s.paypal({ endToEndId: "9AB12345CD678905E", remittance: "Rechnung WC-4712" });
    await s.post(at("02-21"));
    expect(await Promise.all([good, amount, late, text, other].map(status))).toEqual(["MATCHED", "OPEN", "OPEN", "OPEN", "OPEN"]);
  });

  it("zweite Zahlung zur selben Bestellung bleibt offen", async () => {
    const s = await setup();
    s.woo.orders = [order(4711)];
    await s.run(at("02-04"));
    const first = await s.paypal({ endToEndId: "9AB12345CD678901E", remittance: "WC-4711" });
    const second = await s.paypal({ endToEndId: "9AB12345CD678902E", remittance: "WC-4711", day: `${YEAR}-02-04` });
    await s.post();
    expect([await status(first), await status(second)]).toEqual(["MATCHED", "OPEN"]);
    expect((await recordedHits(s.orgId, [second])).size).toBe(0);
  });

  it("Tagessumme: jede Bestellung einzeln, der Geldtransit geht auf", async () => {
    const s = await setup({ mode: "INCOME", incomeGrouping: "DAILY", autoBook: true });
    s.woo.orders = [order(1001), order(1002)];
    await s.run(at("02-04"));
    await s.run(at("02-05"));
    const ids = [await s.paypal(), await s.paypal({ endToEndId: "TX1002" })];
    await s.post();
    expect(await Promise.all(ids.map(status))).toEqual(["MATCHED", "MATCHED"]);
    expect(await dbInternal.externalIncomePayment.count({ where: { orgId: s.orgId } })).toBe(1);
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(0);
  });

  it("der Import verbindet sofort; ohne Buchhaltung ohne Buchung, nach dem Einschalten folgt sie", async () => {
    const s = await setup({}, { enabled: false });
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const t = { bookingDate: new Date(`${YEAR}-02-03T00:00:00.000Z`), valueDate: null, amountCents: 2_380, currency: "EUR", direction: "CRDT", counterpartyName: "Mara Beispiel", counterpartyIban: null, remittance: "Zahlung", endToEndId: "TX1001", acctSvcrRef: null, bankTxCode: null, returnReason: null, isReturn: false, kind: "REGULAR" };
    await importFeedStatement(s.orgId, [t] as never, { actor: "scheduler", format: "PAYPAL", accountIban: PAYPAL_ACCOUNT_ID, from: `${YEAR}-02-01`, to: `${YEAR}-02-05`, includeDebits: false, entryCount: 1, skippedReasons: {}, raw: [1], balance: null, now: at("02-05") });
    const tx = await dbInternal.bankTransaction.findFirstOrThrow({ where: { orgId: s.orgId, endToEndId: "TX1001" } });
    expect(tx.status).toBe("MATCHED");
    const [a] = await active(tx.id);
    expect(a!.journalEntryId).toBeNull();
    await dbInternal.accountingSettings.update({ where: { orgId: s.orgId }, data: { enabled: true } });
    // Ohne Buchung der Zahlung wird noch nichts nachgeholt.
    expect((await s.link()).booked).toBe(0);
    for (const origin of ["INVOICE", "PAYMENT"] as const) {
      const ids = origin === "INVOICE" ? await dbInternal.invoice.findMany({ where: { orgId: s.orgId }, select: { id: true } }) : await dbInternal.payment.findMany({ where: { invoice: { orgId: s.orgId } }, select: { id: true } });
      for (const { id } of ids) await dbInternal.postingTask.upsert({ where: { orgId_origin_originId: { orgId: s.orgId, origin, originId: id } }, create: { orgId: s.orgId, origin, originId: id, createdBy: "test" }, update: {} });
    }
    await s.post();
    expect((await active(tx.id))[0]!.journalEntryId).not.toBeNull();
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(0);
  });

  it("lehnt Rechnung und Kategorie ab, solange nicht verbunden; Umbuchung geht; Hinweis nennt den Grund", async () => {
    const s = await setup({}, { account: false });
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const open = await mkPostingInvoice(s, at("02-02"), { netCents: 2_000 });
    const tx = await s.paypal({ remittance: open.number });
    await s.post();
    expect(await status(tx)).toBe("OPEN");
    expect((await recordedNotes(s.orgId, [tx], at("02-05"))).get(tx)).toMatchObject({ label: expect.stringContaining("Bestellung 1001"), text: expect.stringContaining("Geldkonto") });
    expect((await bankProposals(s.orgId, [tx])).size).toBe(0);
    const opts = { actor: "tester", createdBy: "user" as const, now: at("02-05") };
    await expect(confirmBankMatch(s.orgId, tx, { allocations: [{ invoiceId: open.id, amountCents: 2_380, applySkonto: false }], expectedAllocatedCents: 0 }, opts)).rejects.toThrow("schon eingetragen");
    await mkMoneyAccount(s.orgId, PAYPAL, PAYPAL_ACCOUNT_ID);
    const assign = (categoryKey: string) => assignBankTransaction(s.orgId, tx, { idempotencyKey: crypto.randomUUID(), expectedAllocatedCents: 0, assignments: [{ target: "CATEGORY", categoryKey, amountCents: 2_380 }] }, "tester", { createdBy: "user", now: at("02-05") });
    const income = await dbInternal.bookingCategory.findFirstOrThrow({ where: { orgId: s.orgId, direction: "INCOME", archived: false } });
    expect(failureCode(await assign(income.key).catch((e: unknown) => e))).toBe("ALREADY_RECORDED");
    await assign("UMBUCHUNG");
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(0);
  });

  it("solange der Shop die Zahlung erst noch einträgt, ist sie ebenfalls gesperrt", async () => {
    const s = await setup({ invoiceAction: "DRAFT" });
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const tx = await s.paypal();
    await s.post();
    expect((await recordedHits(s.orgId, [tx])).get(tx)?.state).toBe("PENDING");
    expect(await status(tx)).toBe("OPEN");
    await dbInternal.shopConnection.updateMany({ where: { orgId: s.orgId }, data: { recordPayments: false } });
    expect((await recordedHits(s.orgId, [tx])).size).toBe(0);
  });

  it("zurückgenommen wird per Storno, bleibt danach frei und wird nicht wieder verbunden", async () => {
    const s = await setup();
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const tx = await s.paypal();
    await s.post();
    const [a] = await active(tx);
    await undoBankAssignment(s.orgId, tx, { assignmentId: a!.id, reason: "Gehört zu etwas anderem", idempotencyKey: crypto.randomUUID() }, "tester", { now: at("02-06") });
    expect(await status(tx)).toBe("OPEN");
    expect(await accountBalance(s.orgId, PAYPAL)).toBe(0);
    expect(await payments(s.orgId)).toBe(1);
    await s.post(at("02-06"));
    expect(await status(tx)).toBe("OPEN");
    expect((await recordedHits(s.orgId, [tx])).size).toBe(0);
  });

  it("nach einer Erstattung zählt die Zahlung weiter als eingegangen", async () => {
    const s = await setup();
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    s.woo.orders = [order(1001, "02-03", { status: "refunded", modified: at("02-05").toISOString(), refunds: [{ id: 9, day: at("02-05").toISOString(), amount: "23.80", items: [{ id: 10_010, net: "20.00", tax: "3.80" }] }] })];
    await s.run(at("02-06"));
    const tx = await s.paypal();
    await s.post(at("02-06"));
    expect(await status(tx)).toBe("MATCHED");
    // Offen bleibt genau die Erstattung, die als Ausgang vom PayPal-Konto kommt.
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(-2_380);
  });

  it("andere Firma, anderes Konto und abgeschlossener Monat werden nicht verbunden", async () => {
    const s = await setup();
    s.woo.orders = [order(1001)];
    await s.run(at("02-04"));
    const other = await setup();
    const foreign = await other.paypal();
    const giro = await mkAccountingTx(s, { amountCents: 2_380, direction: "CRDT", accountIban: TEST_IBANS.A, endToEndId: "TX1001", day: `${YEAR}-02-03` });
    const march = await s.paypal();
    await runPostingTasks({ orgId: s.orgId, now: at("02-04") });
    expect((await recordedHits(s.orgId, [foreign, giro])).size).toBe(0);
    expect((await recordedHits(other.orgId, [foreign])).size).toBe(0);
    expect(await status(march)).toBe("MATCHED");
    await undoBankAssignment(s.orgId, march, { assignmentId: (await active(march))[0]!.id, reason: "Noch einmal ansehen", idempotencyKey: crypto.randomUUID() }, "tester", { now: at("02-06") });
    const again = await s.paypal({ endToEndId: "TX1001" });
    await closeMonth(s.orgId, YEAR, 2);
    await s.link(at("03-02"));
    expect(await status(again)).toBe("OPEN");
    expect((await recordedNotes(s.orgId, [again], at("03-02"))).get(again)?.text).toContain("abgeschlossen");
  });
});

describe("Zahlungsanbieter über PayPal", () => {
  it("verbindet über die Nummer, die der Anbieter für PayPal meldet", async () => {
    const s = await setup();
    const inv = await mkPostingInvoice(s, at("02-02"), { netCents: 2_000 });
    const payLink = await dbInternal.invoicePayLink.create({ data: { orgId: s.orgId, invoiceId: inv.id, tokenHash: crypto.randomUUID(), tokenEnc: "x", provider: "MOLLIE", createdBy: "test" } as never });
    const objectId = `tr_Recorded${n}x`;
    const attempt = await dbInternal.paymentProviderAttempt.create({ data: { orgId: s.orgId, payLinkId: payLink.id, provider: "MOLLIE", amountCents: 2_380, currency: "EUR", status: "OPEN", providerObjectId: objectId } });
    const state = { objectId, testMode: false, status: "PAID" as const, amountCents: 2_380, currency: "EUR", refundedCents: 0, chargedBackCents: 0, paidAt: at("02-03"), expiresAt: null, attemptId: attempt.id, paymentRef: objectId, paypalRef: "9AL35361CF606152E" };
    await reconcileAttempt(attempt.id, state, { createdBy: "webhook", actor: "test", now: at("02-03") });
    const tx = await s.paypal({ endToEndId: "9AL35361CF606152E" });
    expect((await recordedHits(s.orgId, [tx])).get(tx)).toMatchObject({ state: "READY", label: `Online-Zahlung, Rechnung ${inv.number}` });
    await s.post();
    const [a] = await active(tx);
    expect(a!.recordedKey).toMatch(/^payment:/);
    expect(await accountBalance(s.orgId, PAYPAL)).toBe(2_380);
    expect(await accountBalance(s.orgId, TRANSIT)).toBe(0);
    expect(await payments(s.orgId)).toBe(1);
  });
});
