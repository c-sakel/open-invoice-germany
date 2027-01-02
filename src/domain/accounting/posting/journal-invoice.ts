/**
 * Buchungsregel Ausgangsrechnung -> Journal (rein): aus dem Belegplan des Buchungskerns (`planOutgoingDocument`)
 * entsteht ein Journal-Entwurf oder ein Grund, warum nicht automatisch gebucht wird (nie geraten).
 *
 * Je Steuergruppe: Forderungen an Erlöse (bzw. erhaltene Anzahlungen) und Umsatzsteuer.
 * - Soll (§ 13 Abs. 1 Nr. 1 lit. a UStG): Steuer auf `VAT_OUT_<satz>`, Kennzahl der Bemessungsgrundlage an der Steuerzeile.
 * - Ist (§ 20 UStG): Steuer auf `VAT_OUT_NOT_DUE_<satz>` ohne Kennzahl; die Kennzahl entsteht erst mit der Umbuchung
 *   bei Zahlungseingang (`tax-transfer.ts`).
 * - Abschlagsrechnung: auch bei Soll wie Ist (Steuer „nicht fällig“, Kennzahl erst mit der Umbuchung je Zahlungseingang),
 *   weil die Steuer auf Anzahlungen erst mit der Vereinnahmung entsteht (§ 13 Abs. 1 Nr. 1 lit. a Satz 4 UStG).
 * - Steuerfreie Gruppen: keine Steuerzeile, Kennzahl an der Erlöszeile (beide Versteuerungsarten).
 * - One-Stop-Shop (`group.oss`, § 18j UStG): Steuer des Kundenlands auf `OSS_TAX_<art>`, unabhängig von Soll und Ist (§ 13 Abs. 1
 *   Nr. 1 Buchst. g UStG: Entstehung mit der Leistung), nie mit Kennzahl; das Netto steht in Kennzahl 45 an der Erlöszeile.
 * - Rundungsbetrag (BT-114): ohne Steuerschlüssel und Kennzahl auf seinem Konto; die Forderung ist der Zahlbetrag.
 * - Gutschrift/Storno (negative Gruppen): Seiten getauscht, Bemessungsgrundlage negativ. Mit korrigierter Rechnung folgt
 *   die Gutschrift deren Steuerkonten (fällig oder nicht fällig, unabhängig von der Versteuerungsart ihres eigenen Jahres)
 *   und gleicht die Rechnungsbuchung aus (`settlesEntryId`), damit Skonto und Umbuchung nur den verbleibenden Teil erfassen.
 *   Ist für die Rechnung schon Steuer umgebucht, bleibt die Gutschrift blockiert (IST_CREDIT_AFTER_PAYMENT, Klärung von Hand).
 * - Abzüge der Schlussrechnung: erhaltene Anzahlungen und Steuer an Forderungen (Netto/Steuer aus dem Snapshot der
 *   Abschlagsrechnung; fehlt die Aufteilung, wird nicht gebucht). Bei Soll wird zusätzlich die Steuer der abgezogenen
 *   Abschlagsrechnungen, die bis zur Schlussrechnung noch nicht umgebucht ist (unbezahlter Teil), mit der Schlussrechnung
 *   fällig: eigene Umbuchung (Herkunft `TAX_TRANSFER`, `originId` = Schlussrechnung), die die Abschlagsbuchung ausgleicht.
 */
