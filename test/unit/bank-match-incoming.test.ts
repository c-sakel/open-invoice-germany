import { describe, expect, it } from "vitest";
import { suggestIncomingForTransaction, type IncomingCandidate, type IncomingTx } from "@/domain/bank/match-incoming";
import { berlinMidnight } from "@/lib/berlin-time";

// Testjahr 2459 (rein).
const day = (m: number, d: number) => berlinMidnight(2459, m, d);
const HASH_A = "hash-lieferant-a";

function cand(over: Partial<IncomingCandidate> & { id: string }): IncomingCandidate {
  return {
    docType: "INVOICE",
    number: null,
    supplierName: null,
    supplierIbanHash: null,
    currency: "EUR",
    openCents: 11900,
    issueDate: day(3, 1),
    skontoTerms: [],
    hasPayments: false,
    ...over,
  };
}

function tx(over: Partial<IncomingTx> = {}): IncomingTx {
  return { bookingDate: day(3, 10), amountCents: 11900, currency: "EUR", direction: "DBIT", counterpartyName: null, counterpartyIbanHash: null, remittance: "", ...over };
}

describe("Belegvorschläge Eingang", () => {
  it("Nummer + IBAN stehen vor reinem Betrag", () => {
    const list = suggestIncomingForTransaction(
      tx({ remittance: "Zahlung RE-2459-0042 danke", counterpartyIbanHash: HASH_A }),
      [cand({ id: "nur-betrag", number: "X-1" }), cand({ id: "nummer-iban", number: "RE-2459-0042", supplierIbanHash: HASH_A, openCents: 11900 })],
      { ibanHash: HASH_A },
    );
    expect(list.map((s) => s.incomingInvoiceId)).toEqual(["nummer-iban", "nur-betrag"]);
    expect(list[0]).toMatchObject({ score: 50 + 40 + 30, reasons: ["NUMBER", "IBAN", "AMOUNT"], skontoCents: 0, paymentCents: 11900 });
    expect(list[1]).toMatchObject({ score: 50, reasons: ["AMOUNT"] });
  });

  it("Nummer und IBAN auch bei abweichendem Betrag (Teilzahlung) vorgeschlagen", () => {
    const list = suggestIncomingForTransaction(tx({ amountCents: 5000, remittance: "RE-77" }), [cand({ id: "a", number: "RE-77", supplierIbanHash: HASH_A })], { ibanHash: HASH_A });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ score: 70, reasons: ["NUMBER", "IBAN"], paymentCents: 5000 });
  });

  it("Skonto 2 % aus der Zahlungsbedingung innerhalb der Frist erkannt", () => {
    const terms = [{ days: 14, percentBp: 200, basisCents: null }];
    const c = cand({ id: "s", openCents: 10000, skontoTerms: terms });
    const inFrist = suggestIncomingForTransaction(tx({ amountCents: 9800, bookingDate: day(3, 10) }), [c], { ibanHash: null });
    expect(inFrist[0]).toMatchObject({ reasons: ["SKONTO"], score: 40, skontoCents: 200, paymentCents: 9800 });
    // Frist 1.3. + 14 = 15.3. ist der letzte Tag
    expect(suggestIncomingForTransaction(tx({ amountCents: 9800, bookingDate: day(3, 15) }), [c], { ibanHash: null })).toHaveLength(1);
    expect(suggestIncomingForTransaction(tx({ amountCents: 9800, bookingDate: day(3, 16) }), [c], { ibanHash: null })).toHaveLength(0);
  });

  it("ohne Skontostufen: Abschlag bis 3 % vorgeschlagen, darüber nicht", () => {
    const c = cand({ id: "f", openCents: 10000 });
    expect(suggestIncomingForTransaction(tx({ amountCents: 9700 }), [c], { ibanHash: null })[0]).toMatchObject({ reasons: ["SKONTO"], skontoCents: 300 });
    expect(suggestIncomingForTransaction(tx({ amountCents: 9699 }), [c], { ibanHash: null })).toHaveLength(0);
  });

  it("Skontostufe gilt nicht nach Teilzahlung", () => {
    const c = cand({ id: "t", openCents: 10000, hasPayments: true, skontoTerms: [{ days: 14, percentBp: 200, basisCents: null }] });
    expect(suggestIncomingForTransaction(tx({ amountCents: 9800 }), [c], { ibanHash: null })).toHaveLength(0);
  });

  it("ohne Stufen: nach Teilzahlung kein Skonto-Rückfall", () => {
    const c = cand({ id: "p", openCents: 10000, hasPayments: true });
    expect(suggestIncomingForTransaction(tx({ amountCents: 9700 }), [c], { ibanHash: null })).toEqual([]);
  });

  it("Gutschrift nur bei CRDT, Rechnung/Quittung/Eigenbeleg nur bei DBIT, Sonstiges nie", () => {
    const all = [
      cand({ id: "inv" }),
      cand({ id: "rec", docType: "RECEIPT" }),
      cand({ id: "own", docType: "OWN_RECEIPT" }),
      cand({ id: "cn", docType: "CREDIT_NOTE" }),
      cand({ id: "oth", docType: "OTHER" }),
    ];
    expect(suggestIncomingForTransaction(tx({ direction: "DBIT" }), all, { ibanHash: null }).map((s) => s.incomingInvoiceId).sort()).toEqual(["inv", "own", "rec"]);
    expect(suggestIncomingForTransaction(tx({ direction: "CRDT" }), all, { ibanHash: null }).map((s) => s.incomingInvoiceId)).toEqual(["cn"]);
  });

  it("Namenstoken +10, Abstand über 30 Tage -30, fremde Währung ausgeschlossen", () => {
    const named = suggestIncomingForTransaction(tx({ counterpartyName: "Mustermann Software GmbH", amountCents: 1 }), [cand({ id: "n", supplierName: "Mustermann Software" })], { ibanHash: null });
    expect(named[0]).toMatchObject({ score: 10, reasons: ["NAME"] });
    const far = suggestIncomingForTransaction(tx({ bookingDate: day(5, 10) }), [cand({ id: "far", issueDate: day(3, 1) })], { ibanHash: null });
    expect(far[0]).toMatchObject({ score: 20, reasons: ["AMOUNT", "DATE_FAR"] });
    const edge = suggestIncomingForTransaction(tx({ bookingDate: day(3, 31) }), [cand({ id: "edge", issueDate: day(3, 1) })], { ibanHash: null });
    expect(edge[0]!.reasons).toEqual(["AMOUNT"]); // genau 30 Tage: kein Abzug
    expect(suggestIncomingForTransaction(tx({ currency: "USD" }), [cand({ id: "e" })], { ibanHash: null })).toHaveLength(0);
  });

  it("nur positive Punkte, höchstens 5, deterministisch bei Gleichstand (Nummer, Id)", () => {
    const many = ["g", "f", "e", "d", "c", "b", "a"].map((id) => cand({ id: `id-${id}`, number: `N-${id}` }));
    const a = suggestIncomingForTransaction(tx(), many, { ibanHash: null });
    const b = suggestIncomingForTransaction(tx(), [...many].reverse(), { ibanHash: null });
    expect(a).toHaveLength(5);
    expect(a.map((s) => s.incomingInvoiceId)).toEqual(["id-a", "id-b", "id-c", "id-d", "id-e"]);
    expect(b).toEqual(a);
    expect(suggestIncomingForTransaction(tx({ amountCents: 1 }), [cand({ id: "kein-treffer" })], { ibanHash: null })).toEqual([]);
  });

  it("IBAN ohne Hash auf einer Seite zählt nie", () => {
    expect(suggestIncomingForTransaction(tx({ amountCents: 1 }), [cand({ id: "x", supplierIbanHash: null })], { ibanHash: null })).toEqual([]);
    expect(suggestIncomingForTransaction(tx({ amountCents: 1 }), [cand({ id: "x", supplierIbanHash: HASH_A })], { ibanHash: null })).toEqual([]);
  });
});
