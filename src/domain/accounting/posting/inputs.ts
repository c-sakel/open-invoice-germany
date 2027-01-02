/**
 * Eingaben des Buchungslaufs (nur lesend, innerhalb der Transaktion des Laufs): Belege und Zahlungen ueber die Ladefunktionen
 * des Buchungskerns (`export/datev/load.ts`), Kontenzuordnung und Geldkonten aus den DATEV-Einstellungen, Systemkonten aus dem
 * Kontenplan, Rechnungsbuchung samt ausgleichender Zeilen aus dem Journal. Daraus entstehen ueber die Buchungsregeln
 * (`journal-invoice.ts`, `journal-payment.ts`, `tax-transfer.ts`) Journal-Entwuerfe oder ein Grund (blockiert/uebergangen).
 *
 * Grundtexte (`reasonText`) sind kurz und fest: keine Belegnummern, Kundennamen oder Betraege (sichtbar in REST/MCP).
 */
import type { Prisma } from "@/generated/prisma/client";
import { berlinYear } from "@/lib/berlin-time";
import { normalizeIban } from "@/lib/iban";
import { getDatevSettings } from "@/domain/export/datev/settings";
import { loadDocInputs, loadPaymentInputs } from "@/domain/export/datev/load";
import { POSTING_REASON_TEXT } from "@/domain/accounting/constants";
import { datevTemplateRows } from "@/domain/export/datev/templates";
import { isSystemKey, type SystemKey } from "@/domain/accounting/chart/system-keys";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import {
  docItemKey,
  mappedRounding,
  mappingLookup,
  paymentItemKey,
  planOutgoingDocument,
  planOutgoingPayments,
  type MappingLookup,
  type OutgoingDocPlan,
  type OutgoingPaymentPlan,
  type PaymentInput,
  type PostingContext,
  type PostingIssue,
} from "./outgoing";
import {
  berlinDay,
  blocked,
  isBlocked,
  creditSigned,
  isSkipped,
  notDueKey,
  skipped,
  type InvoiceLedger,
  type LedgerLine,
  type PostingBlocked,
  type PostingSkipped,
  type SettlingLine,
  type SystemAccounts,
  type Taxation,
} from "./journal-common";
import type { PostingOrigin } from "./enqueue";
import { attachOss, ossAccountsOf } from "./oss";
import { journalInvoiceEntries } from "./journal-invoice";
import { journalPaymentEntries } from "./tax-transfer";

type Tx = Prisma.TransactionClient;

/** Kontenquellen einer Firma fuer einen Lauf (je Aufgabe neu gelesen, damit Korrekturen sofort wirken). */
export interface PostingEnvironment {
  bookkeepingStart: Date | null;
  accounts: SystemAccounts;
  /** Steuerschluessel der Erloeskonten (Kontenplan). */
  accountTaxCodes: ReadonlyMap<number, string>;
  context: PostingContext;
}

/**
 * Ergebnis der Planung einer Aufgabe: Entwuerfe in Schreibreihenfolge (erster = Buchung der Herkunft) und die
 * Postenschluessel (`doc:<id>`/`pay:<id>`), die diese Buchungen abdecken (Herkunft zuerst, dazu ein vom Kern
 * gefaltetes Skonto) — Grundlage der Altexport-Markierung.
 */
export type PostingPlan = { entries: JournalEntryDraft[]; coveredKeys: string[] } | PostingBlocked | PostingSkipped;

const LINE_SELECT = { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true } as const;

/** Systemkonten (nicht archiviert) aus dem Kontenplan der Firma; je Schluessel die kleinste Kontonummer. */
export async function loadSystemAccounts(tx: Tx, orgId: string): Promise<Partial<Record<SystemKey, number>>> {
  const ledgerRows = await tx.ledgerAccount.findMany({
    where: { orgId, systemKey: { not: null }, archived: false },
    select: { systemKey: true, number: true },
    orderBy: { number: "asc" },
  });
  const accounts: Partial<Record<SystemKey, number>> = {};
  for (const r of ledgerRows) {
    if (r.systemKey !== null && isSystemKey(r.systemKey) && accounts[r.systemKey] === undefined) accounts[r.systemKey] = r.number;
  }
  return accounts;
}

