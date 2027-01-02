import { describe, expect, it } from "vitest";
import {
  mappingLookup,
  planOutgoingDocument,
  planOutgoingPayments,
  type DocInput,
  type OutgoingDocPlan,
  type OutgoingPaymentPlan,
  type PaymentInput,
  type PostingContext,
} from "@/domain/accounting/posting/outgoing";
import { moneyAccount } from "@/domain/accounting/posting/money";
import { toEurCents } from "@/domain/fx/convert";

// Testjahr 2424 (reine Funktionen, keine Datenbank).
const rows = [
  { kind: "REVENUE", key: "REGULAR|S|19", account: 8400, buKey: null },
  { kind: "REVENUE", key: "REGULAR|S|7", account: 8300, buKey: null },
  { kind: "REVENUE", key: "IG_LIEFERUNG|K|0", account: 8125, buKey: null },
  { kind: "REVENUE", key: "KLEINUNTERNEHMER|E|0", account: 8195, buKey: "0000" },
  { kind: "DOWNPAYMENT", key: "REGULAR|S|19", account: 1718, buKey: null },
  { kind: "MONEY", key: "PROVIDER:MOLLIE", account: 1360, buKey: null },
  { kind: "MONEY", key: "PROVIDER:STRIPE", account: 1361, buKey: null },
  { kind: "MONEY", key: "METHOD:CASH", account: 1000, buKey: null },
];

function ctx(over: Partial<PostingContext> = {}): PostingContext {
  return { mapping: mappingLookup(rows), bank: 1200, cash: 1000, debtorOf: () => 10001, ...over };
}

const D = (iso: string) => new Date(iso);

function doc(over: Partial<DocInput> = {}): DocInput {
  return {
    id: "d1",
    number: "RE-2424-1",
    type: "INVOICE",
    taxScheme: "REGULAR",
    currency: "EUR",
    issueDate: D("2424-05-10T00:00:00Z"),
    dueDate: D("2424-05-24T00:00:00Z"),
    customerId: "c1",
    buyerName: "Muster GmbH",
    buyerVatId: null,
    correctsType: null,
    correctsNumber: null,
    isStorno: false,
    breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
    netTotalEurCents: null,
    taxTotalEurCents: null,
    fxRateMicros: null,
    fxRateSource: null,
    deductions: [],
    archiveSha256: null,
    ...over,
  };
}

type DocBook = Extract<OutgoingDocPlan, { kind: "BOOK" }>;
type PayBook = Extract<OutgoingPaymentPlan, { kind: "BOOK" }>;

function book(p: OutgoingDocPlan): DocBook {
  if (p.kind !== "BOOK") throw new Error(`nicht BOOK: ${JSON.stringify(p)}`);
  // Netto + Steuer = Brutto je Gruppe, Summe der Gruppen = Belegbetrag in EUR.
  for (const g of p.groups) expect(g.netEur + g.taxEur).toBe(g.grossEur);
  expect(p.groups.reduce((s, g) => s + g.grossEur, 0)).toBe(p.totalEur);
  // Reiner Plan: keine Zellen, keine Maps, keine Datumsobjekte (JSON-Rundlauf verlustfrei).
  expect(p).not.toHaveProperty("cells");
  expect(p).not.toHaveProperty("lines");
  expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  return p;
}

function payBook(p: OutgoingPaymentPlan | undefined): PayBook {
  if (!p || p.kind !== "BOOK") throw new Error(`nicht BOOK: ${JSON.stringify(p)}`);
  expect(p).not.toHaveProperty("cells");
  expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  return p;
}

