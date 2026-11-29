import { describe, expect, it } from "vitest";
import { planOutgoingDocument, planOutgoingPayments, type DocInput, type PaymentInput } from "@/domain/accounting/posting/outgoing";
import { journalInvoiceEntry } from "@/domain/accounting/posting/journal-invoice";
import { journalPaymentEntry } from "@/domain/accounting/posting/journal-payment";
import type { Taxation } from "@/domain/accounting/posting/journal-common";
import { berlinMidnight } from "@/lib/berlin-time";
import { ACC, asDraft, doc, expectValid, journalCtx, MemJournal, payment, skr03Accounts } from "../helpers/posting-journal";

// Testjahr 2425 (reine Funktionen, keine Datenbank).
const accounts = skr03Accounts();

const mixed = doc({
  breakdown: [
    { taxCategory: "S", taxRate: 19, netCents: 33333, taxCents: 6333 },
    { taxCategory: "S", taxRate: 7, netCents: 22222, taxCents: 1556 },
  ],
});

function setup(d: DocInput, taxation: Taxation): { j: MemJournal; invId: string } {
  const j = new MemJournal();
  const invId = j.post(asDraft(journalInvoiceEntry({ doc: d, plan: planOutgoingDocument(d, journalCtx()), taxation, accounts })));
  return { j, invId };
}

/** Plan der i-ten Zahlung aus einem Lauf über alle Zahlungszeilen (Skonto wird gefaltet). */
function entryFor(rows: PaymentInput[], i: number, j: MemJournal | null, invId: string, beforeStart = false, accs = accounts) {
  const plans = planOutgoingPayments(rows, journalCtx());
  return journalPaymentEntry({ payment: rows[i], plan: plans[i], invoice: { ledger: j ? j.ledger(invId) : null, beforeStart }, accounts: accs });
}