/**
 * Konto fuer den Rundungsbetrag (BT-114): laut Kontenzuordnung, sonst der Vorschlag des Kontenrahmens („Sonstige Erträge“),
 * sofern dieses Erloeskonto im Kontenplan steht. null = kein Konto, der Beleg bleibt Handarbeit.
 */
async function loadRoundingAccount(tx: Tx, orgId: string, chart: string | null, mapping: MappingLookup): Promise<PostingContext["rounding"]> {
  const mapped = mappedRounding(mapping);
  if (mapped !== null) return mapped;
  if (chart !== "SKR03" && chart !== "SKR04") return null;
  const number = datevTemplateRows(chart).find((r) => r.kind === "ROUNDING")?.account ?? null;
  if (number === null) return null;
  const row = await tx.ledgerAccount.findFirst({ where: { orgId, number, kind: "REVENUE", archived: false }, select: { number: true } });
  return row === null ? null : { account: row.number, buKey: null };
}

export async function loadPostingEnvironment(tx: Tx, orgId: string): Promise<PostingEnvironment> {
  const datev = await getDatevSettings(orgId, tx);
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true, chart: true } });
  const mappingRows = await tx.datevAccountMapping.findMany({ where: { orgId }, select: { kind: true, key: true, account: true, buKey: true } });
  const mapping = mappingLookup(mappingRows);
  const accounts = await loadSystemAccounts(tx, orgId);
  const receivables = accounts.RECEIVABLES ?? null;
  // Geldkonten je Bankkonto (IBAN): nur aktive Konten; Buchungen auf archivierte Konten werden zu MISSING_BANK_LINK.
  const ibanRows = await tx.ledgerAccount.findMany({ where: { orgId, iban: { not: null } }, select: { iban: true, number: true, archived: true } });
  const bankByIban = new Map<string, number>();
  const bankArchivedIbans = new Set<string>();
  for (const r of ibanRows) {
    if (r.iban === null) continue;
    if (r.archived) bankArchivedIbans.add(r.iban);
    else bankByIban.set(r.iban, r.number);
  }
  const coded = await tx.ledgerAccount.findMany({ where: { orgId, kind: "REVENUE", archived: false, defaultTaxCode: { not: null } }, select: { number: true, defaultTaxCode: true } });
  return {
    bookkeepingStart: settings?.bookkeepingStart ?? null,
    accounts,
    accountTaxCodes: new Map(coded.map((r) => [r.number, r.defaultTaxCode ?? ""])),
    context: {
      mapping,
      rounding: await loadRoundingAccount(tx, orgId, settings?.chart ?? null, mapping),
      bank: datev.bankAccount,
      cash: datev.cashAccount,
      transit: accounts.TRANSIT ?? null,
      // Journal: Sammelkonto Forderungen (Kunde als Snapshot an der Zeile), keine Personenkonten.
      debtorOf: () => receivables,
      bankByIban,
      bankArchivedIbans,
      oss: ossAccountsOf(accounts),
    },
  };
}

function narrowSide(side: string): "D" | "C" {
  return side === "C" ? "C" : "D";
}

/**
 * Einnahmen ohne eigene Rechnung buchen mit eigener Herkunft (INCOME, INCOME_PAYMENT), aber nach denselben Regeln wie
 * Rechnungen: fuer die Regeln heissen ihre ausgleichenden Zeilen wie die der Rechnungen.
 */
const RULE_ORIGIN: Readonly<Record<string, string>> = { INCOME: "INVOICE", INCOME_PAYMENT: "PAYMENT" };

/** Aktive Rechnungsbuchung (Herkunft INVOICE bzw. INCOME, weder Storno noch storniert) mit allen ausgleichenden Zeilen; null = nicht gebucht. */
export async function loadInvoiceLedger(tx: Tx, orgId: string, invoiceId: string, origin: "INVOICE" | "INCOME" = "INVOICE"): Promise<InvoiceLedger | null> {
  const entry = await tx.journalEntry.findFirst({
    where: { orgId, origin, originId: invoiceId, reversesEntryId: null, reversedBy: { is: null } },
    select: { id: true, lines: { select: LINE_SELECT, orderBy: { lineNo: "asc" } } },
  });
  if (!entry) return null;
  const settlingRows = await tx.journalLine.findMany({
    where: { orgId, settlesEntryId: entry.id },
    select: { ...LINE_SELECT, entryId: true, entry: { select: { origin: true, originId: true } } },
    orderBy: [{ entryId: "asc" }, { lineNo: "asc" }],
  });
  const lines: LedgerLine[] = entry.lines.map((l) => ({ ...l, side: narrowSide(l.side) }));
  const settling: SettlingLine[] = settlingRows.map((l) => ({
    accountNumber: l.accountNumber,
    side: narrowSide(l.side),
    amountCents: l.amountCents,
    taxCode: l.taxCode,
    vatKz: l.vatKz,
    vatBaseCents: l.vatBaseCents,
    entryId: l.entryId,
    origin: RULE_ORIGIN[l.entry.origin] ?? l.entry.origin,
    originId: l.entry.originId,
  }));
  return { entryId: entry.id, lines, settling };
}

