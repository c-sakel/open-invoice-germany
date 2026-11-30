import { describe, expect, it } from "vitest";
import { planOutgoingDocument, planOutgoingPayments, type DocInput, type PaymentInput } from "@/domain/accounting/posting/outgoing";
import { journalInvoiceEntry } from "@/domain/accounting/posting/journal-invoice";
import { journalPaymentEntries } from "@/domain/accounting/posting/tax-transfer";
import { planIstCreditAfterTransfer } from "@/domain/accounting/posting/ist-credit";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { AccountingError } from "@/domain/accounting/errors";
import { ACC, asDraft, doc, expectValid, journalCtx, MemJournal, payment, skr03Accounts, T } from "../helpers/posting-journal";

// Testjahr 2443 (reine Funktionen, keine Datenbank). Annahme D8 (Überhang sofort gegen USt) mit Steuerberater zu bestätigen.
const accounts = skr03Accounts();

function invoice(breakdown: DocInput["breakdown"] = [{ taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 }]): DocInput {
  return doc({ number: "RE-2443-1", issueDate: T("2443-05-10T00:00:00Z"), dueDate: T("2443-05-24T00:00:00Z"), breakdown });
}

function creditNote(breakdown: DocInput["breakdown"], id = "cn1"): DocInput {
  return doc({
    id,
    number: `GU-2443-${id}`,
    type: "CREDIT_NOTE",
    correctsType: "INVOICE",
    correctsNumber: "RE-2443-1",
    issueDate: T("2443-07-02T10:00:00Z"),
    breakdown,
  });
}

function setup(d: DocInput): { j: MemJournal; invId: string } {
  const j = new MemJournal();
  const invId = j.post(asDraft(journalInvoiceEntry({ doc: d, plan: planOutgoingDocument(d, journalCtx()), taxation: "IST", accounts })));
  return { j, invId };
}

function payAll(j: MemJournal, invId: string, amounts: number[]): void {
  const rows: PaymentInput[] = amounts.map((a, i) =>
    payment({ id: `p${i + 1}`, invoiceNumber: "RE-2443-1", amountCents: a, paidAt: T(`2443-06-${String(i + 1).padStart(2, "0")}T09:00:00Z`) }),
  );
  const plans = planOutgoingPayments(rows, journalCtx());
  rows.forEach((row, i) => {
    const r = journalPaymentEntries({ payment: row, plan: plans[i], invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts, priorReversals: [] });
    if (!("entries" in r)) throw new Error(`nicht gebucht: ${JSON.stringify(r)}`);
    for (const e of r.entries) j.post(e);
  });
}

function credit(j: MemJournal, invId: string, cn: DocInput): JournalEntryDraft {
  const r = planIstCreditAfterTransfer({ creditPlan: { doc: cn, plan: planOutgoingDocument(cn, journalCtx()) }, correctedLedger: j.ledger(invId), accounts });
  const d = asDraft(r);
  expectValid(d);
  j.post(d);
  return d;
}

function lines(d: JournalEntryDraft, accountNumber: number) {
  return d.lines.filter((l) => l.accountNumber === accountNumber);
}

