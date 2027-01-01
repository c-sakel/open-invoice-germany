/**
 * Geldkonto einer Zahlung der Ausgangsseite (rein): Bank, Geldtransit je Anbieter oder Shop, Kassenkonto oder Zuordnung je
 * Zahlungsart. Was nicht eindeutig ist, wird von Hand gebucht (nie auf die Bank geraten).
 */
import type { PaymentInput, PostingContext, PostingIssue } from "./outgoing";

export type MoneyResult = { account: number; buKey: string | null } | { manual: string } | PostingIssue;

export function moneyAccount(
  p: PaymentInput,
  ctx: Pick<PostingContext, "mapping" | "bank" | "cash"> & Pick<Partial<PostingContext>, "bankByIban" | "bankArchivedIbans" | "transit">,
): MoneyResult {
  const bank = ctx.bank;
  const provider = (p.provider ?? "").toUpperCase();
  const missingLink = (): PostingIssue => ({ code: "MISSING_BANK_LINK", message: `Bankkonto ohne Geldkonto (${p.invoiceNumber})`, documents: [p.invoiceNumber] });
  const viaBank = (): MoneyResult => {
    // Geldkonto je Bankkonto (IBAN des Umsatzes): nie raten. Archiviertes Konto, mehrdeutige IBAN oder bei >= 2 aktiven
    // IBAN-Konten eine Zahlung ohne IBAN -> zuordnen lassen; bei genau einem (oder keinem) IBAN-Konto gilt das Bankkonto der Einstellungen.
    const byIban = ctx.bankByIban;
    if (p.bankIbanAmbiguous === true && ((byIban?.size ?? 0) > 0 || (ctx.bankArchivedIbans?.size ?? 0) > 0)) return missingLink();
    if (p.bankIban && ctx.bankArchivedIbans?.has(p.bankIban)) return missingLink();
    if (byIban && byIban.size > 0) {
      if (p.bankIban) {
        const account = byIban.get(p.bankIban);
        return account !== undefined ? { account, buKey: null } : missingLink();
      }
      if (new Set(byIban.values()).size >= 2) return missingLink();
    }
    return bank === null
      ? { code: "MISSING_BANK", message: `Kein Bankkonto eingestellt (${p.invoiceNumber})`, documents: [p.invoiceNumber] }
      : { account: bank, buKey: null };
  };
  if (provider === "BANK") return viaBank();
  if (provider === "MOLLIE" || provider === "STRIPE") {
    const row = ctx.mapping.get("MONEY", `PROVIDER:${provider}`);
    return row
      ? { account: row.account, buKey: row.buKey }
      : { code: "MISSING_TRANSIT", message: `Kein Geldtransitkonto für ${provider} (${p.invoiceNumber})`, key: `MONEY PROVIDER:${provider}`, documents: [p.invoiceNumber] };
  }
  const row = /^[A-Z0-9_]{1,32}$/.test(p.method) ? ctx.mapping.get("MONEY", `METHOD:${p.method}`) : undefined;
  if (p.method === "CASH") {
    // Quelle ist das Kassenkonto der Einstellungen (Vorrang); eine alte Zuordnungszeile METHOD:CASH gilt nur als Rueckfall; ohne beides nie auf die Bank buchen.
    if (ctx.cash !== null) return { account: ctx.cash, buKey: null };
    if (row) return { account: row.account, buKey: row.buKey };
    return { manual: "Barzahlung ohne Kassenkonto von Hand buchen" };
  }
  if (p.method === "TRANSFER" || p.method === "SEPA") return row ? { account: row.account, buKey: row.buKey } : viaBank();
  if (row) return { account: row.account, buKey: row.buKey };
  // Ueber einen Onlineshop bezahlt: Das Geld liegt beim Zahlungsdienst und kommt gesammelt, wie bei Mollie und Stripe.
  if (provider === "SHOP" && ctx.transit != null) return { account: ctx.transit, buKey: null };
  return { manual: `Zahlungsart ${p.method} ohne Kontenzuordnung von Hand buchen` };
}

export function isMoneyIssue(v: MoneyResult): v is PostingIssue {
  return "code" in v;
}

export function isMoneyManual(v: MoneyResult): v is { manual: string } {
  return "manual" in v;
}