/** Gibt es fuer die Herkunft schon eine aktive (nicht stornierte) Buchung? Liefert deren Id. */
export async function findActiveEntry(tx: Tx, orgId: string, origin: PostingOrigin | "TAX_TRANSFER", originId: string): Promise<string | null> {
  const e = await tx.journalEntry.findFirst({
    where: { orgId, origin, originId, reversesEntryId: null, reversedBy: { is: null } },
    select: { id: true },
  });
  return e?.id ?? null;
}

/**
 * Zahlung bereits gebucht (Fremdpfad), aber ohne Umbuchung, obwohl die Rechnung bei Ist-Versteuerung Steuer auf
 * „nicht faellig“ fuehrt? Dann darf die Aufgabe nicht als erledigt gelten (USt-Faelligkeit fehlte sonst).
 */
export async function istTransferMissing(tx: Tx, orgId: string, paymentId: string, origin: "PAYMENT" | "INCOME_PAYMENT" = "PAYMENT"): Promise<boolean> {
  if (await findActiveEntry(tx, orgId, "TAX_TRANSFER", paymentId)) return false;
  let ledger: InvoiceLedger | null;
  if (origin === "INCOME_PAYMENT") {
    const row = await tx.externalIncomePayment.findFirst({ where: { id: paymentId, orgId }, select: { incomeId: true } });
    ledger = row ? await loadInvoiceLedger(tx, orgId, row.incomeId, "INCOME") : null;
  } else {
    const payment = await tx.payment.findFirst({ where: { id: paymentId, invoice: { orgId } }, select: { invoiceId: true } });
    ledger = payment ? await loadInvoiceLedger(tx, orgId, payment.invoiceId) : null;
  }
  if (!ledger) return false;
  const notDue = await tx.ledgerAccount.findMany({
    where: { orgId, systemKey: { in: ["VAT_OUT_NOT_DUE_19", "VAT_OUT_NOT_DUE_7"] } },
    select: { number: true },
  });
  const numbers = new Set(notDue.map((a) => a.number));
  return ledger.lines.some((l) => numbers.has(l.accountNumber));
}

export function beforeStart(day: Date, start: Date | null): boolean {
  return start !== null && day.getTime() < start.getTime();
}

const ISSUE_TEXT: Readonly<Record<PostingIssue["code"], string>> = {
  MISSING_MAPPING: "Kontenzuordnung fehlt",
  MISSING_TRANSIT: "Geldtransitkonto fehlt",
  MISSING_BANK: "Kein Bankkonto eingestellt",
  MISSING_BANK_LINK: "Bankkonto ohne Geldkonto",
  MISSING_DEBTOR: "Kein Forderungskonto eingerichtet",
};

/** Fester Grundtext aus den Meldungen des Kerns: nur Code-Texte und Zuordnungsschluessel, nie Belegnummern. */
export function issuesReasonText(issues: readonly PostingIssue[]): string {
  const parts: string[] = [];
  for (const i of issues) {
    const t = i.key ? `${ISSUE_TEXT[i.code]} (${i.key})` : ISSUE_TEXT[i.code];
    if (!parts.includes(t)) parts.push(t);
  }
  return parts.length > 0 ? parts.join("; ") : "Kontenzuordnung unvollständig";
}

/** Grund des Kerns fuer Handbuchung ohne Klammerangaben (Betraege, Belegnummern). */
export function manualReasonText(reason: string): string {
  const t = reason.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").replace(/\s+,/g, ",").trim();
  return t.length > 0 ? t : "Von Hand buchen";
}