describe("Ist-Gutschrift nach Umbuchung (D8)", () => {
  it("Rechnung 119, 59,50 bezahlt, Gutschrift 119: 9,50 gegen nicht fällig, 9,50 gegen USt mit Basis −50", () => {
    const { j, invId } = setup(invoice());
    payAll(j, invId, [5950]);
    expect(j.balance(ACC.notDue19)).toBe(-950);
    expect(j.balance(ACC.vat19)).toBe(-950);
    expect(j.kzBase("81")).toBe(5000);

    const d = credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]));
    expect(d.origin).toBe("INVOICE");
    expect(d.originId).toBe("cn1");
    expect(lines(d, ACC.notDue19)).toEqual([expect.objectContaining({ side: "D", amountCents: 950, taxCode: "UST19" })]);
    expect(lines(d, ACC.notDue19)[0].vatKz ?? null).toBeNull();
    expect(lines(d, ACC.vat19)).toEqual([expect.objectContaining({ side: "D", amountCents: 950, taxCode: "UST19", vatKz: "81", vatBaseCents: -5000 })]);
    expect(lines(d, ACC.rev19)).toEqual([expect.objectContaining({ side: "D", amountCents: 10000 })]);
    expect(lines(d, ACC.receivables)).toEqual([expect.objectContaining({ side: "C", amountCents: 11900 })]);
    expect(d.lines.every((l) => l.settlesEntryId === invId)).toBe(true);

    // Summen je Steuerkonto über Rechnung + Zahlung + Gutschrift = 0, Kz-Basis 0.
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
  });

  it("Rechnung voll bezahlt: gesamte Steuer gegen USt mit Basis −100", () => {
    const { j, invId } = setup(invoice());
    payAll(j, invId, [11900]);
    const d = credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]));
    expect(lines(d, ACC.notDue19)).toHaveLength(0);
    expect(lines(d, ACC.vat19)).toEqual([expect.objectContaining({ side: "D", amountCents: 1900, vatKz: "81", vatBaseCents: -10000 })]);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
  });

  it("Teilgutschrift bis zum unbezahlten Teil: alles gegen nicht fällig, keine Kennzahl", () => {
    const { j, invId } = setup(invoice());
    payAll(j, invId, [5950]);
    const d = credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -4000, taxCents: -760 }]));
    expect(lines(d, ACC.notDue19)).toEqual([expect.objectContaining({ side: "D", amountCents: 760 })]);
    expect(lines(d, ACC.vat19)).toHaveLength(0);
    expect(j.balance(ACC.notDue19)).toBe(-190);
    expect(j.kzBase("81")).toBe(5000);
  });

  it("Teilgutschrift über den unbezahlten Teil hinaus: Überhang mit anteiliger Basis (kaufmännisch gerundet)", () => {
    const { j, invId } = setup(invoice());
    payAll(j, invId, [5950]);
    // Gutschrift 89,25: Steuer 14,25, davon 9,50 gegen nicht fällig, 4,75 gegen USt; Basis = 75,00 * 4,75 / 14,25 = 25,00.
    const d = credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -7500, taxCents: -1425 }]));
    expect(lines(d, ACC.notDue19)).toEqual([expect.objectContaining({ amountCents: 950 })]);
    expect(lines(d, ACC.vat19)).toEqual([expect.objectContaining({ side: "D", amountCents: 475, vatKz: "81", vatBaseCents: -2500 })]);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(-475);
    expect(j.kzBase("81")).toBe(2500);
  });

  it("19/7 gemischt, teilweise bezahlt: je Satz getrennt, Summen je Konto 0", () => {
    const { j, invId } = setup(
      invoice([
        { taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 },
        { taxCategory: "S", taxRate: 7, netCents: 5000, taxCents: 350 },
      ]),
    );
    payAll(j, invId, [7000]);
    credit(
      j,
      invId,
      creditNote([
        { taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 },
        { taxCategory: "S", taxRate: 7, netCents: -5000, taxCents: -350 },
      ]),
    );
    for (const n of [ACC.notDue19, ACC.notDue7, ACC.vat19, ACC.vat7]) expect(j.balance(n)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
    expect(j.kzBase("86")).toBe(0);
  });

  it("ohne Umbuchung (nichts bezahlt): wie die normale Ist-Gutschrift, alles gegen nicht fällig", () => {
    const { j, invId } = setup(invoice());
    const d = credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]));
    expect(lines(d, ACC.vat19)).toHaveLength(0);
    expect(lines(d, ACC.notDue19)).toEqual([expect.objectContaining({ amountCents: 1900 })]);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.kzLines()).toBe(0);
  });

  it("Gutschrift übersteigt die gebuchte Steuer (nach Skonto) -> MANUAL_REQUIRED", () => {
    const { j, invId } = setup(invoice());
    const rows: PaymentInput[] = [
      payment({ id: "p1", invoiceNumber: "RE-2443-1", amountCents: 11662, paidAt: T("2443-06-01T09:00:00Z") }),
      payment({ id: "s1", invoiceNumber: "RE-2443-1", amountCents: 238, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "p1", paidAt: T("2443-06-01T09:00:00Z") }),
    ];
    const plans = planOutgoingPayments(rows, journalCtx());
    const r = journalPaymentEntries({ payment: rows[0], plan: plans[0], invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts, priorReversals: [] });
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    for (const e of r.entries) j.post(e);
    // Skonto 2,38 brutto mindert die Steuer um 0,38: umgebucht 19,00 − 0,38 = 18,62, nicht fällig 0.
    expect(j.balance(ACC.vat19)).toBe(-1862);
    expect(j.balance(ACC.notDue19)).toBe(0);
    const cn = creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]);
    expect(planIstCreditAfterTransfer({ creditPlan: { doc: cn, plan: planOutgoingDocument(cn, journalCtx()) }, correctedLedger: j.ledger(invId), accounts })).toMatchObject({
      blocked: true,
      reasonCode: "MANUAL_REQUIRED",
      reasonText: expect.stringContaining("vereinnahmten Entgelt"),
    });
  });

  it("fehlendes Umsatzsteuerkonto bei Überhang -> MISSING_TAX_ACCOUNT", () => {
    const { j, invId } = setup(invoice());
    payAll(j, invId, [11900]);
    const cn = creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]);
    expect(
      planIstCreditAfterTransfer({ creditPlan: { doc: cn, plan: planOutgoingDocument(cn, journalCtx()) }, correctedLedger: j.ledger(invId), accounts: skr03Accounts({ VAT_OUT_19: null }) }),
    ).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT" });
  });

  it("nur für Gutschriften", () => {
    const { j, invId } = setup(invoice());
    const other = invoice();
    expect(() => planIstCreditAfterTransfer({ creditPlan: { doc: other, plan: planOutgoingDocument(other, journalCtx()) }, correctedLedger: j.ledger(invId), accounts })).toThrow(
      AccountingError,
    );
  });

  it("Soll-Rechnung (Wechsel zum Jahresbeginn), Gutschrift bei Ist: Minderung der USt mit Kennzahl", () => {
    const j = new MemJournal();
    const inv = invoice();
    const invId = j.post(asDraft(journalInvoiceEntry({ doc: inv, plan: planOutgoingDocument(inv, journalCtx()), taxation: "SOLL", accounts })));
    credit(j, invId, creditNote([{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }]));
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
  });
});