import type { DocInput, OutgoingDocPlan } from "./outgoing";
import { mulDivRoundHalfUp } from "@/lib/money";
import { formatTaxRate } from "@/lib/tax-rate";
import { outgoingTaxCode } from "@/domain/accounting/tax-code/outgoing";
import { taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import type { OssKind } from "@/domain/oss/classify";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import {
  account,
  baseKz,
  berlinDay,
  blocked,
  compact,
  creditSigned,
  isBlocked,
  isSkipped,
  journalText,
  notDueKey,
  outputTaxAccounts,
  signedLine,
  skipped,
  vatOutKey,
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
  /** Steuerschlüssel je Erlöskonto (Kontenplan); entscheidet bei Regelbesteuerung ohne Steuer über Kennzahl und Fall. */
  accountTaxCodes?: ReadonlyMap<number, string>;
  /**
   * Nur Gutschrift/Storno mit korrigierter Rechnung: deren Rechnungsbuchung (null = nicht gebucht) und ob die
   * korrigierte Rechnung vor dem Buchführungsbeginn liegt.
   */
  corrected?: { ledger: InvoiceLedger | null; beforeStart: boolean } | null;
  /**
   * Nur Schlussrechnung: abgezogene Abschlagsrechnungen je Id (Rechnungsbuchung, null = nicht gebucht; vor dem
   * Buchführungsbeginn ja/nein). Wird nur bei Soll ausgewertet.
   */
  downpayments?: ReadonlyMap<string, { ledger: InvoiceLedger | null; beforeStart: boolean }>;
}

interface ResolvedTax {
  code: TaxCode;
  /** Konto der Steuerzeile; null bei steuerfreien Gruppen oder Steuer 0. */
  taxAccount: number | null;
}

/** Steuerschlüssel und Steuerkonto einer Gruppe (oder eines Abzugs). */
function resolveTax(scheme: string, category: string, rate: number, taxEur: number, taxation: Taxation, accounts: SystemAccounts, accountTaxCode: string | null): ResolvedTax | PostingBlocked {
  const code = outgoingTaxCode(scheme, category, rate, accountTaxCode);
  if (code === null) {
    if (scheme === "REGULAR" && category === "S" && rate > 0) {
      return blocked("MISSING_TAX_ACCOUNT", `Für den Steuersatz ${formatTaxRate(rate)} % gibt es kein Umsatzsteuerkonto, von Hand buchen`);
    }
    return blocked("MANUAL_REQUIRED", `Steuerfall ${scheme} ${category} ${formatTaxRate(rate)} % ist nicht automatisch buchbar, von Hand buchen`);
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
      taxation === "SOLL" ? `Kein Umsatzsteuerkonto für ${formatTaxRate(rate)} % eingerichtet` : `Kein Konto „Umsatzsteuer nicht fällig“ für ${formatTaxRate(rate)} % eingerichtet`,
    );
  }
  return { code, taxAccount: n };
}

/** One-Stop-Shop: eigener Schlüssel und eigenes Steuerkonto je Art, ohne Unterschied zwischen Soll und Ist. */
function resolveOssTax(kind: OssKind, taxEur: number, accounts: SystemAccounts): ResolvedTax | PostingBlocked {
  const code = taxCodeByValue(kind === "GOODS" ? "OSS_LIEFERUNG" : "OSS_LEISTUNG")!;
  if (taxEur === 0) return { code, taxAccount: null };
  const n = code.taxAccountKey === null ? null : account(accounts, code.taxAccountKey);
  return n === null ? blocked("MISSING_TAX_ACCOUNT", "Ein Konto für den One-Stop-Shop fehlt im Kontenplan") : { code, taxAccount: n };
}

function isResolved(v: ResolvedTax | PostingBlocked): v is ResolvedTax {
  return "code" in v;
}

/**
 * Steuerkonten einer gespeicherten Rechnungsbuchung: „nicht fällig“ (IST) oder fällig (SOLL); null ohne Steuerzeile.
 * Maßgeblich sind die Steuerzeilen der Buchung selbst, nicht die Versteuerungsart des aktuellen Jahres.
 */
