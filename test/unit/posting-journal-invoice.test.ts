import { describe, expect, it } from "vitest";
import { planOutgoingDocument, planOutgoingPayments, type DocInput } from "@/domain/accounting/posting/outgoing";
import { journalInvoiceEntries, journalInvoiceEntry } from "@/domain/accounting/posting/journal-invoice";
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
    // Beide Versteuerungsarten: die Gutschrift gleicht die Rechnungsbuchung aus (Skonto und Umbuchung erfassen nur den Rest).
    expect(draft.lines.every((l) => l.settlesEntryId === invId)).toBe(true);
    if (taxation === "SOLL") {
      expect(draft.lines.find((l) => l.accountNumber === ACC.vat19)).toMatchObject({ side: "D", vatKz: "81", vatBaseCents: -100000 });
    } else {
      expect(j.kzLines()).toBe(0);
    }
  });

  it("Rundungsbetrag: Forderung = Zahlbetrag, der Cent ohne Steuer auf seinem Konto; Zahlung und Storno gehen auf 0 auf", () => {
    const ctx = journalCtx({ rounding: { account: 2700, buKey: null } });
    const original = doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 839, taxCents: 159 }], roundingCents: 1 });
    const draft = asDraft(journalInvoiceEntry({ doc: original, plan: planOutgoingDocument(original, ctx), taxation, accounts }));
    expect(expectValid(draft).lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode, l.vatKz, l.vatBaseCents])).toEqual([
      [ACC.receivables, "D", 999, null, null, null],
      [ACC.rev19, "C", 839, "UST19", null, null],
      [vat19, "C", 159, "UST19", kz("81"), taxation === "SOLL" ? 839 : null],
      [2700, "C", 1, null, null, null],
    ]);

    const paid = new MemJournal();
    const invId = paid.post(draft);
    for (const [i, cents] of [500, 499].entries()) {
      const p = payment({ id: `pay${i + 1}`, amountCents: cents });
      const r = journalPaymentEntries({ payment: p, plan: planOutgoingPayments([p], ctx)[0], invoice: { ledger: paid.ledger(invId), beforeStart: false }, accounts });
      if (!("entries" in r)) throw new Error(JSON.stringify(r));
      for (const e of r.entries) paid.post(e);
    }
    expect(paid.balance(ACC.receivables)).toBe(0);
    expect(paid.balance(ACC.vat19)).toBe(-159);
    expect(paid.kzBase("81")).toBe(839);
    expect(paid.balance(2700)).toBe(-1);

    const cancelled = new MemJournal();
    const id = cancelled.post(draft);
    const storno = doc({ id: "inv2", number: "GU-2425-1", type: "CREDIT_NOTE", isStorno: true, correctsType: "INVOICE", correctsNumber: "RE-2425-1", roundingCents: -1, breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -839, taxCents: -159 }] });
    cancelled.post(asDraft(journalInvoiceEntry({ doc: storno, plan: planOutgoingDocument(storno, ctx), taxation, accounts, corrected: { ledger: cancelled.ledger(id), beforeStart: false } })));
    for (const acc of [ACC.receivables, ACC.rev19, vat19, 2700]) expect(cancelled.balance(acc)).toBe(0);
  });

  it("Rundungsbetrag -1 und zwei Steuersätze: der Cent steht in der ersten Forderung, das Konto im Soll", () => {
    const ctx = journalCtx({ rounding: { account: 2700, buKey: null } });
    const d = doc({ roundingCents: -1, breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 839, taxCents: 159 }, { taxCategory: "S", taxRate: 7, netCents: 934, taxCents: 65 }] });
    const e = expectValid(asDraft(journalInvoiceEntry({ doc: d, plan: planOutgoingDocument(d, ctx), taxation, accounts })));
    expect(e.lines.filter((l) => l.accountNumber === ACC.receivables).map((l) => l.amountCents)).toEqual([997, 999]);
    expect(e.lines.at(-1)).toMatchObject({ accountNumber: 2700, side: "D", amountCents: 1 });
  });

  it("Abschlag + Schlussrechnung mit Abzug (Abschlag unbezahlt): Anzahlungskonto ausgeglichen, Steuer = Steuer der Schlussrechnung", () => {
    const j = new MemJournal();
    const abschlag = doc({ id: "dp1", number: "RE-2425-2", type: "DOWNPAYMENT", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 30000, taxCents: 5700 }] });
    const dpEntry = asDraft(invoiceEntry(abschlag, taxation));
    expect(dpEntry.text).toBe("Abschlagsrechnung RE-2425-2 Muster GmbH");
    // Abschlag immer „nicht fällig“ ohne Kennzahl (Mindest-Istversteuerung, auch bei Soll).
    expect(dpEntry.lines.slice(1)).toMatchObject([
      { accountNumber: ACC.dp19, side: "C", amountCents: 30000, taxCode: "UST19", vatKz: null },
      { accountNumber: ACC.notDue19, side: "C", amountCents: 5700, taxCode: "UST19", vatKz: null, vatBaseCents: null },
    ]);
    const dpId = j.post(dpEntry);
    const schluss = doc({
      id: "fin1",
      number: "RE-2425-3",
      type: "FINAL",
      breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
      deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700, downpaymentInvoiceId: "dp1" }],
    });
    const r = journalInvoiceEntries({
      doc: schluss,
      plan: planOutgoingDocument(schluss, journalCtx()),
      taxation,
      accounts,
      downpayments: new Map([["dp1", { ledger: j.ledger(dpId), beforeStart: false }]]),
    });
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    const [fin, transfer] = r.entries;
    expect(fin.lines.slice(3)).toMatchObject([
      { accountNumber: ACC.dp19, side: "D", amountCents: 30000, taxCode: "UST19", vatKz: null },
      { accountNumber: vat19, side: "D", amountCents: 5700, taxCode: "UST19", vatKz: kz("81"), vatBaseCents: taxation === "SOLL" ? -30000 : null },
      { accountNumber: ACC.receivables, side: "C", amountCents: 35700, customerId: "cust1" },
    ]);
    if (taxation === "SOLL") {
      // Unbezahlter Abschlag: dessen Steuer wird mit der Schlussrechnung fällig (Umbuchung gleicht die Abschlagsbuchung aus).
      expect(r.entries).toHaveLength(2);
      expect(transfer).toMatchObject({ origin: "TAX_TRANSFER", originId: "fin1", bookingDate: fin.bookingDate });
      expect(transfer.lines).toMatchObject([
        { accountNumber: ACC.notDue19, side: "D", amountCents: 5700, taxCode: "UST19", settlesEntryId: dpId },
        { accountNumber: ACC.vat19, side: "C", amountCents: 5700, taxCode: "UST19", vatKz: "81", vatBaseCents: 30000, settlesEntryId: dpId },
      ]);
    } else {
      expect(r.entries).toHaveLength(1);
    }
    for (const e of r.entries) j.post(e);
    expect(j.balance(ACC.dp19)).toBe(0);
    expect(j.balance(vat19)).toBe(-19000);
    expect(j.balance(ACC.notDue19)).toBe(taxation === "SOLL" ? 0 : -19000);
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

  it("25,5 % ohne Systemkonto blockiert mit lesbarem Satz", () => {
    const d = doc({ breakdown: [{ taxCategory: "S", taxRate: 25.5, netCents: 1999, taxCents: 510 }] });
    expect(invoiceEntry(d, taxation)).toMatchObject({ blocked: true, reasonCode: "MISSING_MAPPING" });
    const plan = planOutgoingDocument(d, journalCtx({}, [{ kind: "REVENUE", key: "REGULAR|S|25.5", account: ACC.rev19, buKey: null }]));
    expect(journalInvoiceEntry({ doc: d, plan, taxation, accounts })).toMatchObject({ blocked: true, reasonCode: "MISSING_TAX_ACCOUNT", reasonText: "Für den Steuersatz 25,5 % gibt es kein Umsatzsteuerkonto, von Hand buchen" });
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

  it("korrigierte Rechnung fehlt: DEPENDENCY bzw. vor Start PRE_START_INVOICE (Ist) oder Soll-Buchung ohne Verweis", () => {
    expect(invoiceEntry(credit(), "IST", { corrected: { ledger: null, beforeStart: false } })).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
    expect(invoiceEntry(credit(), "IST", { corrected: { ledger: null, beforeStart: true } })).toMatchObject({ blocked: true, reasonCode: "PRE_START_INVOICE" });
    // Soll wartet ebenfalls auf die Rechnungsbuchung (Verweis und Steuerkonten kommen von dort).
    expect(invoiceEntry(credit(), "SOLL", { corrected: { ledger: null, beforeStart: false } })).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
    // Vor dem Beginn: Soll bucht fällig, ohne Verweis.
    const pre = expectValid(asDraft(invoiceEntry(credit(), "SOLL", { corrected: { ledger: null, beforeStart: true } })));
    expect(pre.lines.find((l) => l.accountNumber === ACC.vat19)).toMatchObject({ vatKz: "81", settlesEntryId: null });
    // Gutschrift ohne korrigierte Rechnung bucht auch bei Ist.
    expectValid(asDraft(invoiceEntry(credit(), "IST")));
  });
});

