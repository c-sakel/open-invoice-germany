/** Der eine Vorschlag je Bankumsatz: Reihenfolge und wann er als sicher gilt (rein, erfundene Werte). */
import { describe, expect, it } from "vitest";
import { contestedClaims, rankProposal, type RankInput } from "@/domain/accounting/bank/proposal-rank";
import type { DebitSuggestion } from "@/domain/accounting/bank/suggest-debit";
import type { Suggestion } from "@/domain/bank/match";

const receipt = (id: string, reasons: DebitSuggestion["reasons"], score = 90): DebitSuggestion => ({
  incomingInvoiceId: id, target: "INCOMING_PAYMENT", number: id, supplierName: "Muster GmbH", paymentCents: 11900, skontoCents: 0, openCents: 11900, reasons, score,
});
const invoice = (confidence: Suggestion["confidence"], applySkonto = false): Suggestion => ({
  allocations: [{ invoiceId: "i1", number: "RE-1", amountCents: 11900, applySkonto }], confidence, reasons: ["NUMBER", "AMOUNT"], restCents: 0, score: 100,
});
const rule = { ruleId: "r1", ruleName: "Miete", categoryKey: "MIETE", categoryName: "Miete", taxCode: null, autoBook: false };
const learned = { categoryKey: "SOFTWARE", categoryName: "Software", categoryDirection: "EXPENSE", taxCode: null, reason: "wie bei den letzten 3", unanimous: true };
const rank = (over: Partial<RankInput>) => rankProposal({ transactionId: "t1", invoices: [], receipts: [], rule: null, learned: null, contested: new Set(), invoiceWithSameAmount: false, ...over });
const short = (over: Partial<RankInput>) => {
  const r = rank(over);
  return r === null ? null : `${r.kind} ${r.level}`;
};

describe("rankProposal", () => {
  it("Kundenrechnung: sicher nur eindeutig, ohne Skonto und ohne gleich hohen Beleg", () => {
    expect(short({ invoices: [invoice("SICHER")], rule })).toBe("INVOICE SURE");
    expect(short({ invoices: [invoice("SICHER", true)] })).toBe("INVOICE CHECK");
    expect(short({ invoices: [invoice("SICHER"), invoice("SICHER")] })).toBe("INVOICE CHECK");
    expect(short({ invoices: [invoice("MOEGLICH")], rule })).toBe("INVOICE CHECK");
    expect(short({ invoices: [invoice("SICHER")], receipts: [receipt("a", ["AMOUNT"])] })).toBe("INVOICE CHECK");
  });

  it("Beleg: Betrag genau und gestützt ist sicher; nur Betrag, Skonto, Gleichstand oder weit entfernt nicht", () => {
    expect(short({ receipts: [receipt("a", ["NUMBER", "AMOUNT"])], rule })).toBe("RECEIPT SURE");
    expect(short({ receipts: [receipt("a", ["AMOUNT", "NAME"])] })).toBe("RECEIPT SURE");
    expect(short({ receipts: [receipt("a", ["AMOUNT"])] })).toBe("RECEIPT CHECK");
    expect(short({ receipts: [receipt("a", ["SKONTO", "NAME"])] })).toBe("RECEIPT CHECK");
    expect(short({ receipts: [receipt("a", ["AMOUNT", "NAME", "DATE_FAR"])] })).toBe("RECEIPT CHECK");
    expect(short({ receipts: [receipt("a", ["AMOUNT", "NAME"], 60), receipt("b", ["AMOUNT", "NAME"], 60)] })).toBe("RECEIPT CHECK");
    expect(short({ receipts: [receipt("a", ["NUMBER", "AMOUNT"], 90), receipt("b", ["AMOUNT", "NAME"], 60)] })).toBe("RECEIPT SURE");
    expect(short({ receipts: [receipt("a", ["AMOUNT", "NAME"])], contested: new Set(["t1:a"]) })).toBe("RECEIPT CHECK");
  });

  it("Beleg mit passendem Betrag geht der bloßen Nummer vor; nur Name oder Konto ist kein Vorschlag", () => {
    expect(rank({ receipts: [receipt("nr", ["NUMBER", "IBAN"], 70), receipt("betrag", ["AMOUNT"], 50)] })?.suggestion).toMatchObject({ incomingInvoiceId: "betrag" });
    expect(short({ receipts: [receipt("nr", ["NUMBER"], 40)] })).toBe("RECEIPT CHECK");
    expect(short({ receipts: [receipt("x", ["IBAN", "NAME"], 40)] })).toBeNull();
    expect(short({ receipts: [receipt("x", ["IBAN", "NAME"], 40)], rule })).toBe("RULE SURE");
  });

  it("Regel vor Gelerntem; Widerspruch oder uneinheitliche Vorgänger machen unsicher", () => {
    expect(short({ rule, learned })).toBe("RULE SURE");
    expect(short({ rule, invoiceWithSameAmount: true })).toBe("RULE CHECK");
    expect(short({ learned })).toBe("LEARNED SURE");
    expect(short({ learned: { ...learned, unanimous: false } })).toBe("LEARNED CHECK");
    expect(short({})).toBeNull();
  });
});

describe("contestedClaims", () => {
  const strong = receipt("a", ["AMOUNT", "NAME"]);
  it("zwei gleiche Abbuchungen, ein Beleg: beide unsicher; die einzige mit Belegnummer gewinnt", () => {
    expect([...contestedClaims(new Map([["t1", [strong]], ["t2", [strong]]]))].sort()).toEqual(["t1:a", "t2:a"]);
    expect([...contestedClaims(new Map([["t1", [receipt("a", ["NUMBER", "AMOUNT"])]], ["t2", [strong]]]))]).toEqual(["t2:a"]);
    expect(contestedClaims(new Map([["t1", [strong]], ["t2", [receipt("a", ["AMOUNT"])]]])).size).toBe(0);
  });
});
