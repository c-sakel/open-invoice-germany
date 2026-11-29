import { describe, expect, it } from "vitest";
import { planOutgoingDocument, planOutgoingPayments, type DocInput, type PaymentInput } from "@/domain/accounting/posting/outgoing";
import { journalInvoiceEntry } from "@/domain/accounting/posting/journal-invoice";
import { journalPaymentEntries, journalTaxTransfer } from "@/domain/accounting/posting/tax-transfer";
import { journalPaymentEntry } from "@/domain/accounting/posting/journal-payment";
import type { SystemAccounts, Taxation } from "@/domain/accounting/posting/journal-common";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { ACC, asDraft, doc, expectValid, journalCtx, MemJournal, payment, skr03Accounts } from "../helpers/posting-journal";

// Testjahr 2425 (reine Funktionen, keine Datenbank).
const accounts = skr03Accounts();

function setup(d: DocInput, taxation: Taxation = "IST"): { j: MemJournal; invId: string } {
  const j = new MemJournal();
  const invId = j.post(asDraft(journalInvoiceEntry({ doc: d, plan: planOutgoingDocument(d, journalCtx()), taxation, accounts })));
  return { j, invId };
}

/** Bucht die i-te Zahlungszeile (Plan aus allen Zeilen) samt Umbuchung; liefert die Entwürfe. */
function pay(
  j: MemJournal,
  invId: string,
  rows: PaymentInput[],
  i = 0,
  priorReversals?: { paymentId: string; cents: number }[],
  accs: SystemAccounts = accounts,
): JournalEntryDraft[] {
  const plans = planOutgoingPayments(rows, journalCtx());
  const r = journalPaymentEntries({ payment: rows[i], plan: plans[i], invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts: accs, priorReversals });
  if (!("entries" in r)) throw new Error(`nicht gebucht: ${JSON.stringify(r)}`);
  for (const e of r.entries) {
    expectValid(e);
    j.post(e);
  }
  return r.entries;
}

function transferOf(entries: JournalEntryDraft[]): JournalEntryDraft {
  const t = entries.find((e) => e.origin === "TAX_TRANSFER");
  if (!t) throw new Error("keine Umbuchung");
  return t;
}

function taxMoved(t: JournalEntryDraft, vatOut: number): number {
  return t.lines.filter((l) => l.accountNumber === vatOut).reduce((s, l) => s + (l.side === "C" ? l.amountCents : -l.amountCents), 0);
}

describe("Umbuchung bei Soll", () => {
  it("keine Umbuchung, nur die Zahlungsbuchung", () => {
    const { j, invId } = setup(doc(), "SOLL");
    const entries = pay(j, invId, [payment()]);
    expect(entries.map((e) => e.origin)).toEqual(["PAYMENT"]);
  });
});

