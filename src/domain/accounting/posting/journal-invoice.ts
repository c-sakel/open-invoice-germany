/**
 * Buchungsregel Ausgangsrechnung -> Journal (rein): aus dem Belegplan des Buchungskerns (`planOutgoingDocument`)
 * entsteht ein Journal-Entwurf oder ein Grund, warum nicht automatisch gebucht wird (nie geraten).
 *
 * Je Steuergruppe: Forderungen an Erlöse (bzw. erhaltene Anzahlungen) und Umsatzsteuer.
 * - Soll (§ 13 Abs. 1 Nr. 1 lit. a UStG): Steuer auf `VAT_OUT_<satz>`, Kennzahl der Bemessungsgrundlage an der Steuerzeile.
 * - Ist (§ 20 UStG): Steuer auf `VAT_OUT_NOT_DUE_<satz>` ohne Kennzahl; die Kennzahl entsteht erst mit der Umbuchung
 *   bei Zahlungseingang (`tax-transfer.ts`).
 * - Steuerfreie Gruppen: keine Steuerzeile, Kennzahl an der Erlöszeile (beide Versteuerungsarten).
 * - Gutschrift/Storno (negative Gruppen): Seiten getauscht, Bemessungsgrundlage negativ.
 * - Abzüge der Schlussrechnung: erhaltene Anzahlungen und Steuer an Forderungen (Netto/Steuer aus dem Snapshot der
 *   Abschlagsrechnung; fehlt die Aufteilung, wird nicht gebucht).
 * - Ist + Gutschrift/Storno auf eine Rechnung: Zeilen gleichen die Rechnungsbuchung aus (`settlesEntryId`), damit die
 *   spätere Umbuchung nur die verbleibende Steuer erfasst; ist für die Rechnung schon Steuer umgebucht, bleibt die
 *   Gutschrift blockiert (IST_CREDIT_AFTER_PAYMENT, Klärung von Hand).
 */
import type { DocInput, OutgoingDocPlan } from "./outgoing";
import { outgoingTaxCode } from "@/domain/accounting/tax-code/outgoing";
import type { TaxCode } from "@/domain/accounting/tax-code/codes";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import {
  account,
  baseKz,
  berlinDay,
  blocked,
  compact,
  creditSigned,
  journalText,
  notDueKey,
  signedLine,
  skipped,
  type InvoiceLedger,
  type PostingBlocked,
  type PostingSkipped,
  type SystemAccounts,
  type Taxation,
} from "./journal-common";

export interface InvoiceJournalInput {
  doc: Pick<DocInput, "id" | "type" | "taxScheme" | "issueDate" | "customerId">;
  /** Plan aus `planOutgoingDocument`; `debtor` ist das Sammelkonto Forderungen. */
  plan: OutgoingDocPlan;
  /** Versteuerungsart des Geschäftsjahres des Belegdatums. */
  taxation: Taxation;
  accounts: SystemAccounts;
  /**
   * Nur Gutschrift/Storno mit korrigierter Rechnung: deren Rechnungsbuchung (null = nicht gebucht) und ob die
   * korrigierte Rechnung vor dem Buchführungsbeginn liegt. Wird nur bei Ist ausgewertet.
   */
  corrected?: { ledger: InvoiceLedger | null; beforeStart: boolean } | null;
}

interface ResolvedTax {
  code: TaxCode;
  /** Konto der Steuerzeile; null bei steuerfreien Gruppen oder Steuer 0. */
  taxAccount: number | null;
}

/** Steuerschlüssel und Steuerkonto einer Gruppe (oder eines Abzugs). */
function resolveTax(scheme: string, category: string, rate: number, taxEur: number, taxation: Taxation, accounts: SystemAccounts): ResolvedTax | PostingBlocked {
  const code = outgoingTaxCode(scheme, category, rate);
  if (code === null) {
    if (scheme === "REGULAR" && category === "S" && rate > 0) {
      return blocked("MISSING_TAX_ACCOUNT", `Für den Steuersatz ${rate} % gibt es kein Umsatzsteuerkonto, von Hand buchen`);
    }
    return blocked("MANUAL_REQUIRED", `Steuerfall ${scheme} ${category} ${rate} % ist nicht automatisch buchbar, von Hand buchen`);
  }
  if (code.rateBasisPoints === 0) {
    if (taxEur !== 0) return blocked("MANUAL_REQUIRED", "Steuerfreie Gruppe mit Steuerbetrag, von Hand buchen");
    return { code, taxAccount: null };
  }
  if (taxEur === 0) return { code, taxAccount: null };
  const key = taxation === "SOLL" ? code.taxAccountKey : notDueKey(code.rateBasisPoints);
  const n = key === null ? null : account(accounts, key);
  if (n === null) {
    return blocked(
      "MISSING_TAX_ACCOUNT",
      taxation === "SOLL" ? `Kein Umsatzsteuerkonto für ${rate} % eingerichtet` : `Kein Konto „Umsatzsteuer nicht fällig“ für ${rate} % eingerichtet`,
    );
  }
  return { code, taxAccount: n };
}

function isResolved(v: ResolvedTax | PostingBlocked): v is ResolvedTax {
  return "code" in v;
}