describe("Gutschrift folgt der Rechnungsbuchung", () => {
  const credit = doc({
    id: "cn1",
    number: "GU-2426-1",
    type: "CREDIT_NOTE",
    correctsType: "INVOICE",
    correctsNumber: "RE-2425-1",
    issueDate: T("2426-02-10T00:00:00Z"),
    breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }],
  });

  it("Ist-Rechnung (unbezahlt), Gutschrift im Soll-Jahr: mindert „nicht fällig“ ohne Kennzahl, Konto „nicht fällig“ danach ausgeglichen", () => {
    const j = new MemJournal();
    const invId = j.post(asDraft(invoiceEntry(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 }] }), "IST")));
    const cn = expectValid(asDraft(invoiceEntry(credit, "SOLL", { corrected: { ledger: j.ledger(invId), beforeStart: false } })));
    expect(cn.lines.find((l) => l.taxCode === "UST19" && l.accountNumber !== ACC.rev19)).toMatchObject({ accountNumber: ACC.notDue19, side: "D", vatKz: null });
    expect(cn.lines.every((l) => l.settlesEntryId === invId)).toBe(true);
    j.post(cn);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.kzLines()).toBe(0);
  });

  it("Soll-Rechnung, Gutschrift im Ist-Jahr: mindert die gemeldete Umsatzsteuer mit negativer Kennzahl", () => {
    const j = new MemJournal();
    const invId = j.post(asDraft(invoiceEntry(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 10000, taxCents: 1900 }] }), "SOLL")));
    const cn = expectValid(asDraft(invoiceEntry(credit, "IST", { corrected: { ledger: j.ledger(invId), beforeStart: false } })));
    expect(cn.lines.find((l) => l.accountNumber === ACC.vat19)).toMatchObject({ side: "D", amountCents: 1900, vatKz: "81", vatBaseCents: -10000, settlesEntryId: invId });
    j.post(cn);
    expect(j.balance(ACC.vat19)).toBe(0);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
  });

  it("Soll, gemischte Sätze, Teilgutschrift über den ganzen 19-%-Teil, Skonto: Skonto mindert nur die 7-%-Gruppe", () => {
    const j = new MemJournal();
    const inv = doc({
      breakdown: [
        { taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 },
        { taxCategory: "S", taxRate: 7, netCents: 100000, taxCents: 7000 },
      ],
    });
    const invId = j.post(asDraft(invoiceEntry(inv, "SOLL")));
    const teil = doc({ id: "cn2", number: "GU-2425-2", type: "CREDIT_NOTE", correctsType: "INVOICE", correctsNumber: "RE-2425-1", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -100000, taxCents: -19000 }] });
    j.post(asDraft(invoiceEntry(teil, "SOLL", { corrected: { ledger: j.ledger(invId), beforeStart: false } })));
    // Rest 107.000 brutto (7 %), 2 % Skonto = 2.140, bezahlt 104.860.
    const rows = [payment({ amountCents: 104860 }), payment({ id: "sk1", amountCents: 2140, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "pay1" })];
    const plans = planOutgoingPayments(rows, journalCtx());
    const r = journalPaymentEntries({ payment: rows[0], plan: plans[0], invoice: { ledger: j.ledger(invId), beforeStart: false }, accounts });
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    for (const e of r.entries) j.post(e);
    const pay = r.entries[0];
    expect(pay.lines.some((l) => l.accountNumber === ACC.skonto19 || l.accountNumber === ACC.vat19)).toBe(false);
    expect(pay.lines).toContainEqual(expect.objectContaining({ accountNumber: ACC.skonto7, side: "D", amountCents: 2000 }));
    expect(pay.lines).toContainEqual(expect.objectContaining({ accountNumber: ACC.vat7, side: "D", amountCents: 140, vatKz: "86", vatBaseCents: -2000 }));
    expect(j.balance(ACC.receivables)).toBe(0);
    expect(j.kzBase("81")).toBe(0);
    expect(j.kzBase("86")).toBe(98000);
  });
});

