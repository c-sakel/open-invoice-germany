/**
 * Zahlungsart des Shops in die Codes dieses Programms uebersetzen (rein). `direct` = das Geld kommt je Bestellung auf dem eigenen
 * Konto an (Vorkasse, Rechnung, Nachnahme): Dann wird keine Zahlung eingetragen, der Bankabgleich findet sie.
 */
export interface ShopPaymentMethod {
  method: string;
  direct: boolean;
}

const RULES: readonly [RegExp, ShopPaymentMethod][] = [
  [/paypal|ppcp|ppec/i, { method: "PAYPAL", direct: false }],
  [/bacs|vorkasse|prepay|bank.?transfer|bank.?deposit|überweisung|ueberweisung|wire|moneyorder|money.order/i, { method: "TRANSFER", direct: true }],
  [/^cheque$|^invoice$|handler_invoice|invoicepayment|^rechnung$|kauf auf rechnung$/i, { method: "TRANSFER", direct: true }],
  [/^cod$|cash.on.delivery|nachnahme|cashpayment/i, { method: "CASH", direct: true }],
  [/sepa|lastschrift|debitpayment|direct.?debit/i, { method: "SEPA", direct: false }],
  [/shopify_payments|credit.?card|kreditkarte|stripe|card/i, { method: "CREDIT_CARD", direct: false }],
];

export function shopPaymentMethod(...names: readonly (string | null | undefined)[]): ShopPaymentMethod {
  for (const n of names) {
    const hit = n ? RULES.find(([re]) => re.test(n)) : undefined;
    if (hit) return hit[1];
  }
  return { method: "ONLINE", direct: false };
}

/** Kommt das Geld je Bestellung direkt auf dem Bankkonto an? */
export function isDirectMethod(method: string | null): boolean {
  return method === "TRANSFER" || method === "CASH";
}