describe("planOutgoingDocument", () => {
  it("zwei Steuersaetze: je Gruppe Konto, Brutto, Netto, Steuer; Texte und Debitor", () => {
    const p = book(
      planOutgoingDocument(
        doc({
          breakdown: [
            { taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 },
            { taxCategory: "S", taxRate: 7, netCents: 50000, taxCents: 3500 },
          ],
        }),
        ctx(),
      ),
    );
    expect(p).toMatchObject({
      key: "doc:d1",
      month: "2424-05",
      debtor: 10001,
      taxScheme: "REGULAR",
      label: "Rechnung",
      bookingText: "Rechnung RE-2424-1 Muster GmbH",
      info: [
        ["Belegart", "Rechnung"],
        ["Belegnummer", "RE-2424-1"],
      ],
      ig: null,
      formulaName: false,
      totalEur: 172500,
      deductions: [],
    });
    expect(p.belegfeld2).toBeUndefined();
    expect(p.groups).toEqual([
      { taxCategory: "S", taxRate: 19, revenueKind: "REVENUE", account: 8400, buKey: null, grossEur: 119000, netEur: 100000, taxEur: 19000, grossDoc: 119000 },
      { taxCategory: "S", taxRate: 7, revenueKind: "REVENUE", account: 8300, buKey: null, grossEur: 53500, netEur: 50000, taxEur: 3500, grossDoc: 53500 },
    ]);
  });

  it("Storno: negative Gruppe, Bezug auf das Original, Archiv-Hash in der Beleginfo", () => {
    const p = book(
      planOutgoingDocument(
        doc({
          id: "d2",
          number: "GU-2424-1",
          type: "CREDIT_NOTE",
          isStorno: true,
          correctsType: "INVOICE",
          correctsNumber: "RE 2424 1",
          archiveSha256: "f".repeat(64),
          breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -100000, taxCents: -19000 }],
        }),
        ctx(),
      ),
    );
    expect(p.label).toBe("Storno");
    expect(p.belegfeld2).toBe("RE 2424 1");
    expect(p.info).toEqual([
      ["Belegart", "Storno"],
      ["Belegnummer", "GU-2424-1"],
      ["Archiv SHA-256", "f".repeat(64)],
    ]);
    expect(p.groups[0]).toMatchObject({ account: 8400, grossEur: -119000, netEur: -100000, taxEur: -19000 });
    expect(p.totalEur).toBe(-119000);
  });

  it("Teilgutschrift heisst Gutschrift; Abschlag und Gutschrift zum Abschlag buchen auf das Anzahlungskonto", () => {
    const g = book(
      planOutgoingDocument(doc({ type: "CREDIT_NOTE", correctsType: "INVOICE", correctsNumber: "RE-1", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -10000, taxCents: -1900 }] }), ctx()),
    );
    expect(g.label).toBe("Gutschrift");
    const a = book(planOutgoingDocument(doc({ type: "DOWNPAYMENT" }), ctx()));
    expect(a.label).toBe("Abschlagsrechnung");
    expect(a.groups[0]).toMatchObject({ revenueKind: "DOWNPAYMENT", account: 1718 });
    const c = book(
      planOutgoingDocument(doc({ type: "CREDIT_NOTE", correctsType: "DOWNPAYMENT", correctsNumber: "AB-1", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -100000, taxCents: -19000 }] }), ctx()),
    );
    expect(c.groups[0]).toMatchObject({ revenueKind: "DOWNPAYMENT", account: 1718 });
  });

  it("Schlussrechnung: Abzuege mit Konto, Brutto, Netto und Steuer; Abzug 0 entfaellt", () => {
    const p = book(
      planOutgoingDocument(
        doc({
          type: "FINAL",
          breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 300000, taxCents: 57000 }],
          deductions: [
            { taxCategory: "S", taxRate: 19, grossCents: 119000, netCents: 100000, taxCents: 19000 },
            { taxCategory: "S", taxRate: 19, grossCents: 0, netCents: 0, taxCents: 0 },
            { taxCategory: "S", taxRate: 19, grossCents: 59500, netCents: 50000, taxCents: 9500 },
          ],
        }),
        ctx(),
      ),
    );
    expect(p.label).toBe("Schlussrechnung");
    expect(p.deductions).toEqual([
      { taxCategory: "S", taxRate: 19, account: 1718, buKey: null, grossEur: 119000, netEur: 100000, taxEur: 19000 },
      { taxCategory: "S", taxRate: 19, account: 1718, buKey: null, grossEur: 59500, netEur: 50000, taxEur: 9500 },
    ]);
    expect(p.totalEur).toBe(357000);
  });

  it("Abzug ohne oder mit widerspruechlicher Netto/Steuer-Aufteilung: Aufteilung unbekannt (null), nie geraten", () => {
    const p = book(
      planOutgoingDocument(
        doc({
          type: "FINAL",
          breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 300000, taxCents: 57000 }],
          deductions: [
            { taxCategory: "S", taxRate: 19, grossCents: 119000 },
            { taxCategory: "S", taxRate: 19, grossCents: 59500, netCents: 50000, taxCents: 9000 },
          ],
        }),
        ctx(),
      ),
    );
    expect(p.deductions.map((d) => [d.grossEur, d.netEur, d.taxEur])).toEqual([
      [119000, null, null],
      [59500, null, null],
    ]);
  });

  it("Fremdwaehrung: Differenz getrennt fuer Netto und Steuer auf die betragsgroesste Gruppe, Summen = EUR-Belegwerte", () => {
    const rate = 1_083_400;
    const breakdown = [
      { taxCategory: "S", taxRate: 7, netCents: 33333, taxCents: 2333 },
      { taxCategory: "S", taxRate: 19, netCents: 100001, taxCents: 19000 },
    ];
    const conv = breakdown.map((b) => ({ net: toEurCents(b.netCents, rate), tax: toEurCents(b.taxCents, rate) }));
    const netTotal = conv[0].net + conv[1].net + 1;
    const taxTotal = conv[0].tax + conv[1].tax - 1;
    const p = book(
      planOutgoingDocument(
        doc({ currency: "USD", fxRateMicros: rate, fxRateSource: "EZB 2424-04-30", netTotalEurCents: netTotal, taxTotalEurCents: taxTotal, grossTotalCents: 154667, breakdown }),
        ctx(),
      ),
    );
    expect(p.groups.reduce((s, g) => s + g.netEur, 0)).toBe(netTotal);
    expect(p.groups.reduce((s, g) => s + g.taxEur, 0)).toBe(taxTotal);
    expect(p.totalEur).toBe(netTotal + taxTotal);
    // kleinere Gruppe unveraendert umgerechnet, groessere traegt beide Differenzen getrennt
    expect(p.groups[0]).toMatchObject({ netEur: conv[0].net, taxEur: conv[0].tax, grossDoc: 35666 });
    expect(p.groups[1]).toMatchObject({ netEur: conv[1].net + 1, taxEur: conv[1].tax - 1, grossDoc: 119001 });
  });

  it("Fremdwaehrung ohne EUR-Werte, mit Abzuegen oder mit Summenabweichung -> MANUAL", () => {
    expect(planOutgoingDocument(doc({ currency: "USD" }), ctx())).toEqual({
      kind: "MANUAL",
      key: "doc:d1",
      month: "2424-05",
      reason: "Fremdwährungsbeleg ohne EUR-Werte",
      amountCents: 119000,
      currency: "USD",
    });
    expect(
      planOutgoingDocument(doc({ type: "FINAL", currency: "USD", fxRateMicros: 1_100_000, netTotalEurCents: 1, taxTotalEurCents: 1, deductions: [{ taxCategory: "S", taxRate: 19, grossCents: 100 }] }), ctx()),
    ).toMatchObject({ kind: "MANUAL", reason: "Fremdwährungsbeleg mit Abzügen von Abschlagsrechnungen von Hand buchen" });
    const breakdown = [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }];
    expect(planOutgoingDocument(doc({ currency: "USD", fxRateMicros: 1_100_000, netTotalEurCents: 90909, taxTotalEurCents: 17273, grossTotalCents: 120000, breakdown }), ctx())).toMatchObject({
      kind: "MANUAL",
      currency: "EUR",
      amountCents: 108182,
    });
  });

  it("Korrektur, Storno einer Schlussrechnung, nicht lesbare Aufschluesselung, Summenabweichung -> MANUAL", () => {
    expect(planOutgoingDocument(doc({ type: "CORRECTION" }), ctx())).toMatchObject({ kind: "MANUAL", reason: "Korrekturrechnung von Hand buchen", amountCents: 119000, currency: "EUR" });
    // Rundungsbetrag BT-114 ohne Konto im Kontext -> von Hand (Forderung = Gesamtbetrag + Rundungsbetrag).
    expect(planOutgoingDocument(doc({ roundingCents: 1 }), ctx())).toMatchObject({ kind: "MANUAL", reason: "Beleg mit Rundungsbetrag von Hand buchen", amountCents: 119001 });
    expect(planOutgoingDocument(doc({ roundingCents: 0 }), ctx()).kind).not.toBe("MANUAL");
    expect(planOutgoingDocument(doc({ type: "CREDIT_NOTE", correctsType: "FINAL", correctsNumber: "SR-1", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: -1, taxCents: 0 }] }), ctx())).toMatchObject({
      kind: "MANUAL",
      reason: "Storno/Gutschrift einer Schlussrechnung von Hand buchen",
    });
    expect(planOutgoingDocument(doc({ breakdownUnreadable: true, grossTotalCents: 5 }), ctx())).toMatchObject({ kind: "MANUAL", amountCents: 5 });
    expect(planOutgoingDocument(doc({ grossTotalCents: 119001 }), ctx())).toMatchObject({ kind: "MANUAL", currency: "EUR", amountCents: 119000 });
    expect(planOutgoingDocument(doc({ grossTotalCents: 119000 }), ctx()).kind).toBe("BOOK");
  });

  it("Rundungsbetrag BT-114: mit Konto gebucht, höchstens 1 Cent je Steuersatz, sonst von Hand", () => {
    const withAccount = { ...ctx(), rounding: { account: 2700, buKey: null } };
    const reason = { kind: "MANUAL", reason: "Beleg mit Rundungsbetrag von Hand buchen" };
    expect(book(planOutgoingDocument(doc({ roundingCents: 1 }), withAccount)).rounding).toEqual({ account: 2700, buKey: null, cents: 1 });
    expect(book(planOutgoingDocument(doc({ roundingCents: -1 }), withAccount)).rounding).toEqual({ account: 2700, buKey: null, cents: -1 });
    expect(book(planOutgoingDocument(doc({ roundingCents: 0 }), withAccount)).rounding).toBeUndefined();
    expect(planOutgoingDocument(doc({ roundingCents: 2 }), withAccount)).toMatchObject(reason);
    const two = [{ taxCategory: "S", taxRate: 19, netCents: 839, taxCents: 159 }, { taxCategory: "S", taxRate: 7, netCents: 934, taxCents: 65 }];
    expect(book(planOutgoingDocument(doc({ roundingCents: 2, breakdown: two }), withAccount)).rounding?.cents).toBe(2);
    expect(planOutgoingDocument(doc({ roundingCents: 3, breakdown: two }), withAccount)).toMatchObject(reason);
    // Abschlag und Fremdwährung tragen nie einen Rundungsbetrag aus der Bruttoeingabe.
    expect(planOutgoingDocument(doc({ roundingCents: 1, type: "DOWNPAYMENT" }), withAccount)).toMatchObject(reason);
    expect(planOutgoingDocument(doc({ roundingCents: -1, type: "CREDIT_NOTE", correctsType: "DOWNPAYMENT" }), withAccount)).toMatchObject(reason);
    expect(planOutgoingDocument(doc({ roundingCents: 1, currency: "USD", fxRateMicros: 1_100_000, netTotalEurCents: 90909, taxTotalEurCents: 17273 }), withAccount)).toMatchObject(reason);
    // Nur der Cent, sonst nichts: kein Fall für die Automatik.
    expect(planOutgoingDocument(doc({ roundingCents: 1, breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 0, taxCents: 0 }] }), withAccount)).toMatchObject(reason);
  });

  it("innergemeinschaftlich: USt-IdNr. normalisiert mit Formatbefund; die Entscheidung trifft der Empfaenger", () => {
    const base = { taxScheme: "IG_LIEFERUNG", breakdown: [{ taxCategory: "K", taxRate: 0, netCents: 50000, taxCents: 0 }] };
    expect(book(planOutgoingDocument(doc({ ...base, buyerVatId: "ATU 12345678" }), ctx())).ig).toEqual({ vatId: "ATU12345678", problem: null });
    expect(book(planOutgoingDocument(doc({ ...base, buyerVatId: "gr 123.456.789" }), ctx())).ig).toEqual({ vatId: "EL123456789", problem: null });
    expect(book(planOutgoingDocument(doc({ ...base, buyerVatId: "  " }), ctx())).ig).toEqual({ vatId: null, problem: null });
    const ch = book(planOutgoingDocument(doc({ ...base, buyerVatId: "CH123456789" }), ctx()));
    expect(ch.taxScheme).toBe("IG_LIEFERUNG");
    expect(ch.ig?.vatId).toBe("CH123456789");
    expect(ch.ig?.problem).toMatch(/CH/);
    expect(ch.groups[0]).toMatchObject({ account: 8125, grossEur: 50000, netEur: 50000, taxEur: 0 });
  });

  it("Formelzeichen im Kundennamen wird nur gemeldet, Texte bleiben roh", () => {
    const p = book(planOutgoingDocument(doc({ buyerName: '=HYPERLINK("http://x";"y")' }), ctx()));
    expect(p.formulaName).toBe(true);
    expect(p.bookingText).toBe('Rechnung RE-2424-1 =HYPERLINK("http://x";"y")');
  });

  it("Kleinunternehmer mit BU-Schluessel; Differenzbesteuerung ohne Konto MANUAL, mit Konto gebucht", () => {
    const k = book(planOutgoingDocument(doc({ taxScheme: "KLEINUNTERNEHMER", breakdown: [{ taxCategory: "E", taxRate: 0, netCents: 5000, taxCents: 0 }] }), ctx()));
    expect(k.groups[0]).toMatchObject({ account: 8195, buKey: "0000" });
    const d = doc({ taxScheme: "DIFFERENZ", breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 1000, taxCents: 190 }] });
    expect(planOutgoingDocument(d, ctx())).toMatchObject({ kind: "MANUAL", reason: "Differenzbesteuerung: kein Konto zugeordnet, von Hand buchen", amountCents: 1190, currency: "EUR" });
    const withRow = ctx({ mapping: mappingLookup([...rows, { kind: "REVENUE", key: "DIFFERENZ|S|19", account: 8200, buKey: null }]) });
    expect(book(planOutgoingDocument(d, withRow)).groups[0].account).toBe(8200);
  });

  it("Nullbeleg -> EMPTY; fehlender Debitor und fehlende Zuordnung -> ISSUES in fester Reihenfolge mit Betraegen", () => {
    expect(planOutgoingDocument(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 0, taxCents: 0 }] }), ctx())).toEqual({ kind: "EMPTY", key: "doc:d1", month: "2424-05" });
    const r = planOutgoingDocument(
      doc({
        type: "FINAL",
        breakdown: [{ taxCategory: "S", taxRate: 16, netCents: 100, taxCents: 16 }],
        deductions: [{ taxCategory: "S", taxRate: 7, grossCents: 107, netCents: 100, taxCents: 7 }],
      }),
      ctx({ debtorOf: () => null }),
    );
    expect(r).toEqual({
      kind: "ISSUES",
      key: "doc:d1",
      issues: [
        { code: "MISSING_DEBTOR", message: "Keine Debitorennummer für den Kunden von RE-2424-1", documents: ["RE-2424-1"] },
        { code: "MISSING_MAPPING", message: "Kein Konto für REVENUE REGULAR|S|16 (RE-2424-1)", key: "REVENUE REGULAR|S|16", documents: ["RE-2424-1"] },
        { code: "MISSING_MAPPING", message: "Kein Konto für DOWNPAYMENT REGULAR|S|7 (RE-2424-1)", key: "DOWNPAYMENT REGULAR|S|7", documents: ["RE-2424-1"] },
      ],
      amountsEur: [116, 107],
    });
  });

  it("kein Betragsbereich im Kern (Formatgrenzen prueft der Empfaenger)", () => {
    const p = book(planOutgoingDocument(doc({ breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 1_000_000_000_000, taxCents: 0 }] }), ctx()));
    expect(p.groups[0].grossEur).toBe(1_000_000_000_000);
  });
});