/** Ersetzt Texte, die aus Meldungen des Kerns stammen (MANUAL, ISSUES), durch feste Grundtexte. */
export function safeReason<T>(result: T | PostingBlocked, plan: OutgoingDocPlan | OutgoingPaymentPlan): T | PostingBlocked {
  if (!isBlocked(result)) return result;
  if (plan.kind === "MANUAL" && result.reasonCode === "MANUAL_REQUIRED") return blocked("MANUAL_REQUIRED", manualReasonText(plan.reason));
  if (plan.kind === "ISSUES" && result.reasonCode === "MISSING_MAPPING") {
    // Bankkonto ohne Geldkonto hat einen eigenen Grund (Klaerung: Geldkonto zuordnen, dann erneut versuchen).
    if (plan.issues.some((i) => i.code === "MISSING_BANK_LINK")) return blocked("MISSING_BANK_LINK", POSTING_REASON_TEXT.MISSING_BANK_LINK);
    return blocked("MISSING_MAPPING", issuesReasonText(plan.issues));
  }
  return result;
}

/**
 * Ausweichdatum der Aufgabe (geschlossener Monat): Buchungsdatum aller Entwuerfe, auch der Umbuchung (`TAX_TRANSFER`);
 * das Belegdatum bleibt unveraendert. Ohne Ausweichdatum unveraendert.
 */
export function withBookingDateOverride(plan: PostingPlan, override: Date | null): PostingPlan {
  if (override === null || !("entries" in plan)) return plan;
  const day = berlinDay(override);
  return { ...plan, entries: plan.entries.map((e) => ({ ...e, bookingDate: day })) };
}

/** Buchung einer festgeschriebenen Ausgangsrechnung (auch Gutschrift, Storno, Abschlag, Schluss). */
export async function planInvoiceTask(tx: Tx, orgId: string, invoiceId: string, env: PostingEnvironment): Promise<PostingPlan> {
  const [doc] = await loadDocInputs(tx, orgId, [invoiceId]);
  if (!doc) return blocked("INTERNAL", "Beleg nicht gefunden oder nicht festgeschrieben");
  const day = berlinDay(doc.issueDate);
  if (beforeStart(day, env.bookkeepingStart)) return skipped("BEFORE_START");
  const year = berlinYear(day);
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true } });
  if (!fy) return blocked("FISCAL_YEAR_MISSING", `Für ${year} ist kein Geschäftsjahr angelegt`);
  const taxation: Taxation = fy.taxation === "IST" ? "IST" : "SOLL";

  const ledgerRef = async (id: string): Promise<{ ledger: InvoiceLedger | null; beforeStart: boolean } | null> => {
    const row = await tx.invoice.findFirst({ where: { id, orgId }, select: { id: true, issueDate: true } });
    if (!row) return null;
    return { ledger: await loadInvoiceLedger(tx, orgId, row.id), beforeStart: beforeStart(berlinDay(row.issueDate), env.bookkeepingStart) };
  };

  let corrected: { ledger: InvoiceLedger | null; beforeStart: boolean } | null = null;
  if (doc.type === "CREDIT_NOTE") {
    const row = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, select: { correctsInvoiceId: true } });
    if (row?.correctsInvoiceId) corrected = await ledgerRef(row.correctsInvoiceId);
  }
  // One-Stop-Shop: einordnen, bevor die Kontenzuordnung geprüft wird (Nutzer sollen nie nach Konten für fremde Steuersätze suchen).
  const ossBlocked = await attachOss(tx, orgId, doc, env.accounts, corrected?.ledger ?? null);
  const plan = planOutgoingDocument(doc, env.context);
  if (ossBlocked && (plan.kind === "BOOK" || plan.kind === "ISSUES")) return ossBlocked;

  const downpayments = new Map<string, { ledger: InvoiceLedger | null; beforeStart: boolean }>();
  for (const d of doc.deductions) {
    if (d.downpaymentInvoiceId === undefined || downpayments.has(d.downpaymentInvoiceId)) continue;
    const ref = await ledgerRef(d.downpaymentInvoiceId);
    if (ref) downpayments.set(d.downpaymentInvoiceId, ref);
  }
  const result = journalInvoiceEntries({ doc, plan, taxation, accounts: env.accounts, accountTaxCodes: env.accountTaxCodes, corrected, downpayments });
  if (isSkipped(result)) return result;
  const safe = safeReason(result, plan);
  if (isBlocked(safe)) return safe;
  return { entries: safe.entries, coveredKeys: [docItemKey(invoiceId)] };
}

