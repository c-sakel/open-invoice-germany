import { describe, expect, it } from "vitest";
import { planOutgoingDocument, planOutgoingPayments, type DocInput } from "@/domain/accounting/posting/outgoing";
import { journalInvoiceEntry } from "@/domain/accounting/posting/journal-invoice";
import { journalPaymentEntries } from "@/domain/accounting/posting/tax-transfer";
import type { Taxation } from "@/domain/accounting/posting/journal-common";
import { berlinMidnight } from "@/lib/berlin-time";
import { toEurCents } from "@/domain/fx/convert";
import { ACC, asDraft, doc, expectValid, journalCtx, MemJournal, payment, skr03Accounts, T } from "../helpers/posting-journal";

// Testjahr 2425 (reine Funktionen, keine Datenbank).
const accounts = skr03Accounts();

function invoiceEntry(d: DocInput, taxation: Taxation, extra: Partial<Parameters<typeof journalInvoiceEntry>[0]> = {}) {
  return journalInvoiceEntry({ doc: d, plan: planOutgoingDocument(d, journalCtx()), taxation, accounts, ...extra });
}

function sumSide(lines: { side: string; amountCents: number }[], side: "D" | "C"): number {
  return lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountCents, 0);
}

describe.each<[Taxation]>([["SOLL"], ["IST"]])("Rechnungsbuchung (%s)", (taxation) => {
  const vat19 = taxation === "SOLL" ? ACC.vat19 : ACC.notDue19;
  const vat7 = taxation === "SOLL" ? ACC.vat7 : ACC.notDue7;
  const kz = (k: string): string | null => (taxation === "SOLL" ? k : null);

  it("19 %: Forderungen an Erlöse und Steuer, Kennzahl nur bei Soll", () => {
    const e = expectValid(asDraft(invoiceEntry(doc(), taxation)));
    expect(e.origin).toBe("INVOICE");
    expect(e.originId).toBe("inv1");
    expect(e.text).toBe("Rechnung RE-2425-1 Muster GmbH");
    expect(e.documentDate.getTime()).toBe(berlinMidnight(2425, 5, 10).getTime());
    expect(e.bookingDate.getTime()).toBe(e.documentDate.getTime());
    expect(e.lines).toMatchObject([
      { accountNumber: ACC.receivables, side: "D", amountCents: 119000, customerId: "cust1", taxCode: null, vatKz: null, settlesEntryId: null },
      { accountNumber: ACC.rev19, side: "C", amountCents: 100000, taxCode: "UST19", vatKz: null, vatBaseCents: null },
      { accountNumber: vat19, side: "C", amountCents: 19000, taxCode: "UST19", vatKz: kz("81"), vatBaseCents: taxation === "SOLL" ? 100000 : null },
    ]);
  });

  it("19/7 gemischt: je Gruppe eigene Zeilen, Summen centgenau", () => {
    const d = doc({
      breakdown: [
        { taxCategory: "S", taxRate: 19, netCents: 33333, taxCents: 6333 },
        { taxCategory: "S", taxRate: 7, netCents: 22222, taxCents: 1556 },
      ],
    });
    const e = expectValid(asDraft(invoiceEntry(d, taxation)));
    expect(e.totalCents).toBe(33333 + 6333 + 22222 + 1556);
    expect(e.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.vatKz, l.vatBaseCents])).toEqual([
      [ACC.receivables, "D", 39666, null, null],
      [ACC.rev19, "C", 33333, null, null],
      [vat19, "C", 6333, kz("81"), taxation === "SOLL" ? 33333 : null],
      [ACC.receivables, "D", 23778, null, null],
      [ACC.rev7, "C", 22222, null, null],
      [vat7, "C", 1556, kz("86"), taxation === "SOLL" ? 22222 : null],
    ]);
  });

  it("Storno ist das Spiegelbild: Summe beider Buchungen je Konto 0", () => {
    const j = new MemJournal();
    const original = doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }, { taxCategory: "S", taxRate: 7, netCents: 5000, taxCents: 350 }] });
    const invId = j.post(asDraft(invoiceEntry(original, taxation)));
    const storno = doc({
      id: "inv2",
      number: "GU-2425-1",
      type: "CREDIT_NOTE",
      isStorno: true,
      correctsType: "INVOICE",
      correctsNumber: "RE-2425-1",
      breakdown: original.breakdown.map((b) => ({ ...b, netCents: -b.netCents, taxCents: -b.taxCents })),
    });
    const draft = asDraft(invoiceEntry(storno, taxation, { corrected: { ledger: j.ledger(invId), beforeStart: false } }));
    j.post(draft);
    expect(draft.text).toBe("Storno GU-2425-1 Muster GmbH");
    for (const acc of [ACC.receivables, ACC.rev19, ACC.rev7, vat19, vat7]) expect(j.balance(acc)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
    expect(j.kzBase("86")).toBe(0);
    if (taxation === "SOLL") {
      expect(draft.lines.find((l) => l.accountNumber === ACC.vat19)).toMatchObject({ side: "D", vatKz: "81", vatBaseCents: -100000 });
      expect(draft.lines.every((l) => (l.settlesEntryId ?? null) === null)).toBe(true);
    } else {
      // Ist: die Gutschrift gleicht die Rechnungsbuchung aus (spätere Umbuchung erfasst nur den Rest).
      expect(draft.lines.every((l) => l.settlesEntryId === invId)).toBe(true);
      expect(j.kzLines()).toBe(0);
    }
  });

  it("Abschlag + Schlussrechnung mit Abzug: Anzahlungskonto ausgeglichen, Steuer = Steuer der Schlussrechnung", () => {
    const j = new MemJournal();
    const abschlag = doc({ id: "dp1", number: "RE-2425-2", type: "DOWNPAYMENT", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 30000, taxCents: 5700 }] });
    const dpEntry = asDraft(invoiceEntry(abschlag, taxation));
    expect(dpEntry.text).toBe("Abschlagsrechnung RE-2425-2 Muster GmbH");
    expect(dpEntry.lines[1]).toMatchObject({ accountNumber: ACC.dp19, side: "C", amountCents: 30000, taxCode: "UST19" });
    j.post(dpEntry);
    const schluss = doc({
      id: "fin1",
      number: "RE-2425-3",
      type: "FINAL",
      breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
      deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700 }],
    });
    const fin = asDraft(invoiceEntry(schluss, taxation));
    expect(fin.lines.slice(3)).toMatchObject([
      { accountNumber: ACC.dp19, side: "D", amountCents: 30000, taxCode: "UST19", vatKz: null },
      { accountNumber: vat19, side: "D", amountCents: 5700, taxCode: "UST19", vatKz: kz("81"), vatBaseCents: taxation === "SOLL" ? -30000 : null },
      { accountNumber: ACC.receivables, side: "C", amountCents: 35700, customerId: "cust1" },
    ]);
    j.post(fin);
    expect(j.balance(ACC.dp19)).toBe(0);
    expect(j.balance(vat19)).toBe(-19000);
    expect(j.balance(ACC.receivables)).toBe(119000);
    expect(j.kzBase("81")).toBe(taxation === "SOLL" ? 100000 : 0);
  });

  it("IG-Lieferung: Kennzahl 41 an der Erlöszeile, keine Steuerzeile (auch ohne/mit ungültiger USt-IdNr.)", () => {
    for (const buyerVatId of ["ATU12345678", null, "XX123"]) {
      const d = doc({ taxScheme: "IG_LIEFERUNG", buyerVatId, breakdown: [{ taxCategory: "K", taxRate: 0, netCents: 80000, taxCents: 0 }] });
      const e = expectValid(asDraft(invoiceEntry(d, taxation)));
      expect(e.lines).toMatchObject([
        { accountNumber: ACC.receivables, side: "D", amountCents: 80000 },
        { accountNumber: ACC.ig, side: "C", amountCents: 80000, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: 80000 },
      ]);
      expect(e.lines).toHaveLength(2);
    }
  });

  it("Fremdwährung: EUR-Werte aus dem Plan, Summen exakt", () => {
    const breakdown = [
      { taxCategory: "S", taxRate: 19, netCents: 33337, taxCents: 6334 },
      { taxCategory: "S", taxRate: 7, netCents: 10001, taxCents: 700 },
    ];
    const rate = 1_093_700;
    const netEur = toEurCents(43338, rate) + 1;
    const taxEur = toEurCents(7034, rate) - 1;
    const d = doc({ currency: "USD", fxRateMicros: rate, fxRateSource: "ECB", netTotalEurCents: netEur, taxTotalEurCents: taxEur, grossTotalCents: 50372, breakdown });
    const e = expectValid(asDraft(invoiceEntry(d, taxation)));
    const rev = e.lines.filter((l) => l.accountNumber === ACC.rev19 || l.accountNumber === ACC.rev7);
    const tax = e.lines.filter((l) => l.accountNumber === vat19 || l.accountNumber === vat7);
    expect(rev.reduce((s, l) => s + l.amountCents, 0)).toBe(netEur);
    expect(tax.reduce((s, l) => s + l.amountCents, 0)).toBe(taxEur);
    expect(sumSide(e.lines, "D")).toBe(netEur + taxEur);
  });

  it("Kleinunternehmer: keine Kennzahl, keine Steuerzeile", () => {
    const d = doc({ taxScheme: "KLEINUNTERNEHMER", breakdown: [{ taxCategory: "E", taxRate: 0, netCents: 25000, taxCents: 0 }] });
    const e = expectValid(asDraft(invoiceEntry(d, taxation)));
    expect(e.lines).toHaveLength(2);
    expect(e.lines[1]).toMatchObject({ accountNumber: ACC.ku, taxCode: "UST0_KU", vatKz: null, vatBaseCents: null });
  });

  it("Differenzbesteuerung blockiert (mit und ohne Konto)", () => {
    const d = doc({ taxScheme: "DIFFERENZ", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 }] });
    expect(invoiceEntry(d, taxation)).toMatchObject({ blocked: true, reasonCode: "DIFFERENZ" });
    const withMapping = journalInvoiceEntry({
      doc: d,
      plan: planOutgoingDocument(d, journalCtx({}, [{ kind: "REVENUE", key: "DIFFERENZ|S|19", account: ACC.diff, buKey: null }])),
      taxation,
      accounts,
    });
    expect(withMapping).toMatchObject({ blocked: true, reasonCode: "DIFFERENZ" });
  });

  it("16 % ohne Systemkonto blockiert", () => {
    const d = doc({ breakdown: [{ taxCategory: "S", taxRate: 16, netCents: 10000, taxCents: 1600 }] });
    expect(invoiceEntry(d, taxation)).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT" });
  });

  it("fehlendes Steuerkonto der Versteuerungsart blockiert", () => {
    const missing = taxation === "SOLL" ? { VAT_OUT_19: null } : { VAT_OUT_NOT_DUE_19: null };
    const r = journalInvoiceEntry({ doc: doc(), plan: planOutgoingDocument(doc(), journalCtx()), taxation, accounts: skr03Accounts(missing) });
    expect(r).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT" });
    // Das jeweils andere Konto wird nicht gebraucht.
    const other = taxation === "SOLL" ? { VAT_OUT_NOT_DUE_19: null } : { VAT_OUT_19: null };
    expect(journalInvoiceEntry({ doc: doc(), plan: planOutgoingDocument(doc(), journalCtx()), taxation, accounts: skr03Accounts(other) })).toHaveProperty("lines");
  });

  it("Kern MANUAL/ISSUES/EMPTY und nicht abbildbarer Steuerfall", () => {
    expect(invoiceEntry(doc({ type: "CORRECTION" }), taxation)).toEqual({ blocked: true, reasonCode: "MANUAL_REQUIRED", reasonText: "Korrekturrechnung von Hand buchen" });
    const issues = journalInvoiceEntry({ doc: doc(), plan: planOutgoingDocument(doc(), journalCtx({ debtorOf: () => null })), taxation, accounts });
    expect(issues).toMatchObject({ blocked: true, reasonCode: "MISSING_MAPPING" });
    const noMap = doc({ breakdown: [{ taxCategory: "S", taxRate: 7, netCents: 100, taxCents: 7 }] });
    const unmapped = journalInvoiceEntry({ doc: noMap, plan: planOutgoingDocument(noMap, { ...journalCtx(), mapping: { get: () => undefined } }), taxation, accounts });
    expect(unmapped).toMatchObject({ blocked: true, reasonCode: "MISSING_MAPPING" });
    expect(invoiceEntry(doc({ breakdown: [] }), taxation)).toEqual({ skipped: true, reasonCode: "EMPTY" });
    // REGULAR mit Kategorie Z: kein Steuerschlüssel -> Klärung.
    const zero = doc({ breakdown: [{ taxCategory: "Z", taxRate: 0, netCents: 1000, taxCents: 0 }] });
    expect(invoiceEntry(zero, taxation)).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
  });

  it("Abzug ohne Aufteilung in Netto/Steuer blockiert (nie raten)", () => {
    const d = doc({ type: "FINAL", deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 11900 }] });
    expect(invoiceEntry(d, taxation)).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
    const mismatch = doc({ type: "FINAL", deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 11900, netCents: 10000, taxCents: 1800 }] });
    expect(invoiceEntry(mismatch, taxation)).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
  });

  it("Berliner Tag des Belegdatums, langer Text gekürzt", () => {
    const d = doc({ issueDate: T("2425-12-31T23:30:00Z"), buyerName: "X".repeat(400) });
    const e = expectValid(asDraft(invoiceEntry(d, taxation)));
    expect(e.bookingDate.getTime()).toBe(berlinMidnight(2426, 1, 1).getTime());
    expect(e.text.length).toBe(200);
  });

  it("Betrag 0 entfällt (Steuer 0 bei kleinem Betrag)", () => {
    const d = doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 2, taxCents: 0 }] });
    const e = expectValid(asDraft(invoiceEntry(d, taxation)));
    expect(e.lines).toHaveLength(2);
    // Ohne Steuerzeile trägt die Erlöszeile die Bemessungsgrundlage (auch bei Ist: keine Umbuchung möglich).
    expect(e.lines[1]).toMatchObject({ vatKz: "81", vatBaseCents: 2 });
  });
});