/** Wurde für die Rechnung bereits Steuer umgebucht (Saldo der Umbuchungszeilen ungleich 0)? */
export function hasTransferredTax(ledger: InvoiceLedger): boolean {
  const byAccount = new Map<number, number>();
  for (const l of ledger.settling) {
    if (l.origin !== "TAX_TRANSFER") continue;
    byAccount.set(l.accountNumber, (byAccount.get(l.accountNumber) ?? 0) + creditSigned(l));
  }
  return [...byAccount.values()].some((v) => v !== 0);
}

/**
 * Kennzahl an der Nettozeile: steuerfreie Umsätze immer, steuerpflichtige ohne Steuerbetrag (Kleinstbeträge) ebenfalls,
 * auch bei Ist: ohne Steuer gibt es keine Umbuchung, die sie tragen könnte (Zeilen mit Betrag 0 gibt es nicht).
 * Sonst trägt die Steuerzeile (Soll) bzw. die Umbuchung bei Zahlung (Ist) die Kennzahl.
 */
function kzOnNet(code: TaxCode, taxEur: number): boolean {
  return code.rateBasisPoints === 0 || taxEur === 0;
}

/** Journal-Entwurf einer festgeschriebenen Ausgangsrechnung (auch Gutschrift, Storno, Abschlag, Schluss). */
export function journalInvoiceEntry(input: InvoiceJournalInput): JournalEntryDraft | PostingBlocked | PostingSkipped {
  const { doc, plan, taxation, accounts } = input;
  if (plan.kind === "EMPTY") return skipped("EMPTY");
  if (doc.taxScheme === "DIFFERENZ") return blocked("DIFFERENZ", "Differenzbesteuerung wird nicht automatisch gebucht, von Hand buchen");
  if (plan.kind === "MANUAL") return blocked("MANUAL_REQUIRED", plan.reason);
  if (plan.kind === "ISSUES") {
    const text = plan.issues.map((i) => i.message).join("; ");
    return blocked("MISSING_MAPPING", text.length > 0 ? text : "Kontenzuordnung unvollständig");
  }

  let settles: string | null = null;
  if (taxation === "IST" && doc.type === "CREDIT_NOTE" && input.corrected) {
    const c = input.corrected;
    if (c.ledger === null) {
      return c.beforeStart
        ? blocked("PRE_START_INVOICE", "Gutschrift auf eine Rechnung vor dem Buchführungsbeginn (Ist-Versteuerung), von Hand buchen")
        : blocked("DEPENDENCY", "Die korrigierte Rechnung ist noch nicht gebucht");
    }
    if (hasTransferredTax(c.ledger)) {
      return blocked("IST_CREDIT_AFTER_PAYMENT", "Gutschrift auf eine Rechnung, deren Steuer bei Ist-Versteuerung bereits umgebucht ist, von Hand klären");
    }
    settles = c.ledger.entryId;
  }

  const lines: (JournalLineDraft | null)[] = [];
  for (const g of plan.groups) {
    const r = resolveTax(plan.taxScheme, g.taxCategory, g.taxRate, g.taxEur, taxation, accounts);
    if (!isResolved(r)) return r;
    const kz = baseKz(r.code);
    const netKz = kzOnNet(r.code, g.taxEur) ? kz : null;
    const taxKz = taxation === "SOLL" ? kz : null;
    lines.push(signedLine(g.grossEur, false, { accountNumber: plan.debtor, customerId: doc.customerId, settlesEntryId: settles }));
    lines.push(
      signedLine(g.netEur, true, {
        accountNumber: g.account,
        taxCode: r.code.code,
        vatKz: netKz,
        vatBaseCents: netKz === null ? null : g.netEur,
        settlesEntryId: settles,
      }),
    );
    if (r.taxAccount !== null) {
      lines.push(
        signedLine(g.taxEur, true, {
          accountNumber: r.taxAccount,
          taxCode: r.code.code,
          vatKz: taxKz,
          vatBaseCents: taxKz === null ? null : g.netEur,
          settlesEntryId: settles,
        }),
      );
    }
  }

  for (const d of plan.deductions) {
    if (d.netEur === null || d.taxEur === null) {
      return blocked("MANUAL_REQUIRED", "Abzug einer Abschlagsrechnung ohne Aufteilung in Netto und Steuer, von Hand buchen");
    }
    const r = resolveTax(plan.taxScheme, d.taxCategory, d.taxRate, d.taxEur, taxation, accounts);
    if (!isResolved(r)) return r;
    const kz = baseKz(r.code);
    const netKz = kzOnNet(r.code, d.taxEur) ? kz : null;
    const taxKz = taxation === "SOLL" ? kz : null;
    lines.push(
      signedLine(d.netEur, false, {
        accountNumber: d.account,
        taxCode: r.code.code,
        vatKz: netKz,
        vatBaseCents: netKz === null ? null : -d.netEur,
        settlesEntryId: settles,
      }),
    );
    if (r.taxAccount !== null) {
      lines.push(
        signedLine(d.taxEur, false, {
          accountNumber: r.taxAccount,
          taxCode: r.code.code,
          vatKz: taxKz,
          vatBaseCents: taxKz === null ? null : -d.netEur,
          settlesEntryId: settles,
        }),
      );
    }
    lines.push(signedLine(d.grossEur, true, { accountNumber: plan.debtor, customerId: doc.customerId, settlesEntryId: settles }));
  }

  const day = berlinDay(doc.issueDate);
  return {
    origin: "INVOICE",
    originId: doc.id,
    documentDate: day,
    bookingDate: day,
    text: journalText(plan.bookingText),
    lines: compact(lines),
  };
}