const PAYMENT_ROW = { id: true, amountCents: true, createdAt: true } as const;

/**
 * Gegenbuchung, die die Zahlung `originalId` vollstaendig aufhebt (kumulativ in Anlagereihenfolge), oder null.
 * Nur sie traegt die Gegenbuchung der zugehoerigen Skontozeile (`payment-reversal.ts`).
 */
async function completingReversalId(tx: Tx, orgId: string, originalId: string): Promise<string | null> {
  const original = await tx.payment.findFirst({ where: { id: originalId, invoice: { orgId } }, select: PAYMENT_ROW });
  if (!original) return null;
  const reversals = await tx.payment.findMany({
    where: { reversesPaymentId: originalId, kind: "REVERSAL", invoice: { orgId } },
    select: PAYMENT_ROW,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  let sum = 0;
  for (const r of reversals) {
    sum += Math.abs(r.amountCents);
    if (sum === Math.abs(original.amountCents)) return r.id;
  }
  return null;
}

/**
 * Zahlungszeilen, die mit `p` gemeinsam geplant werden muessen, damit der Kern Skonto faltet: zur Basiszahlung ihre
 * Skontozeile, zur Skontozeile ihre Basiszahlung (je gleiche Art; bei Gegenbuchungen die vollstaendig aufhebende).
 */
async function skontoPartnerIds(tx: Tx, orgId: string, p: PaymentInput): Promise<string[]> {
  const original = p.reversedOriginal ?? p;
  const reversal = p.kind === "REVERSAL";
  if (original.isSkonto) {
    const baseId = original.skontoForPaymentId;
    if (!baseId) return [];
    if (!reversal) return [baseId];
    const completing = await completingReversalId(tx, orgId, baseId);
    return completing ? [completing] : [];
  }
  if (!reversal) {
    const sk = await tx.payment.findFirst({
      where: { skontoForPaymentId: p.id, kind: "PAYMENT", invoice: { orgId } },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return sk ? [sk.id] : [];
  }
  const baseId = p.reversesPaymentId;
  if (!baseId || (await completingReversalId(tx, orgId, baseId)) !== p.id) return [];
  const skontoRows = await tx.payment.findMany({ where: { skontoForPaymentId: baseId, kind: "PAYMENT", invoice: { orgId } }, select: { id: true } });
  if (skontoRows.length === 0) return [];
  const skReversal = await tx.payment.findFirst({
    where: { reversesPaymentId: { in: skontoRows.map((s) => s.id) }, kind: "REVERSAL", invoice: { orgId } },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return skReversal ? [skReversal.id] : [];
}

/** Bereits gebuchte fruehere Gegenbuchungen derselben Originalzahlung (Betrag positiv), fuer die Rueckumbuchung bei Ist. */
async function priorReversalsOf(tx: Tx, orgId: string, p: PaymentInput): Promise<{ paymentId: string; cents: number }[]> {
  if (p.kind !== "REVERSAL" || !p.reversesPaymentId) return [];
  const others = await tx.payment.findMany({
    where: { reversesPaymentId: p.reversesPaymentId, kind: "REVERSAL", id: { not: p.id }, invoice: { orgId } },
    select: { id: true, amountCents: true },
  });
  if (others.length === 0) return [];
  const booked = await tx.journalEntry.findMany({
    where: { orgId, origin: "PAYMENT", originId: { in: others.map((o) => o.id) }, reversesEntryId: null, reversedBy: { is: null } },
    select: { originId: true },
  });
  const bookedIds = new Set(booked.map((b) => b.originId));
  return others.filter((o) => bookedIds.has(o.id)).map((o) => ({ paymentId: o.id, cents: Math.abs(o.amountCents) }));
}

/**
 * Ist der Abschlag `downpaymentId` bis zum Tag `day` in einer festgeschriebenen Schlussrechnung eines Soll-Jahres
 * abgerechnet? Dann ist seine Steuer mit der Schlussrechnung fällig geworden: eine Rückbelastung oder ein Skonto darf
 * nicht mehr auf „nicht fällig“ zurückbuchen (die Korrektur betrifft die Umsatzsteuer, Klärung von Hand).
 */
async function settledInSollFinal(tx: Tx, orgId: string, downpaymentId: string, day: Date): Promise<boolean> {
  const finals = await tx.finalInvoiceDeduction.findMany({
    where: { downpaymentInvoiceId: downpaymentId, finalInvoice: { orgId, status: { not: "DRAFT" }, number: { not: null } } },
    select: { finalInvoice: { select: { issueDate: true } } },
  });
  for (const f of finals) {
    const finalDay = berlinDay(f.finalInvoice.issueDate);
    if (finalDay.getTime() > day.getTime()) continue;
    const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinYear(finalDay) } }, select: { taxation: true } });
    if (fy?.taxation !== "IST") return true;
  }
  return false;
}

/**
 * Haengt an jede Zahlung (und ihre Originalzahlung) die IBAN des Bankkontos des zugeordneten Bankumsatzes (`BankMatch`);
 * nur noetig, wenn die Firma Geldkonten je IBAN fuehrt.
 */
async function attachBankIbans(tx: Tx, orgId: string, inputs: PaymentInput[], env: PostingEnvironment): Promise<void> {
  if ((env.context.bankByIban?.size ?? 0) === 0 && (env.context.bankArchivedIbans?.size ?? 0) === 0) return;
  const ids = new Set<string>();
  for (const p of inputs) {
    ids.add(p.id);
    if (p.reversedOriginal) ids.add(p.reversedOriginal.id);
  }
  const rows = await tx.bankMatch.findMany({
    where: { orgId, paymentId: { in: [...ids] } },
    select: { paymentId: true, transaction: { select: { accountIban: true } } },
  });
  // Mehrere Umsaetze je Zahlung: gleiche IBAN ist eindeutig, verschiedene IBANs nicht (nie raten).
  const ibansOf = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.paymentId === null) continue;
    const set = ibansOf.get(r.paymentId) ?? new Set<string>();
    set.add(normalizeIban(r.transaction.accountIban));
    ibansOf.set(r.paymentId, set);
  }
  const apply = (p: PaymentInput): void => {
    const set = ibansOf.get(p.id);
    p.bankIban = set && set.size === 1 ? ([...set][0] ?? null) : null;
    p.bankIbanAmbiguous = set !== undefined && set.size > 1;
  };
  for (const p of inputs) {
    apply(p);
    if (p.reversedOriginal) apply(p.reversedOriginal);
  }
}