describe("Umbuchung bei Ist", () => {
  it("Zahlung voll: gesamte Steuer mit Kennzahl, nicht fällig danach 0", () => {
    const { j, invId } = setup(doc());
    const t = transferOf(pay(j, invId, [payment()]));
    expect(t.originId).toBe("pay1");
    expect(t.text).toBe("Umbuchung USt RE-2425-1 Muster GmbH");
    expect(t.bookingDate.getTime()).toBe(asDraft(t).documentDate.getTime());
    expect(t.lines).toMatchObject([
      { accountNumber: ACC.notDue19, side: "D", amountCents: 19000, taxCode: "UST19", settlesEntryId: invId },
      { accountNumber: ACC.vat19, side: "C", amountCents: 19000, taxCode: "UST19", vatKz: "81", vatBaseCents: 100000, settlesEntryId: invId },
    ]);
    expect(t.lines[0].vatKz ?? null).toBeNull();
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(100000);
  });

  it("drei Teilzahlungen: Summe der Umbuchungen = Steuer der Rechnung, letzte erhält den Rest", () => {
    const { j, invId } = setup(doc());
    const t1 = transferOf(pay(j, invId, [payment({ id: "p1", amountCents: 40000 })]));
    const t2 = transferOf(pay(j, invId, [payment({ id: "p2", amountCents: 40000 })]));
    const t3 = transferOf(pay(j, invId, [payment({ id: "p3", amountCents: 39000 })]));
    // 40.000 * 19.000 / 119.000 = 6.386,55 -> 6.387; Rest 19.000 - 12.774 = 6.226.
    expect([taxMoved(t1, ACC.vat19), taxMoved(t2, ACC.vat19), taxMoved(t3, ACC.vat19)]).toEqual([6387, 6387, 6226]);
    expect(t1.lines[1].vatBaseCents).toBe(33613);
    expect(t3.lines[1].vatBaseCents).toBe(100000 - 2 * 33613);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(100000);
    expect(j.balance(ACC.receivables)).toBe(0);
  });

  it("Kleinstzahlungen: Umbuchung höchstens der Rest", () => {
    const { j, invId } = setup(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100, taxCents: 19 }] }));
    // Je 11 Cent: 11 * 19 / 119 = 1,76 -> 2 Cent Steuer; nach 9 Zahlungen bleibt 1 Cent, die zehnte wird darauf gekappt.
    for (let i = 0; i < 10; i++) pay(j, invId, [payment({ id: `p${i}`, amountCents: 11 })]);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.receivables)).toBe(9);
    pay(j, invId, [payment({ id: "pz", amountCents: 9 })]);
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-19);
  });

  it("19/7 gemischt in Teilzahlungen: je Satz exakt", () => {
    const d = doc({
      breakdown: [
        { taxCategory: "S", taxRate: 19, netCents: 33333, taxCents: 6333 },
        { taxCategory: "S", taxRate: 7, netCents: 22222, taxCents: 1556 },
      ],
    });
    const { j, invId } = setup(d);
    for (const [id, cents] of [["p1", 10001], ["p2", 20002], ["p3", 33441]] as const) pay(j, invId, [payment({ id, amountCents: cents })]);
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.notDue7)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-6333);
    expect(j.balance(ACC.vat7)).toBe(-1556);
    expect(j.kzBase("81")).toBe(33333);
    expect(j.kzBase("86")).toBe(22222);
  });

  it("Skonto 2 % auf 19/7: Steuerkorrektur auf nicht fällig, Rest umgebucht, Bemessungsgrundlage um Skonto gemindert", () => {
    const d = doc({
      breakdown: [
        { taxCategory: "S", taxRate: 19, netCents: 33333, taxCents: 6333 },
        { taxCategory: "S", taxRate: 7, netCents: 22222, taxCents: 1556 },
      ],
    });
    const { j, invId } = setup(d);
    const rows = [payment({ amountCents: 62175 }), payment({ id: "sk1", amountCents: 1269, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    const t = transferOf(pay(j, invId, rows));
    expect(taxMoved(t, ACC.vat19)).toBe(6333 - 127);
    expect(taxMoved(t, ACC.vat7)).toBe(1556 - 31);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.notDue7)).toBe(0);
    expect(j.kzBase("81")).toBe(33333 - 666);
    expect(j.kzBase("86")).toBe(22222 - 445);
  });

  it("Gegenbuchung voll: exakt die Umbuchung der Originalzahlung zurück", () => {
    const { j, invId } = setup(doc());
    const p1 = payment({ id: "p1", amountCents: 40000 });
    const original = transferOf(pay(j, invId, [p1]));
    const rev = payment({ id: "rv1", kind: "REVERSAL", amountCents: -40000, reversesPaymentId: "p1", reversedOriginal: p1 });
    const back = transferOf(pay(j, invId, [rev]));
    expect(back.text).toBe("Rückumbuchung USt RE-2425-1 Muster GmbH");
    expect(back.lines).toMatchObject([
      { accountNumber: ACC.vat19, side: "D", amountCents: 6387, vatKz: "81", vatBaseCents: -33613 },
      { accountNumber: ACC.notDue19, side: "C", amountCents: 6387 },
    ]);
    expect(taxMoved(back, ACC.vat19)).toBe(-taxMoved(original, ACC.vat19));
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(0);
  });

  it("Gegenbuchung teilweise: Rückumbuchung höchstens die Originalumbuchung, zweite Teil-Gegenbuchung schließt exakt", () => {
    const { j, invId } = setup(doc());
    const p1 = payment({ id: "p1", amountCents: 40000 });
    const original = taxMoved(transferOf(pay(j, invId, [p1])), ACC.vat19);
    expect(original).toBe(6387);
    const r1 = payment({ id: "rv1", kind: "REVERSAL", amountCents: -20000, reversesPaymentId: "p1", reversedOriginal: p1 });
    // 20.000 * 19.000 / 119.000 = 3.193,28 -> 3.193 (anteilig, unter der Originalumbuchung).
    const back1 = -taxMoved(transferOf(pay(j, invId, [r1])), ACC.vat19);
    expect(back1).toBe(3193);
    // Die zweite Hälfte hebt die Zahlung vollständig auf: exakt der verbleibende Rest (3.194, anteilig wären es 3.193).
    const r2 = payment({ id: "rv2", kind: "REVERSAL", amountCents: -20000, reversesPaymentId: "p1", reversedOriginal: p1 });
    const back2 = -taxMoved(transferOf(pay(j, invId, [r2], 0, [{ paymentId: "rv1", cents: 20000 }])), ACC.vat19);
    expect(back2).toBe(3194);
    expect(back1 + back2).toBe(original);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(-19000);
  });

  it("Zahlung mit Skonto, volle Gegenbuchung, erneute Zahlung: Steuer und Bemessungsgrundlage exakt", () => {
    const { j, invId } = setup(doc());
    const p1 = payment({ id: "p1", amountCents: 116620 });
    const sk = payment({ id: "sk1", amountCents: 2380, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "p1" });
    pay(j, invId, [p1, sk]);
    expect(j.balance(ACC.vat19)).toBe(-(19000 - 380));
    const rv = payment({ id: "rv1", kind: "REVERSAL", amountCents: -116620, reversesPaymentId: "p1", reversedOriginal: p1 });
    const rvSk = payment({ id: "rv2", kind: "REVERSAL", amountCents: -2380, reversesPaymentId: "sk1", reversedOriginal: sk, method: "SKONTO", provider: null });
    pay(j, invId, [rv, rvSk]);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(0);
    pay(j, invId, [payment({ id: "p2", amountCents: 119000 })]);
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(100000);
    for (const acc of [ACC.bank, ACC.skonto19]) expect(j.balance(acc)).toBe(acc === ACC.bank ? 119000 : 0);
  });

  it("Gegenbuchung vor gebuchter Originalzahlung -> DEPENDENCY", () => {
    const { j, invId } = setup(doc());
    const p1 = payment({ id: "p1", amountCents: 40000 });
    const rev = payment({ id: "rv1", kind: "REVERSAL", amountCents: -40000, reversesPaymentId: "p1", reversedOriginal: p1 });
    const [plan] = planOutgoingPayments([rev], journalCtx());
    const r = journalPaymentEntries({ payment: rev, plan, invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts });
    expect(r).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
  });

  it("fehlendes Umsatzsteuerkonto blockiert die Zahlung samt Umbuchung", () => {
    const { j, invId } = setup(doc());
    const [plan] = planOutgoingPayments([payment()], journalCtx());
    const r = journalPaymentEntries({ payment: payment(), plan, invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts: skr03Accounts({ VAT_OUT_19: null }) });
    expect(r).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT" });
  });

  it("Abschlag + Schlussrechnung: Steuer gesamt = Steuer der Schlussrechnung, nicht fällig und Anzahlungskonto 0", () => {
    const j = new MemJournal();
    const abschlag = doc({ id: "dp1", number: "RE-2425-2", type: "DOWNPAYMENT", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 30000, taxCents: 5700 }] });
    const dpId = j.post(asDraft(journalInvoiceEntry({ doc: abschlag, plan: planOutgoingDocument(abschlag, journalCtx()), taxation: "IST", accounts })));
    pay(j, dpId, [payment({ id: "p1", invoiceId: "dp1", amountCents: 35700 })]);
    const schluss = doc({
      id: "fin1",
      number: "RE-2425-3",
      type: "FINAL",
      deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700 }],
    });
    const finId = j.post(asDraft(journalInvoiceEntry({ doc: schluss, plan: planOutgoingDocument(schluss, journalCtx()), taxation: "IST", accounts })));
    pay(j, finId, [payment({ id: "p2", invoiceId: "fin1", amountCents: 83300 })]);
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.balance(ACC.dp19)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.kzBase("81")).toBe(100000);
  });

  it("Teilgutschrift verknüpft, Restzahlung bucht exakt den Rest um", () => {
    const { j, invId } = setup(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 33333, taxCents: 6333 }] }));
    const cn = doc({
      id: "cn1",
      number: "GU-2425-1",
      type: "CREDIT_NOTE",
      correctsType: "INVOICE",
      correctsNumber: "RE-2425-1",
      breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -11111, taxCents: -2111 }],
    });
    j.post(asDraft(journalInvoiceEntry({ doc: cn, plan: planOutgoingDocument(cn, journalCtx()), taxation: "IST", accounts, corrected: { ledger: j.ledger(invId), beforeStart: false } })));
    // Verrechnung der Gutschrift wird übergangen (die Gutschrift gleicht die Forderung bereits aus).
    const offset = payment({ id: "off1", amountCents: 13222, method: "CREDIT_NOTE", provider: null });
    const [offPlan] = planOutgoingPayments([offset], journalCtx());
    expect(journalPaymentEntries({ payment: offset, plan: offPlan, invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts })).toEqual({
      skipped: true,
      reasonCode: "CREDIT_OFFSET",
    });
    pay(j, invId, [payment({ id: "p1", amountCents: 39666 - 13222 })]);
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-(6333 - 2111));
    expect(j.kzBase("81")).toBe(33333 - 11111);
  });

  it("steuerfreie Rechnung: keine Umbuchung", () => {
    const ig = doc({ taxScheme: "IG_LIEFERUNG", buyerVatId: "ATU12345678", breakdown: [{ taxCategory: "K", taxRate: 0, netCents: 50000, taxCents: 0 }] });
    const { j, invId } = setup(ig);
    expect(pay(j, invId, [payment({ amountCents: 50000 })]).map((e) => e.origin)).toEqual(["PAYMENT"]);
  });

  it("nichts mehr umzubuchen -> null", () => {
    const { j, invId } = setup(doc());
    pay(j, invId, [payment()]);
    const extra = payment({ id: "p9", amountCents: 100 });
    const [plan] = planOutgoingPayments([extra], journalCtx());
    const input = { payment: extra, plan, invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts };
    const draft = asDraft(journalPaymentEntry(input));
    expect(journalTaxTransfer(input, draft)).toBeNull();
  });
});