/** Deterministischer Zufall (LCG), damit der Property-Test reproduzierbar bleibt. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("Ist-Gutschrift: Invarianten über zufällige Zahlungsfolgen", () => {
  it("volle Gutschrift: Steuerkonten und Kz-Basis je Satz exakt 0; Teilgutschrift: Steuer = Rechnung − Gutschrift", () => {
    const rnd = rng(2443);
    let overhang = 0;
    let split = 0;
    for (let run = 0; run < 300; run++) {
      const mixed = rnd() < 0.5;
      const net19 = 1 + Math.floor(rnd() * 200000);
      const tax19 = Math.round((net19 * 19) / 100);
      const net7 = mixed ? 1 + Math.floor(rnd() * 80000) : 0;
      const tax7 = Math.round((net7 * 7) / 100);
      const breakdown: DocInput["breakdown"] = [{ taxCategory: "S", taxRate: 19, netCents: net19, taxCents: tax19 }];
      if (mixed) breakdown.push({ taxCategory: "S", taxRate: 7, netCents: net7, taxCents: tax7 });
      const gross = net19 + tax19 + net7 + tax7;

      const { j, invId } = setup(invoice(breakdown));
      const amounts: number[] = [];
      let left = Math.floor(rnd() * (gross + 1));
      const parts = 1 + Math.floor(rnd() * 3);
      for (let i = 0; i < parts && left > 0; i++) {
        const a = i === parts - 1 ? left : 1 + Math.floor(rnd() * left);
        amounts.push(a);
        left -= a;
      }
      if (amounts.length > 0) payAll(j, invId, amounts);

      const full = rnd() < 0.5;
      const f = full ? 1 : rnd();
      const cn19net = full ? net19 : Math.floor(net19 * f);
      const cn19tax = full ? tax19 : Math.floor(tax19 * f);
      const cnBreakdown: DocInput["breakdown"] = [{ taxCategory: "S", taxRate: 19, netCents: -cn19net, taxCents: -cn19tax }];
      let cn7net = 0;
      let cn7tax = 0;
      if (mixed) {
        cn7net = full ? net7 : Math.floor(net7 * f);
        cn7tax = full ? tax7 : Math.floor(tax7 * f);
        cnBreakdown.push({ taxCategory: "S", taxRate: 7, netCents: -cn7net, taxCents: -cn7tax });
      }
      if (cn19net + cn19tax + cn7net + cn7tax === 0) continue;
      const cn = creditNote(cnBreakdown, `cn${run}`);
      const r = planIstCreditAfterTransfer({ creditPlan: { doc: cn, plan: planOutgoingDocument(cn, journalCtx()) }, correctedLedger: j.ledger(invId), accounts });
      const d = asDraft(r);
      j.post(d);
      expect(d.lines.every((l) => l.settlesEntryId === invId)).toBe(true);
      const due = d.lines.some((l) => l.accountNumber === ACC.vat19 || l.accountNumber === ACC.vat7);
      const notDue = d.lines.some((l) => l.accountNumber === ACC.notDue19 || l.accountNumber === ACC.notDue7);
      if (due) overhang++;
      if (due && notDue) split++;

      const tax = (notDue: number, vat: number) => 0 - (j.balance(notDue) + j.balance(vat));
      expect(tax(ACC.notDue19, ACC.vat19)).toBe(tax19 - cn19tax);
      expect(tax(ACC.notDue7, ACC.vat7)).toBe(tax7 - cn7tax);
      for (const n of [ACC.notDue19, ACC.notDue7, ACC.vat19, ACC.vat7]) expect(j.balance(n)).toBeLessThanOrEqual(0);
      expect(j.kzBase("81")).toBeGreaterThanOrEqual(0);
      expect(j.kzBase("86")).toBeGreaterThanOrEqual(0);
      if (full) {
        for (const n of [ACC.notDue19, ACC.notDue7, ACC.vat19, ACC.vat7]) expect(j.balance(n)).toBe(0);
        expect(j.kzBase("81")).toBe(0);
        expect(j.kzBase("86")).toBe(0);
      }
    }
    // Die Zufallsfolgen decken Überhang und Aufteilung (nicht fällig + fällig) tatsächlich ab.
    expect(overhang).toBeGreaterThan(100);
    expect(split).toBeGreaterThan(50);
  });
});