describe("Gutschrift bei Ist-Versteuerung", () => {
  const credit = (correctsType = "INVOICE"): DocInput =>
    doc({
      id: "cn1",
      number: "GU-2425-9",
      type: "CREDIT_NOTE",
      correctsType,
      correctsNumber: "RE-2425-1",
      breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }],
    });

  it("nach umgebuchter Steuer blockiert (IST_CREDIT_AFTER_PAYMENT), bei Soll gebucht", () => {
    for (const taxation of ["SOLL", "IST"] as const) {
      const j = new MemJournal();
      const invId = j.post(asDraft(invoiceEntry(doc(), taxation)));
      const p = payment({ amountCents: 50000 });
      const [plan] = planOutgoingPayments([p], journalCtx());
      const r = journalPaymentEntries({ payment: p, plan, invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts });
      if (!("entries" in r)) throw new Error("nicht gebucht");
      for (const e of r.entries) j.post(e);
      const cn = invoiceEntry(credit(), taxation, { corrected: { ledger: j.ledger(invId), beforeStart: false } });
      if (taxation === "IST") expect(cn).toMatchObject({ blocked: true, reasonCode: "IST_CREDIT_AFTER_PAYMENT" });
      else expectValid(asDraft(cn));
    }
  });

  it("korrigierte Rechnung fehlt: DEPENDENCY bzw. vor Start PRE_START_INVOICE", () => {
    expect(invoiceEntry(credit(), "IST", { corrected: { ledger: null, beforeStart: false } })).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
    expect(invoiceEntry(credit(), "IST", { corrected: { ledger: null, beforeStart: true } })).toMatchObject({ blocked: true, reasonCode: "PRE_START_INVOICE" });
    // Soll bucht unabhängig von der korrigierten Rechnung.
    expectValid(asDraft(invoiceEntry(credit(), "SOLL", { corrected: { ledger: null, beforeStart: false } })));
    // Gutschrift ohne korrigierte Rechnung bucht auch bei Ist.
    expectValid(asDraft(invoiceEntry(credit(), "IST")));
  });
});