describe.each<[Taxation]>([["SOLL"], ["IST"]])("Zahlungsbuchung (%s)", (taxation) => {
  const vat19 = taxation === "SOLL" ? ACC.vat19 : ACC.notDue19;
  const vat7 = taxation === "SOLL" ? ACC.vat7 : ACC.notDue7;

  it("Zahlung voll: Geldkonto an Forderungen, gleicht die Rechnungsbuchung aus", () => {
    const { j, invId } = setup(doc(), taxation);
    const e = expectValid(asDraft(entryFor([payment()], 0, j, invId)));
    expect(e.origin).toBe("PAYMENT");
    expect(e.originId).toBe("pay1");
    expect(e.text).toBe("Zahlung RE-2425-1 Muster GmbH");
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(2425, 6, 3).getTime());
    expect(e.lines).toMatchObject([
      { accountNumber: ACC.bank, side: "D", amountCents: 119000, settlesEntryId: invId, customerId: null },
      { accountNumber: ACC.receivables, side: "C", amountCents: 119000, settlesEntryId: invId, customerId: "cust1" },
    ]);
    j.post(asDraft(entryFor([payment()], 0, j, invId)));
    expect(j.balance(ACC.receivables)).toBe(0);
  });

  it("Skonto 2 % auf 19/7: Restverteilung deterministisch, Summen centgenau, Steuerkorrektur spiegelt die Rechnung", () => {
    const { j, invId } = setup(mixed, taxation);
    // Brutto 63.444 -> Skonto 1.269 (2 %), bezahlt 62.175.
    const rows = [payment({ amountCents: 62175 }), payment({ id: "sk1", amountCents: 1269, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    const e = expectValid(asDraft(entryFor(rows, 0, j, invId)));
    // allocateProportional(1269, [39666, 23778]) = [793, 476]; Steuer 793*6333/39666 = 126,6 -> 127; 476*1556/23778 = 31,1 -> 31.
    expect(e.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode, l.vatKz, l.vatBaseCents])).toEqual([
      [ACC.bank, "D", 62175, null, null, null],
      [ACC.receivables, "C", 62175, null, null, null],
      [ACC.skonto19, "D", 666, "UST19", null, null],
      [vat19, "D", 127, "UST19", taxation === "SOLL" ? "81" : null, taxation === "SOLL" ? -666 : null],
      [ACC.skonto7, "D", 445, "UST7", null, null],
      [vat7, "D", 31, "UST7", taxation === "SOLL" ? "86" : null, taxation === "SOLL" ? -445 : null],
      [ACC.receivables, "C", 1269, null, null, null],
    ]);
    expect(e.lines.every((l) => l.settlesEntryId === invId)).toBe(true);
    // Gleiche Eingabe -> gleiches Ergebnis.
    expect(asDraft(entryFor(rows, 0, j, invId))).toEqual(asDraft(entryFor(rows, 0, j, invId)));
    // Skontozeile selbst wird übergangen.
    expect(entryFor(rows, 1, j, invId)).toEqual({ skipped: true, reasonCode: "FOLDED_SKONTO" });
    j.post(asDraft(entryFor(rows, 0, j, invId)));
    expect(j.balance(ACC.receivables)).toBe(0);
    if (taxation === "SOLL") {
      expect(j.kzBase("81")).toBe(33333 - 666);
      expect(j.kzBase("86")).toBe(22222 - 445);
    }
  });

  it("Skonto auf steuerfreie IG-Lieferung: Skonti 0 % mit Kennzahl 41 und negativer Bemessungsgrundlage", () => {
    const ig = doc({ taxScheme: "IG_LIEFERUNG", buyerVatId: "ATU12345678", breakdown: [{ taxCategory: "K", taxRate: 0, netCents: 50000, taxCents: 0 }] });
    const { j, invId } = setup(ig, taxation);
    const rows = [payment({ amountCents: 49000 }), payment({ id: "sk1", amountCents: 1000, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    const e = expectValid(asDraft(entryFor(rows, 0, j, invId)));
    expect(e.lines.slice(2)).toMatchObject([
      { accountNumber: ACC.skonto0, side: "D", amountCents: 1000, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: -1000 },
      { accountNumber: ACC.receivables, side: "C", amountCents: 1000 },
    ]);
    j.post(e);
    expect(j.kzBase("41")).toBe(49000);
  });

  it("Skonto auf Schlussrechnung: Gewichte nach Abzug der Anzahlung", () => {
    const fin = doc({
      type: "FINAL",
      breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
      deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700 }],
    });
    const { j, invId } = setup(fin, taxation);
    const rows = [payment({ amountCents: 81690 }), payment({ id: "sk1", amountCents: 1610, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    const e = expectValid(asDraft(entryFor(rows, 0, j, invId)));
    // Gruppe 19 %: Brutto 83.300, Steuer 13.300 -> Skonto 1.610: Steuer 257, netto 1.353.
    expect(e.lines.slice(2, 4)).toMatchObject([
      { accountNumber: ACC.skonto19, amountCents: 1353 },
      { accountNumber: vat19, amountCents: 257 },
    ]);
  });

  it("Gegenbuchung voll (mit Skonto) ist das Spiegelbild der Zahlung", () => {
    const { j, invId } = setup(mixed, taxation);
    const pay = payment({ amountCents: 62175 });
    const sk = payment({ id: "sk1", amountCents: 1269, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" });
    const original = asDraft(entryFor([pay, sk], 0, j, invId));
    j.post(original);
    const rev = payment({ id: "rv1", kind: "REVERSAL", amountCents: -62175, reversesPaymentId: "pay1", reversedOriginal: pay, paidAt: new Date("2425-06-20T10:00:00Z") });
    const rvSk = payment({ id: "rv2", kind: "REVERSAL", amountCents: -1269, reversesPaymentId: "sk1", reversedOriginal: sk, isSkonto: false, method: "SKONTO", provider: null });
    const e = expectValid(asDraft(entryFor([rev, rvSk], 0, j, invId)));
    expect(e.text).toBe("Gegenbuchung Zahlung RE-2425-1 Muster GmbH");
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(2425, 6, 20).getTime());
    expect(e.lines).toHaveLength(original.lines.length);
    e.lines.forEach((l, i) => {
      const o = original.lines[i];
      expect(l.accountNumber).toBe(o.accountNumber);
      expect(l.amountCents).toBe(o.amountCents);
      expect(l.side).toBe(o.side === "D" ? "C" : "D");
      expect(l.vatBaseCents).toBe(o.vatBaseCents === null || o.vatBaseCents === undefined ? null : -o.vatBaseCents);
    });
    expect(entryFor([rev, rvSk], 1, j, invId)).toEqual({ skipped: true, reasonCode: "FOLDED_SKONTO" });
    j.post(e);
    for (const acc of [ACC.bank, ACC.skonto19, ACC.skonto7]) expect(j.balance(acc)).toBe(0);
    expect(j.balance(ACC.receivables)).toBe(63444);
  });

  it("Gegenbuchung teilweise", () => {
    const { j, invId } = setup(doc(), taxation);
    const pay = payment();
    j.post(asDraft(entryFor([pay], 0, j, invId)));
    const rev = payment({ id: "rv1", kind: "REVERSAL", amountCents: -20000, reversesPaymentId: "pay1", reversedOriginal: pay });
    const e = expectValid(asDraft(entryFor([rev], 0, j, invId)));
    expect(e.lines).toMatchObject([
      { accountNumber: ACC.bank, side: "C", amountCents: 20000, settlesEntryId: invId },
      { accountNumber: ACC.receivables, side: "D", amountCents: 20000, settlesEntryId: invId },
    ]);
  });

  it("Verrechnung mit Gutschrift übergangen, Rechnungsbuchung fehlt -> DEPENDENCY bzw. PRE_START_INVOICE", () => {
    const { j, invId } = setup(doc(), taxation);
    expect(entryFor([payment({ method: "CREDIT_NOTE", provider: null })], 0, j, invId)).toEqual({ skipped: true, reasonCode: "CREDIT_OFFSET" });
    expect(entryFor([payment()], 0, null, invId)).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
    expect(entryFor([payment()], 0, null, invId, true)).toMatchObject({ blocked: true, reasonCode: "PRE_START_INVOICE" });
  });
});

describe("Zahlung: Gründe aus dem Kern und fehlende Konten", () => {
  it("MANUAL, ISSUES, EMPTY", () => {
    const { j, invId } = setup(doc(), "SOLL");
    expect(entryFor([payment({ invoiceCurrency: "USD" })], 0, j, invId)).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
    const noBank = planOutgoingPayments([payment()], journalCtx({ bank: null }));
    expect(journalPaymentEntry({ payment: payment(), plan: noBank[0], invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts })).toMatchObject({
      blocked: true,
      reasonCode: "MISSING_MAPPING",
    });
    expect(entryFor([payment({ amountCents: 0 })], 0, j, invId)).toEqual({ skipped: true, reasonCode: "EMPTY" });
  });

  it("Skontokonto fehlt -> MISSING_TAX_ACCOUNT", () => {
    const { j, invId } = setup(doc(), "SOLL");
    const rows = [payment({ amountCents: 116620 }), payment({ id: "sk1", amountCents: 2380, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    expect(entryFor(rows, 0, j, invId, false, skr03Accounts({ SKONTO_GRANTED_19: null }))).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT" });
  });

  it("Skonto auf Rechnung mit negativer Steuergruppe -> MANUAL_REQUIRED", () => {
    const odd = doc({
      breakdown: [
        { taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 },
        { taxCategory: "S", taxRate: 7, netCents: -1000, taxCents: -70 },
      ],
    });
    const { j, invId } = setup(odd, "SOLL");
    const rows = [payment({ amountCents: 10000 }), payment({ id: "sk1", amountCents: 730, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    expect(entryFor(rows, 0, j, invId)).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
  });
});
