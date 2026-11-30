/**
 * Geldkonto der Ausgangszahlung je IBAN des Bankumsatzes (rein): zugeordnetes Konto, MISSING_BANK_LINK bei fehlender
 * Zuordnung (nie raten), Rueckfall auf das Bankkonto der Einstellungen ohne IBAN-Konten. Testjahr 2458.
 */
import { describe, expect, it } from "vitest";
import { mappingLookup, planOutgoingPayments, type PaymentInput, type PostingContext } from "@/domain/accounting/posting/outgoing";
import { isMoneyIssue, moneyAccount } from "@/domain/accounting/posting/money";
import { issuesReasonText } from "@/domain/accounting/posting/inputs";

const IBAN_A = "DE89370400440532013000";
const IBAN_B = "DE02120300000000202051";
const IBAN_X = "DE12500105170648489890";

function ctx(over: Partial<PostingContext> = {}): PostingContext {
  return { mapping: mappingLookup([]), bank: 1200, cash: 1000, debtorOf: () => 10001, ...over };
}

function pay(over: Partial<PaymentInput> = {}): PaymentInput {
  return {
    id: "p1",
    invoiceId: "i1",
    invoiceNumber: "RE-2458-1",
    invoiceCurrency: "EUR",
    customerId: "c1",
    buyerName: "Muster GmbH",
    kind: "PAYMENT",
    amountCents: 11900,
    paidAt: new Date("2458-03-05T10:00:00Z"),
    method: "TRANSFER",
    provider: "BANK",
    reference: null,
    providerPaymentId: "tx:1",
    isSkonto: false,
    skontoForPaymentId: null,
    reversesPaymentId: null,
    ...over,
  };
}

const byIban = new Map([
  [IBAN_A, 1210],
  [IBAN_B, 1220],
]);

describe("moneyAccount mit bankByIban", () => {
  it("nimmt das Geldkonto der IBAN des Umsatzes", () => {
    expect(moneyAccount(pay({ bankIban: IBAN_B }), ctx({ bankByIban: byIban }))).toEqual({ account: 1220, buKey: null });
    expect(moneyAccount(pay({ bankIban: IBAN_A }), ctx({ bankByIban: byIban }))).toEqual({ account: 1210, buKey: null });
  });

  it("unbekannte IBAN bei vorhandenen IBAN-Konten -> MISSING_BANK_LINK, nie das Bankkonto der Einstellungen", () => {
    const r = moneyAccount(pay({ bankIban: IBAN_X }), ctx({ bankByIban: byIban }));
    expect(isMoneyIssue(r)).toBe(true);
    expect(r).toMatchObject({ code: "MISSING_BANK_LINK" });
    expect(JSON.stringify(r)).not.toContain(IBAN_X);
  });

  it("ohne IBAN-Konten (leer oder null) bleibt es beim Bankkonto der Einstellungen", () => {
    expect(moneyAccount(pay({ bankIban: IBAN_X }), ctx({ bankByIban: new Map() }))).toEqual({ account: 1200, buKey: null });
    expect(moneyAccount(pay({ bankIban: IBAN_X }), ctx({ bankByIban: null }))).toEqual({ account: 1200, buKey: null });
    expect(moneyAccount(pay({ bankIban: IBAN_X }), ctx())).toEqual({ account: 1200, buKey: null });
  });

  it("Zahlung ohne IBAN am Umsatz (Bestand) bleibt bei genau einem IBAN-Konto beim Bankkonto der Einstellungen", () => {
    const one = new Map([[IBAN_A, 1210]]);
    expect(moneyAccount(pay(), ctx({ bankByIban: one }))).toEqual({ account: 1200, buKey: null });
    expect(moneyAccount(pay({ bankIban: null }), ctx({ bankByIban: one }))).toEqual({ account: 1200, buKey: null });
  });

  it("andere Anbieter bleiben unberuehrt", () => {
    const rows = mappingLookup([{ kind: "MONEY", key: "PROVIDER:MOLLIE", account: 1360, buKey: null }]);
    expect(moneyAccount(pay({ provider: "MOLLIE", bankIban: IBAN_X }), ctx({ mapping: rows, bankByIban: byIban }))).toEqual({ account: 1360, buKey: null });
    expect(moneyAccount(pay({ provider: null, method: "TRANSFER" }), ctx({ bankByIban: new Map([[IBAN_A, 1210]]) }))).toEqual({ account: 1200, buKey: null });
  });
});

describe("planOutgoingPayments", () => {
  it("liefert ISSUES mit MISSING_BANK_LINK; Grundtext ohne IBAN und Belegnummer", () => {
    const [plan] = planOutgoingPayments([pay({ bankIban: IBAN_X })], ctx({ bankByIban: byIban }));
    expect(plan).toMatchObject({ kind: "ISSUES", issues: [{ code: "MISSING_BANK_LINK" }] });
    if (plan?.kind !== "ISSUES") throw new Error("ISSUES erwartet");
    const text = issuesReasonText(plan.issues);
    expect(text).toBe("Bankkonto ohne Geldkonto");
  });

  it("bucht auf das Geldkonto der IBAN; die Gegenbuchung folgt der Originalzahlung", () => {
    const orig = pay({ bankIban: IBAN_A });
    const rev = pay({ id: "p2", kind: "REVERSAL", reversesPaymentId: "p1", reversedOriginal: orig, bankIban: IBAN_B });
    const [a, b] = planOutgoingPayments([orig, rev], ctx({ bankByIban: byIban }));
    expect(a).toMatchObject({ kind: "BOOK", money: { account: 1210 } });
    expect(b).toMatchObject({ kind: "BOOK", reversal: true, money: { account: 1210 } });
  });
});

describe("Zahlung ohne IBAN, archivierte Konten, mehrdeutige IBAN", () => {
  it("ein aktives IBAN-Konto: Bankkonto der Einstellungen; zwei oder mehr: MISSING_BANK_LINK", () => {
    expect(moneyAccount(pay(), ctx({ bankByIban: new Map([[IBAN_A, 1210]]) }))).toEqual({ account: 1200, buKey: null });
    expect(moneyAccount(pay(), ctx({ bankByIban: byIban }))).toMatchObject({ code: "MISSING_BANK_LINK" });
    expect(moneyAccount(pay({ provider: null, method: "SEPA" }), ctx({ bankByIban: byIban }))).toMatchObject({ code: "MISSING_BANK_LINK" });
  });

  it("IBAN eines archivierten Kontos -> MISSING_BANK_LINK, ohne dass der IBAN-Modus fuer andere Zahlungen gilt", () => {
    const archived = new Set([IBAN_X]);
    expect(moneyAccount(pay({ bankIban: IBAN_X }), ctx({ bankByIban: new Map(), bankArchivedIbans: archived }))).toMatchObject({ code: "MISSING_BANK_LINK" });
    expect(moneyAccount(pay({ bankIban: IBAN_A }), ctx({ bankByIban: new Map(), bankArchivedIbans: archived }))).toEqual({ account: 1200, buKey: null });
  });

  it("mehrdeutige IBAN der Zahlung -> MISSING_BANK_LINK", () => {
    expect(moneyAccount(pay({ bankIbanAmbiguous: true }), ctx({ bankByIban: byIban }))).toMatchObject({ code: "MISSING_BANK_LINK" });
  });
});