describe("Abschlagsrechnung bei Soll-Versteuerung (Steuer entsteht mit der Zahlung)", () => {
  const abschlag = doc({ id: "dp1", number: "RE-2425-2", type: "DOWNPAYMENT", issueDate: T("2425-12-15T10:00:00Z"), breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 30000, taxCents: 5700 }] });
  const schluss = doc({
    id: "fin1",
    number: "RE-2426-3",
    type: "FINAL",
    issueDate: T("2426-03-10T10:00:00Z"),
    breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
    deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700, downpaymentInvoiceId: "dp1" }],
  });
  const dpPay = (id: string, amountCents: number, iso: string) => payment({ id, invoiceId: "dp1", invoiceNumber: "RE-2425-2", amountCents, paidAt: T(iso) });

  function payDp(j: MemJournal, dpId: string, p: ReturnType<typeof payment>) {
    const [plan] = planOutgoingPayments([p], journalCtx());
    const r = journalPaymentEntries({ payment: p, plan, invoice: { ledger: j.ledger(dpId), beforeStart: false }, accounts });
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    for (const e of r.entries) j.post(e);
    return r.entries;
  }
  function finalEntries(j: MemJournal, dpId: string | null, extra: Partial<Parameters<typeof journalInvoiceEntries>[0]> = {}) {
    return journalInvoiceEntries({
      doc: schluss,
      plan: planOutgoingDocument(schluss, journalCtx()),
      taxation: "SOLL",
      accounts,
      downpayments: new Map(dpId === null ? [] : [["dp1", { ledger: j.ledger(dpId), beforeStart: false }]]),
      ...extra,
    });
  }

  it("unbezahlt: keine Kennzahl 81; bezahlt: Kennzahl 81 im Zahlungsmonat über die Umbuchung", () => {
    const j = new MemJournal();
    const dpId = j.post(asDraft(invoiceEntry(abschlag, "SOLL")));
    expect(j.kzLines()).toBe(0);
    expect(j.balance(ACC.vat19)).toBe(0);
    const [, transfer] = payDp(j, dpId, dpPay("p1", 35700, "2426-01-20T09:00:00Z"));
    expect(transfer).toMatchObject({ origin: "TAX_TRANSFER", originId: "p1" });
    expect(transfer.bookingDate.getTime()).toBe(berlinMidnight(2426, 1, 20).getTime());
    expect(transfer.lines).toContainEqual(expect.objectContaining({ accountNumber: ACC.vat19, side: "C", amountCents: 5700, vatKz: "81", vatBaseCents: 30000 }));
    expect(j.kzBase("81")).toBe(30000);
    expect(j.balance(ACC.notDue19)).toBe(0);
  });

  it("Schlussrechnung nach bezahltem Abschlag: keine Umbuchung, Kennzahl 81 gesamt = Auftragswert", () => {
    const j = new MemJournal();
    const dpId = j.post(asDraft(invoiceEntry(abschlag, "SOLL")));
    payDp(j, dpId, dpPay("p1", 35700, "2426-01-20T09:00:00Z"));
    const r = finalEntries(j, dpId);
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    expect(r.entries).toHaveLength(1);
    for (const e of r.entries) j.post(e);
    expect(j.kzBase("81")).toBe(100000);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.dp19)).toBe(0);
  });

  it("Schlussrechnung nach halb bezahltem Abschlag: Rest wird fällig, spätere Restzahlung bucht nichts mehr um", () => {
    const j = new MemJournal();
    const dpId = j.post(asDraft(invoiceEntry(abschlag, "SOLL")));
    payDp(j, dpId, dpPay("p1", 17850, "2426-01-20T09:00:00Z"));
    expect(j.kzBase("81")).toBe(15000);
    const r = finalEntries(j, dpId);
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    expect(r.entries[1].lines).toMatchObject([
      { accountNumber: ACC.notDue19, side: "D", amountCents: 2850 },
      { accountNumber: ACC.vat19, side: "C", amountCents: 2850, vatKz: "81", vatBaseCents: 15000 },
    ]);
    for (const e of r.entries) j.post(e);
    expect(j.kzBase("81")).toBe(100000);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    const later = payDp(j, dpId, dpPay("p2", 17850, "2426-04-02T09:00:00Z"));
    expect(later).toHaveLength(1);
    expect(j.kzBase("81")).toBe(100000);
    expect(j.balance(ACC.vat19)).toBe(-19000);
    expect(j.balance(ACC.notDue19)).toBe(0);
  });

  it("Abschlag mit Skonto bezahlt: Schlussrechnung ohne Umbuchung, Steuer gesamt um die Skontosteuer gemindert", () => {
    const j = new MemJournal();
    const dpId = j.post(asDraft(invoiceEntry(abschlag, "SOLL")));
    const rows = [dpPay("p1", 34986, "2426-01-20T09:00:00Z"), payment({ id: "sk1", invoiceId: "dp1", invoiceNumber: "RE-2425-2", amountCents: 714, isSkonto: true, method: "SKONTO", provider: null, skontoForPaymentId: "p1", paidAt: T("2426-01-20T09:00:00Z") })];
    const plans = planOutgoingPayments(rows, journalCtx());
    const pr = journalPaymentEntries({ payment: rows[0], plan: plans[0], invoice: { ledger: j.ledger(dpId), beforeStart: false }, accounts });
    if (!("entries" in pr)) throw new Error(JSON.stringify(pr));
    for (const e of pr.entries) j.post(e);
    const r = finalEntries(j, dpId);
    if (!("entries" in r)) throw new Error(JSON.stringify(r));
    expect(r.entries).toHaveLength(1);
    for (const e of r.entries) j.post(e);
    expect(j.balance(ACC.vat19)).toBe(-(19000 - 114));
    expect(j.kzBase("81")).toBe(100000 - 600);
    expect(j.balance(ACC.notDue19)).toBe(0);
  });

  it("Abschlag nicht gebucht: DEPENDENCY; vor dem Beginn: keine Umbuchung; Abzug ohne Verweis: MANUAL_REQUIRED", () => {
    const j = new MemJournal();
    expect(finalEntries(j, null)).toMatchObject({ blocked: true, reasonCode: "DEPENDENCY" });
    const pre = finalEntries(j, null, { downpayments: new Map([["dp1", { ledger: null, beforeStart: true }]]) });
    expect(pre).toMatchObject({ entries: [expect.objectContaining({ origin: "INVOICE" })] });
    expect((pre as { entries: unknown[] }).entries).toHaveLength(1);
    const noRef = doc({ ...schluss, deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 35700, netCents: 30000, taxCents: 5700 }] });
    expect(journalInvoiceEntries({ doc: noRef, plan: planOutgoingDocument(noRef, journalCtx()), taxation: "SOLL", accounts })).toMatchObject({ blocked: true, reasonCode: "MANUAL_REQUIRED" });
    // Ist: keine Umbuchung mit der Schlussrechnung (jeder Abschlag bucht seine Steuer bei Zahlung um).
    expect(journalInvoiceEntries({ doc: noRef, plan: planOutgoingDocument(noRef, journalCtx()), taxation: "IST", accounts })).toMatchObject({ entries: [expect.anything()] });
  });

  it("Storno des Abschlags folgt der Abschlagsbuchung (nicht fällig, ausgleichend)", () => {
    const j = new MemJournal();
    const dpId = j.post(asDraft(invoiceEntry(abschlag, "SOLL")));
    const storno = doc({ id: "cn9", number: "GU-2425-9", type: "CREDIT_NOTE", isStorno: true, correctsType: "DOWNPAYMENT", correctsNumber: "RE-2425-2", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -30000, taxCents: -5700 }] });
    j.post(asDraft(invoiceEntry(storno, "SOLL", { corrected: { ledger: j.ledger(dpId), beforeStart: false } })));
    expect(j.balance(ACC.notDue19)).toBe(0);
    expect(j.balance(ACC.dp19)).toBe(0);
    expect(j.kzLines()).toBe(0);
  });
});