/**
 * Zahlung vor dem Buchfuehrungsbeginn: das Geld lief ueber die bisherige Buchfuehrung, gebucht wird nichts. Liegt die
 * Rechnung danach und steht ihre Umsatzsteuer auf „nicht faellig“ (Ist-Versteuerung oder Abschlag), wuerde sie ohne diese
 * Zahlung nie faellig. Ob die Steuer schon gemeldet ist, weiss nur die bisherige Buchfuehrung: Klaerfall statt raten.
 */
async function planPaymentBeforeStart(tx: Tx, orgId: string, p: PaymentInput, invoice: { issueDate: Date; type: string }, env: PostingEnvironment): Promise<PostingBlocked | PostingSkipped> {
  const none = skipped("BEFORE_START");
  const day = berlinDay(invoice.issueDate);
  if (beforeStart(day, env.bookkeepingStart) || p.kind === "REVERSAL") return none;
  if (invoice.type !== "DOWNPAYMENT") {
    const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinYear(day) } }, select: { taxation: true } });
    if (fy?.taxation === "SOLL") return none;
  }
  // Vor dem Beginn ganz zurueckgebucht: nichts vereinnahmt.
  const reversals = await tx.payment.findMany({ where: { reversesPaymentId: p.id, kind: "REVERSAL", invoice: { orgId } }, select: { amountCents: true, paidAt: true } });
  const reversed = reversals.filter((r) => beforeStart(berlinDay(r.paidAt), env.bookkeepingStart)).reduce((s, r) => s + Math.abs(r.amountCents), 0);
  if (reversed >= Math.abs(p.amountCents)) return none;
  const ledger = await loadInvoiceLedger(tx, orgId, p.invoiceId);
  if (ledger === null) return blocked("DEPENDENCY", "Die Rechnung ist noch nicht gebucht");
  const notDue = new Set([1900, 700].map((rate) => env.accounts[notDueKey(rate)!]));
  const open = [...ledger.lines, ...ledger.settling].filter((l) => notDue.has(l.accountNumber)).reduce((s, l) => s + creditSigned(l), 0);
  return open <= 0 ? none : blocked("MANUAL_REQUIRED", PREPAID_TEXT);
}