export function ledgerTaxation(ledger: Pick<InvoiceLedger, "lines">, accounts: SystemAccounts): Taxation | null {
  const notDue = new Set<number>();
  for (const rate of [1900, 700]) {
    const k = notDueKey(rate);
    const n = k === null ? null : account(accounts, k);
    if (n !== null) notDue.add(n);
  }
  const taxAccounts = outputTaxAccounts(accounts);
  let soll = false;
  for (const l of ledger.lines) {
    if (l.taxCode === null || !taxAccounts.has(l.accountNumber)) continue;
    if (notDue.has(l.accountNumber)) return "IST";
    soll = true;
  }
  return soll ? "SOLL" : null;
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

  // Steuerkonten dieser Buchung: Abschläge immer „nicht fällig“ (Mindest-Istversteuerung), Gutschriften wie die
  // korrigierte Rechnungsbuchung, sonst nach der Versteuerungsart des Jahres.
  let mode: Taxation = doc.type === "DOWNPAYMENT" ? "IST" : taxation;
  let settles: string | null = null;
  if (doc.type === "CREDIT_NOTE" && input.corrected) {
    const c = input.corrected;
    if (c.ledger === null) {
      if (!c.beforeStart) return blocked("DEPENDENCY", "Die korrigierte Rechnung ist noch nicht gebucht");
      // Vor dem Buchführungsbeginn: bei Ist unbekannt, ob die Steuer schon fällig war; bei Soll ist sie es.
      if (taxation === "IST") return blocked("PRE_START_INVOICE", "Gutschrift auf eine Rechnung vor dem Buchführungsbeginn (Ist-Versteuerung), von Hand buchen");
      mode = "SOLL";
    } else {
      mode = ledgerTaxation(c.ledger, accounts) ?? mode;
      if (mode === "IST" && hasTransferredTax(c.ledger)) {
        return blocked("IST_CREDIT_AFTER_PAYMENT", "Gutschrift auf eine Rechnung, deren Steuer bereits umgebucht ist, von Hand klären");
      }
      settles = c.ledger.entryId;
    }
  }

  const lines: (JournalLineDraft | null)[] = [];
  // Der Rundungsbetrag steht in der ersten Forderungszeile: eine Rechnung mit einem Steuersatz hat genau eine Forderung.
  const rounding = plan.rounding?.cents ?? 0;
  for (const [i, g] of plan.groups.entries()) {
    const r = g.oss ? resolveOssTax(g.oss, g.taxEur, accounts) : resolveTax(plan.taxScheme, g.taxCategory, g.taxRate, g.taxEur, mode, accounts, input.accountTaxCodes?.get(g.account) ?? null);
    if (!isResolved(r)) return r;
    const kz = baseKz(r.code);
    const netKz = kzOnNet(r.code, g.taxEur) ? kz : null;
    const taxKz = mode === "SOLL" && !g.oss ? kz : null;
    lines.push(signedLine(g.grossEur + (i === 0 ? rounding : 0), false, { accountNumber: plan.debtor, customerId: doc.customerId, settlesEntryId: settles }));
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

  if (plan.rounding) lines.push(signedLine(rounding, true, { accountNumber: plan.rounding.account, settlesEntryId: settles }));

  for (const d of plan.deductions) {
    if (d.netEur === null || d.taxEur === null) {
      return blocked("MANUAL_REQUIRED", "Abzug einer Abschlagsrechnung ohne Aufteilung in Netto und Steuer, von Hand buchen");
    }
    const r = d.oss ? resolveOssTax(d.oss, d.taxEur, accounts) : resolveTax(plan.taxScheme, d.taxCategory, d.taxRate, d.taxEur, mode, accounts, input.accountTaxCodes?.get(d.account) ?? null);
    if (!isResolved(r)) return r;
    const kz = baseKz(r.code);
    const netKz = kzOnNet(r.code, d.taxEur) ? kz : null;
    const taxKz = mode === "SOLL" && !d.oss ? kz : null;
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

type BookPlan = Extract<OutgoingDocPlan, { kind: "BOOK" }>;

/**
 * Soll-Schlussrechnung: Umbuchung der Steuer abgezogener Abschlagsrechnungen, die noch auf „nicht fällig“ steht
 * (unbezahlter Teil), auf „Umsatzsteuer“ mit Kennzahl; die Zeilen gleichen die Abschlagsbuchung aus, damit deren
 * spätere Zahlung nichts mehr umbucht. Je Abzug höchstens dessen Steuer; Bemessungsgrundlage = noch nicht gemeldete
 * Basis der Abschlagsbuchung (anteilig, wenn der Abzug kleiner ist als der Rest). null = nichts umzubuchen.
 */
function deductionTransfer(input: InvoiceJournalInput, plan: BookPlan, day: Date): JournalEntryDraft | null | PostingBlocked {
  if (input.taxation !== "SOLL" || plan.deductions.length === 0) return null;
  const { accounts } = input;
  const taxAccounts = outputTaxAccounts(accounts);
  const lines: JournalLineDraft[] = [];
  for (const d of plan.deductions) {
    // Steuer des Kundenlands stand nie auf „nicht fällig“.
    if (d.taxEur === null || d.taxEur <= 0 || d.oss) continue;
    const code = outgoingTaxCode(plan.taxScheme, d.taxCategory, d.taxRate);
    if (code === null || code.rateBasisPoints === 0) continue;
    if (d.downpaymentInvoiceId === undefined) return blocked("MANUAL_REQUIRED", "Abzug ohne Verweis auf die Abschlagsrechnung, von Hand buchen");
    const ref = input.downpayments?.get(d.downpaymentInvoiceId);
    if (!ref || ref.ledger === null) {
      // Vor dem Buchführungsbeginn: die Steuer des Abschlags lief über die bisherige Buchführung.
      if (ref?.beforeStart) continue;
      return blocked("DEPENDENCY", "Die abgezogene Abschlagsrechnung ist noch nicht gebucht");
    }
    const ndKey = notDueKey(code.rateBasisPoints);
    const notDue = ndKey === null ? null : account(accounts, ndKey);
    if (notDue === null) continue;
    const flows = [...ref.ledger.lines, ...ref.ledger.settling];
    const rest = flows.filter((f) => f.accountNumber === notDue && f.taxCode === code.code).reduce((s, f) => s + creditSigned(f), 0);
    if (rest <= 0) continue;
    const voKey = vatOutKey(code.rateBasisPoints);
    const vatOut = voKey === null ? null : account(accounts, voKey);
    if (vatOut === null) return blocked("MISSING_TAX_ACCOUNT", `Kein Umsatzsteuerkonto für ${formatTaxRate(d.taxRate)} % eingerichtet`);
    const tax = Math.min(rest, d.taxEur);
    const netOpen = flows.filter((f) => f.taxCode === code.code && !taxAccounts.has(f.accountNumber)).reduce((s, f) => s + creditSigned(f), 0);
    const reported = ref.ledger.settling
      .filter((f) => f.origin === "TAX_TRANSFER" && f.accountNumber === vatOut && f.taxCode === code.code)
      .reduce((s, f) => s + (f.vatBaseCents ?? 0), 0);
    const openBase = Math.max(0, netOpen - reported);
    const base = tax === rest ? openBase : mulDivRoundHalfUp(openBase, tax, rest);
    const kz = baseKz(code);
    const settles = ref.ledger.entryId;
    lines.push(
      { accountNumber: notDue, side: "D", amountCents: tax, taxCode: code.code, settlesEntryId: settles },
      { accountNumber: vatOut, side: "C", amountCents: tax, taxCode: code.code, vatKz: kz, vatBaseCents: kz === null ? null : base, settlesEntryId: settles },
    );
  }
  if (lines.length === 0) return null;
  return {
    origin: "TAX_TRANSFER",
    originId: input.doc.id,
    documentDate: day,
    bookingDate: day,
    text: journalText(`Umbuchung USt Abschläge ${plan.bookingText}`),
    lines,
  };
}

/**
 * Buchungen einer festgeschriebenen Ausgangsrechnung in Schreibreihenfolge: Rechnungsbuchung und, bei einer
 * Soll-Schlussrechnung mit noch nicht umgebuchter Abschlagssteuer, deren Umbuchung (gleiche Transaktion).
 */
export function journalInvoiceEntries(input: InvoiceJournalInput): { entries: JournalEntryDraft[] } | PostingBlocked | PostingSkipped {
  const entry = journalInvoiceEntry(input);
  if (isBlocked(entry) || isSkipped(entry)) return entry;
  const plan = input.plan;
  if (plan.kind !== "BOOK") return { entries: [entry] };
  const transfer = deductionTransfer(input, plan, entry.bookingDate);
  if (isBlocked(transfer)) return transfer;
  return { entries: transfer === null ? [entry] : [entry, transfer] };
}