function pay(over: Partial<PaymentInput> = {}): PaymentInput {
  return {
    id: "p1",
    invoiceId: "d1",
    invoiceNumber: "RE 2424 1",
    invoiceCurrency: "EUR",
    customerId: "c1",
    buyerName: "Muster GmbH",
    kind: "PAYMENT",
    amountCents: 119000,
    paidAt: D("2424-06-03T10:00:00Z"),
    method: "TRANSFER",
    provider: null,
    reference: null,
    providerPaymentId: null,
    isSkonto: false,
    skontoForPaymentId: null,
    reversesPaymentId: null,
    ...over,
  };
}

describe("planOutgoingPayments", () => {
  it("genau ein Plan je Zahlung in Eingabereihenfolge; Geldkonto, Quelle und Referenz je Zahlungsquelle", () => {
    const input = [
      pay({ id: "a", provider: "BANK", providerPaymentId: "camt-1" }),
      pay({ id: "b", provider: "MOLLIE", providerPaymentId: "tr_1" }),
      pay({ id: "c", provider: "STRIPE", providerPaymentId: "pi_1" }),
      pay({ id: "d", method: "CASH" }),
      pay({ id: "e", method: "TRANSFER", reference: "Überweisung" }),
    ];
    const plans = planOutgoingPayments(input, ctx());
    expect(plans).toHaveLength(input.length);
    const b = plans.map(payBook);
    expect(b.map((x) => x.money.account)).toEqual([1200, 1360, 1361, 1000, 1200]);
    expect(b.map((x) => x.source)).toEqual(["Bank", "Mollie", "Stripe", "Kasse", "manuell"]);
    expect(b.map((x) => x.ref)).toEqual(["camt-1", "tr_1", "pi_1", "", "Überweisung"]);
    expect(b[0]).toEqual({
      kind: "BOOK",
      key: "pay:a",
      month: "2424-06",
      paymentId: "a",
      invoiceId: "d1",
      debtor: 10001,
      money: { account: 1200, buKey: null },
      cents: 119000,
      reversal: false,
      skonto: null,
      coveredKeys: ["pay:a"],
      ref: "camt-1",
      source: "Bank",
    });
  });

  it("fehlendes Geldtransitkonto oder Bankkonto, fehlender Debitor -> ISSUES", () => {
    const noTransit = ctx({ mapping: mappingLookup(rows.filter((x) => !x.key.includes("MOLLIE"))) });
    expect(planOutgoingPayments([pay({ provider: "MOLLIE" })], noTransit)[0]).toEqual({
      kind: "ISSUES",
      key: "pay:p1",
      issues: [{ code: "MISSING_TRANSIT", message: "Kein Geldtransitkonto für MOLLIE (RE 2424 1)", key: "MONEY PROVIDER:MOLLIE", documents: ["RE 2424 1"] }],
    });
    expect(planOutgoingPayments([pay({ provider: "BANK" })], ctx({ bank: null, debtorOf: () => null }))[0]).toMatchObject({
      kind: "ISSUES",
      issues: [{ code: "MISSING_DEBTOR" }, { code: "MISSING_BANK", message: "Kein Bankkonto eingestellt (RE 2424 1)" }],
    });
  });

  it("Skonto wird in die Basiszahlung gefaltet; die Skontozeile ist SKIP FOLDED_SKONTO, auch wenn sie zuerst kommt", () => {
    const plans = planOutgoingPayments([pay({ id: "sk", amountCents: 3000, isSkonto: true, skontoForPaymentId: "base" }), pay({ id: "base", amountCents: 97000 })], ctx());
    expect(plans[0]).toEqual({ kind: "SKIP", key: "pay:sk", reason: "FOLDED_SKONTO" });
    const b = payBook(plans[1]);
    expect(b.cents).toBe(97000);
    expect(b.skonto).toEqual({ paymentId: "sk", cents: 3000 });
    expect(b.coveredKeys).toEqual(["pay:base", "pay:sk"]);
  });

  it("Skonto unter 1,00 EUR bleibt im Plan (Darstellbarkeit prueft der Empfaenger); Skonto ohne Basis -> MANUAL", () => {
    const plans = planOutgoingPayments([pay({ id: "base", amountCents: 99950 }), pay({ id: "sk", amountCents: 50, isSkonto: true, skontoForPaymentId: "base" })], ctx());
    expect(payBook(plans[0]).skonto).toEqual({ paymentId: "sk", cents: 50 });
    expect(planOutgoingPayments([pay({ id: "sk", amountCents: 3000, isSkonto: true, skontoForPaymentId: "weg" })], ctx())[0]).toMatchObject({
      kind: "MANUAL",
      reason: "Skonto ohne Basiszahlung von Hand buchen",
    });
  });

  it("Gegenbuchung: reversal, Geldkonto der Originalzahlung, Skonto-Gegenbuchung gefaltet", () => {
    const base = pay({ id: "o", amountCents: 97000, provider: "BANK" });
    const sk = pay({ id: "os", amountCents: 3000, isSkonto: true, skontoForPaymentId: "o" });
    const plans = planOutgoingPayments(
      [
        pay({ id: "r1", kind: "REVERSAL", amountCents: 97000, reversesPaymentId: "o", reversedOriginal: base }),
        pay({ id: "r2", kind: "REVERSAL", amountCents: 3000, reversesPaymentId: "os", reversedOriginal: sk }),
      ],
      ctx(),
    );
    const b = payBook(plans[0]);
    expect(b).toMatchObject({ reversal: true, money: { account: 1200 }, cents: 97000, skonto: { paymentId: "r2", cents: 3000 }, coveredKeys: ["pay:r1", "pay:r2"], source: "Bank" });
    expect(plans[1]).toEqual({ kind: "SKIP", key: "pay:r2", reason: "FOLDED_SKONTO" });
    expect(planOutgoingPayments([pay({ id: "r2", kind: "REVERSAL", amountCents: 3000, reversesPaymentId: "os", reversedOriginal: sk })], ctx())[0]).toMatchObject({
      kind: "MANUAL",
      reason: "Skonto-Gegenbuchung ohne Basiszahlung von Hand buchen",
    });
  });

  it("Verrechnung mit Gutschrift -> SKIP CREDIT_OFFSET (auch als Gegenbuchung)", () => {
    expect(planOutgoingPayments([pay({ method: "CREDIT_NOTE" })], ctx())).toEqual([{ kind: "SKIP", key: "pay:p1", reason: "CREDIT_OFFSET" }]);
    const orig = pay({ id: "o", method: "CREDIT_NOTE" });
    expect(planOutgoingPayments([pay({ id: "r", kind: "REVERSAL", reversesPaymentId: "o", reversedOriginal: orig })], ctx())).toEqual([
      { kind: "SKIP", key: "pay:r", reason: "CREDIT_OFFSET" },
    ]);
  });

  it("Fremdwaehrung, Erstattung, Gegenbuchung ohne Original -> MANUAL mit Waehrung und Vorzeichen", () => {
    expect(planOutgoingPayments([pay({ invoiceCurrency: "USD" })], ctx())[0]).toEqual({
      kind: "MANUAL",
      key: "pay:p1",
      month: "2424-06",
      reason: "Zahlung in Fremdwährung: EUR-Betrag der Bank von Hand buchen",
      amountCents: 119000,
      currency: "USD",
    });
    expect(planOutgoingPayments([pay({ amountCents: -5000, provider: "BANK" })], ctx())[0]).toMatchObject({ kind: "MANUAL", amountCents: -5000, reason: "Erstattung (negative Zahlung) von Hand buchen" });
    expect(planOutgoingPayments([pay({ id: "r", kind: "REVERSAL", reversesPaymentId: "o", provider: "BANK" })], ctx())[0]).toMatchObject({
      kind: "MANUAL",
      key: "pay:r",
      reason: "Gegenbuchung ohne zugehörige Originalzahlung von Hand buchen",
    });
  });

  it("Zahlung 0 -> EMPTY", () => {
    expect(planOutgoingPayments([pay({ amountCents: 0 })], ctx())[0]).toEqual({ kind: "EMPTY", key: "pay:p1", month: "2424-06" });
  });
});

describe("moneyAccount", () => {
  it("Bar: Kassenkonto vor Zuordnung, ohne beides MANUAL; Karte nur mit Zuordnung", () => {
    expect(moneyAccount(pay({ method: "CASH" }), ctx({ cash: 1010 }))).toEqual({ account: 1010, buKey: null });
    expect(moneyAccount(pay({ method: "CASH" }), ctx({ cash: null }))).toEqual({ account: 1000, buKey: null });
    expect(moneyAccount(pay({ method: "CASH" }), ctx({ cash: null, mapping: mappingLookup([]) }))).toEqual({ manual: "Barzahlung ohne Kassenkonto von Hand buchen" });
    expect(moneyAccount(pay({ method: "CARD" }), ctx())).toEqual({ manual: "Zahlungsart CARD ohne Kontenzuordnung von Hand buchen" });
    expect(moneyAccount(pay({ method: "CARD" }), ctx({ mapping: mappingLookup([{ kind: "MONEY", key: "METHOD:CARD", account: 1360, buKey: null }]) }))).toEqual({ account: 1360, buKey: null });
    expect(moneyAccount(pay({ method: "SEPA" }), ctx())).toEqual({ account: 1200, buKey: null });
  });
});