export const PREPAID_TEXT =
  "Zahlung vor, Rechnung nach dem Buchführungsbeginn: Umsatzsteuer steht auf „nicht fällig“. Von Hand umbuchen (Datum ab Beginn) oder, falls schon gemeldet, ohne Buchung erledigen";

/** Buchung einer Zahlungszeile (Zahlung, Gegenbuchung, Skonto gefaltet) samt Umbuchung bei Ist. */
export async function planPaymentTask(tx: Tx, orgId: string, paymentId: string, env: PostingEnvironment): Promise<PostingPlan> {
  const [p] = await loadPaymentInputs(tx, orgId, [paymentId]);
  if (!p) return blocked("INTERNAL", "Zahlung nicht gefunden");
  const partners = await skontoPartnerIds(tx, orgId, p);
  const partnerInputs = await loadPaymentInputs(tx, orgId, partners);
  await attachBankIbans(tx, orgId, [p, ...partnerInputs], env);
  const [plan] = planOutgoingPayments([p, ...partnerInputs], env.context);
  if (plan.kind === "SKIP") return skipped(plan.reason);
  const invoice = await tx.invoice.findFirst({ where: { id: p.invoiceId, orgId }, select: { issueDate: true, type: true } });
  if (!invoice) return blocked("INTERNAL", "Rechnung zur Zahlung nicht gefunden");
  if (beforeStart(berlinDay(p.paidAt), env.bookkeepingStart)) return planPaymentBeforeStart(tx, orgId, p, invoice, env);
  if (invoice.type === "DOWNPAYMENT" && plan.kind === "BOOK" && (plan.reversal || (plan.skonto?.cents ?? 0) > 0)) {
    if (await settledInSollFinal(tx, orgId, p.invoiceId, berlinDay(p.paidAt))) {
      return blocked("MANUAL_REQUIRED", "Rückbelastung oder Skonto auf einen Abschlag, der in einer Schlussrechnung (Soll) abgerechnet ist, von Hand buchen");
    }
  }
  const ledger = await loadInvoiceLedger(tx, orgId, p.invoiceId);
  const result = journalPaymentEntries({
    payment: p,
    plan,
    invoice: { ledger, beforeStart: beforeStart(berlinDay(invoice.issueDate), env.bookkeepingStart) },
    accounts: env.accounts,
    priorReversals: await priorReversalsOf(tx, orgId, p),
  });
  if (isSkipped(result)) return result;
  const safe = safeReason(result, plan);
  if (isBlocked(safe)) return safe;
  return { entries: safe.entries, coveredKeys: plan.kind === "BOOK" ? [...plan.coveredKeys] : [paymentItemKey(p.id)] };
}

/**
 * Postenschluessel, die die Buchung einer Herkunft abdeckt: Beleg `doc:<id>`; Zahlung `pay:<id>` und, bei einer
 * Basiszahlung bzw. vollstaendig aufhebenden Gegenbuchung, die vom Journal hineingefaltete Skontozeile.
 */
export async function journalCoveredKeys(tx: Tx, orgId: string, origin: "INVOICE" | "PAYMENT", originId: string): Promise<string[]> {
  if (origin === "INVOICE") return [docItemKey(originId)];
  const keys = [paymentItemKey(originId)];
  const [p] = await loadPaymentInputs(tx, orgId, [originId]);
  if (!p || (p.reversedOriginal ?? p).isSkonto) return keys;
  for (const id of await skontoPartnerIds(tx, orgId, p)) keys.push(paymentItemKey(id));
  return keys;
}

/**
 * Buchung, in die der Kern eine Skontozeile faltet (Basiszahlung bzw. die vollstaendig aufhebende Gegenbuchung):
 * deren Zahlungs-Id; null, wenn `paymentId` keine Skontozeile ist oder kein Partner existiert.
 */
export async function skontoFoldTargetId(tx: Tx, orgId: string, paymentId: string): Promise<string | null> {
  const [p] = await loadPaymentInputs(tx, orgId, [paymentId]);
  if (!p || !(p.reversedOriginal ?? p).isSkonto) return null;
  const [target] = await skontoPartnerIds(tx, orgId, p);
  return target ?? null;
}
