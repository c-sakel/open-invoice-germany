/**
 * Empfaengerkonto eines Belegs: PDF (Fusszeile, GiroCode, {{payment.iban}}), E-Rechnung (BT-84 bis BT-86), Mail und
 * Mahnung nennen dasselbe Konto. Eine Zahlungsmethode mit eigener IBAN geht dem Firmenkonto vor; BIC und Bank gehoeren
 * dann zu DIESEM Konto und fallen nie auf die der Firma zurueck. Kontoinhaber ist immer der der Firma (die
 * Zahlungsmethode kennt keinen eigenen).
 */
import { normalizeIban } from "@/lib/iban";
import { paymentMethodSnapshotSchema, type PaymentMethodSnapshot } from "@/schemas";

export interface PayeeAccount {
  iban: string | null;
  bic: string | null;
  bankName: string | null;
  accountHolder: string | null;
}

/** Zahlungsmethoden-Snapshot lesen; null = keiner, `undefined` = vorhanden, aber ungueltig. */
export function parsePaymentMethodSnapshot(json: string | null | undefined): PaymentMethodSnapshot | null | undefined {
  if (!json) return null;
  try {
    return paymentMethodSnapshotSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

export function payeeAccount(org: PayeeAccount, method: PaymentMethodSnapshot | null | undefined): PayeeAccount {
  const own = method?.bankIban?.trim();
  if (!method || !own || normalizeIban(own) === normalizeIban(org.iban ?? "")) {
    return { iban: org.iban, bic: org.bic, bankName: org.bankName, accountHolder: org.accountHolder };
  }
  return { iban: own, bic: method.bankBic, bankName: method.bankName, accountHolder: org.accountHolder };
}
