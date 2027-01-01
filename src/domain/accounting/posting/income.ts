/**
 * Buchung von Einnahmen ohne eigene Rechnung (`ExternalIncome`) und ihrer Zahlungen.
 *
 * Es gelten dieselben Regeln wie fuer Ausgangsrechnungen (`journal-invoice.ts`, `journal-payment.ts`, `tax-transfer.ts`):
 * Forderung an Erloes und Umsatzsteuer, bei Ist-Versteuerung zuerst „nicht faellig“ und Umbuchung mit der Zahlung
 * (§ 20 UStG). Nur die Herkunft ist eine eigene (INCOME, INCOME_PAYMENT), damit Buchungen, Klaerung und Auswertungen auf
 * die Einnahme zeigen und nie auf eine eigene Rechnung.
 *
 * Steuerfall NONE (Zinsen, echter Zuschuss, Erstattung): Forderung an das Ertragskonto der Kategorie, ohne
 * Steuerschluessel und ohne Kennzahl.
 */
import type { Prisma } from "@/generated/prisma/client";
import { berlinYear } from "@/lib/berlin-time";
import { isOssActiveOn } from "@/domain/oss/classify";
import { loadOssConfig } from "@/domain/oss/config";
import { normalizeIban } from "@/lib/iban";
import { INCOME_KIND_SHORT, incomeCategoryKey, isIncomeKind } from "@/domain/income/types";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { beforeStart, loadInvoiceLedger, PREPAID_TEXT, safeReason, type PostingEnvironment, type PostingPlan } from "./inputs";
import { berlinDay, blocked, creditSigned, isBlocked, isSkipped, journalText, notDueKey, skipped, type Taxation } from "./journal-common";
import { journalInvoiceEntries } from "./journal-invoice";
import { docItemKey, paymentItemKey, planOutgoingDocument, planOutgoingPayments, type DocInput, type PaymentInput } from "./outgoing";
import { journalPaymentEntries } from "./tax-transfer";

type Tx = Prisma.TransactionClient;

const INCOME_SELECT = {
  id: true, kind: true, status: true, number: true, issueDate: true, dueDate: true, customerId: true, buyerName: true, buyerVatId: true, ossKind: true, deliveryDate: true, deliveryEnd: true, taxScheme: true,
  netCents: true, taxCents: true, grossCents: true, description: true, correctsId: true, originalSha256: true,
  customer: { select: { name: true } },
  corrects: { select: { number: true, issueDate: true } },
  lines: { select: { taxCategory: true, taxRate: true, netCents: true, taxCents: true }, orderBy: { position: "asc" } },
} as const satisfies Prisma.ExternalIncomeSelect;
type IncomeRow = Prisma.ExternalIncomeGetPayload<{ select: typeof INCOME_SELECT }>;

async function loadIncome(tx: Tx, orgId: string, id: string): Promise<(IncomeRow & { issueDate: Date }) | null> {
  const row = await tx.externalIncome.findFirst({ where: { id, orgId, status: "CONFIRMED" }, select: INCOME_SELECT });
  return row && row.issueDate !== null ? { ...row, issueDate: row.issueDate } : null;
}

const partnerOf = (r: IncomeRow): string => (r.buyerName ?? r.customer?.name ?? r.description ?? "").trim();
const labelOf = (kind: string): string => (isIncomeKind(kind) ? INCOME_KIND_SHORT[kind] : "Einnahme");
/** Nummer fuer Buchungstexte; ohne Rechnungsnummer die Art der Einnahme. */
const refOf = (r: IncomeRow): string => r.number ?? labelOf(r.kind);

function docInputOf(r: IncomeRow & { issueDate: Date }): DocInput {
  return {
    id: r.id,
    number: refOf(r),
    type: r.kind === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE",
    taxScheme: r.taxScheme ?? "",
    currency: "EUR",
    issueDate: r.issueDate,
    dueDate: r.dueDate,
    customerId: r.customerId ?? "",
    buyerName: partnerOf(r),
    buyerVatId: r.buyerVatId,
    correctsType: r.kind === "CREDIT_NOTE" ? "INVOICE" : null,
    correctsNumber: r.corrects?.number ?? null,
    isStorno: false,
    // Korrekturen sind mit positiven Betraegen gespeichert und mindern den Erloes.
    breakdown: r.lines.map((l) => (r.kind === "CREDIT_NOTE" ? { ...l, netCents: -l.netCents, taxCents: -l.taxCents } : l)),
    netTotalEurCents: null,
    taxTotalEurCents: null,
    fxRateMicros: null,
    fxRateSource: null,
    deductions: [],
    archiveSha256: r.originalSha256,
    grossTotalCents: r.kind === "CREDIT_NOTE" ? -r.grossCents : r.grossCents,
  };
}

/** Herkunft und Kunde der Einnahme statt der Rechnungsherkunft der gemeinsamen Regeln. */
function asIncome(entries: readonly JournalEntryDraft[], text?: string): JournalEntryDraft[] {
  return entries.map((e) => ({
    ...e,
    origin: e.origin === "INVOICE" ? "INCOME" : e.origin === "PAYMENT" ? "INCOME_PAYMENT" : e.origin,
    text: text !== undefined && e.origin === "INVOICE" ? text : e.text,
    lines: e.lines.map((l) => (l.customerId === "" ? { ...l, customerId: null } : l)),
  }));
}

export async function planIncomeTask(tx: Tx, orgId: string, incomeId: string, env: PostingEnvironment): Promise<PostingPlan> {
  const row = await loadIncome(tx, orgId, incomeId);
  if (!row) return blocked("INTERNAL", "Einnahme nicht gefunden oder nicht geprüft");
  const day = berlinDay(row.issueDate);
  if (beforeStart(day, env.bookkeepingStart)) return skipped("BEFORE_START");
  const year = berlinYear(day);
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true } });
  if (!fy) return blocked("FISCAL_YEAR_MISSING", `Für ${year} ist kein Geschäftsjahr angelegt`);
  const text = journalText([labelOf(row.kind), row.number, partnerOf(row)].filter((v) => v !== null && v !== "").join(" "));

  if (row.taxScheme === "NONE") {
    if (row.grossCents === 0) return skipped("EMPTY");
    const receivables = env.accounts.RECEIVABLES ?? null;
    if (receivables === null) return blocked("MISSING_MAPPING", "Kein Forderungskonto eingerichtet");
    const categoryKey = incomeCategoryKey(row.kind);
    const cat = await tx.bookingCategory.findFirst({ where: { orgId, key: categoryKey }, select: { archived: true, ledgerAccount: { select: { number: true } } } });
    const accountNumber = cat?.ledgerAccount?.number ?? null;
    if (accountNumber === null || cat?.archived) return blocked("MISSING_MAPPING", "Konto für sonstige Erträge fehlt");
    return {
      entries: [
        {
          origin: "INCOME",
          originId: row.id,
          documentDate: day,
          bookingDate: day,
          text,
          lines: [
            { accountNumber: receivables, side: "D", amountCents: row.grossCents, customerId: row.customerId },
            { accountNumber, side: "C", amountCents: row.grossCents, categoryKey },
          ],
        },
      ],
      coveredKeys: [docItemKey(incomeId)],
    };
  }

  const doc = docInputOf(row);
  if (row.ossKind !== null) {
    // Steuer des Kaeuferlands: dieselben Konten und dieselbe Meldung wie bei Rechnungen; eine Korrektur folgt ihrem Original.
    const kind = row.ossKind === "GOODS" ? "GOODS" : "SERVICE";
    if (row.kind !== "CREDIT_NOTE" && !isOssActiveOn(await loadOssConfig(orgId, tx), row.deliveryDate ?? row.issueDate)) return blocked("OSS_NOT_SET", "Steuersatz eines anderen EU-Lands: Nutzt du den One-Stop-Shop (OSS)?");
    if (!env.context.oss) return blocked("MISSING_TAX_ACCOUNT", "Ein Konto für den One-Stop-Shop fehlt im Kontenplan. Speichere die Einstellung zum One-Stop-Shop noch einmal");
    doc.oss = { parts: (_category, _rate, netCents, taxCents) => [{ kind, netCents, taxCents }], deductions: new Map() };
  }
  const plan = planOutgoingDocument(doc, env.context);
  const taxation: Taxation = fy.taxation === "IST" ? "IST" : "SOLL";
  const corrected =
    row.kind === "CREDIT_NOTE" && row.correctsId !== null
      ? {
          ledger: await loadInvoiceLedger(tx, orgId, row.correctsId, "INCOME"),
          beforeStart: row.corrects?.issueDate != null && beforeStart(berlinDay(row.corrects.issueDate), env.bookkeepingStart),
        }
      : null;
  const result = safeReason(journalInvoiceEntries({ doc, plan, taxation, accounts: env.accounts, accountTaxCodes: env.accountTaxCodes, corrected }), plan);
  if (isSkipped(result) || isBlocked(result)) return result;
  return { entries: asIncome(result.entries, text), coveredKeys: [docItemKey(incomeId)] };
}

const PAYMENT_SELECT = {
  id: true, incomeId: true, amountCents: true, skontoCents: true, paidAt: true, method: true, reversesPaymentId: true,
  bankAssignment: { select: { transaction: { select: { accountIban: true } } } },
} as const satisfies Prisma.ExternalIncomePaymentSelect;
type PaymentRow = Prisma.ExternalIncomePaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

/** Zahlung samt gefaltetem Skonto in der Form der Rechnungszahlungen. Bankzahlungen tragen die IBAN des Umsatzes. */
function paymentInputs(p: PaymentRow, original: PaymentRow | null, income: IncomeRow): PaymentInput[] {
  const base = (r: PaymentRow): PaymentInput => ({
    id: r.id,
    invoiceId: r.incomeId,
    invoiceNumber: refOf(income),
    invoiceCurrency: "EUR",
    customerId: income.customerId ?? "",
    buyerName: partnerOf(income),
    kind: "PAYMENT",
    amountCents: r.amountCents,
    paidAt: r.paidAt,
    method: r.method,
    provider: r.bankAssignment !== null ? "BANK" : r.method === "ONLINE" ? "SHOP" : null,
    reference: null,
    providerPaymentId: null,
    isSkonto: false,
    skontoForPaymentId: null,
    reversesPaymentId: null,
    bankIban: r.bankAssignment !== null ? normalizeIban(r.bankAssignment.transaction.accountIban) : null,
  });
  const skontoId = (r: PaymentRow): string => `${r.id}#skonto`;
  const skonto = (r: PaymentRow): PaymentInput => ({ ...base(r), id: skontoId(r), amountCents: r.skontoCents, isSkonto: true, skontoForPaymentId: r.id });
  if (original === null) return p.skontoCents > 0 ? [base(p), skonto(p)] : [base(p)];
  const reversal: PaymentInput = { ...base(p), kind: "REVERSAL", reversesPaymentId: original.id, reversedOriginal: base(original) };
  if (original.skontoCents === 0) return [reversal];
  return [reversal, { ...skonto(p), kind: "REVERSAL", amountCents: original.skontoCents, reversesPaymentId: skontoId(original), reversedOriginal: skonto(original) }];
}

export async function planIncomePaymentTask(tx: Tx, orgId: string, paymentId: string, env: PostingEnvironment): Promise<PostingPlan> {
  const p = await tx.externalIncomePayment.findFirst({ where: { id: paymentId, orgId }, select: PAYMENT_SELECT });
  if (!p) return blocked("INTERNAL", "Zahlung nicht gefunden");
  const income = await loadIncome(tx, orgId, p.incomeId);
  if (!income) return blocked("INTERNAL", "Einnahme zur Zahlung nicht gefunden");
  const original = p.reversesPaymentId === null ? null : await tx.externalIncomePayment.findFirst({ where: { id: p.reversesPaymentId, orgId }, select: PAYMENT_SELECT });
  if (p.reversesPaymentId !== null && original === null) return blocked("INTERNAL", "Ursprüngliche Zahlung nicht gefunden");

  const inputs = paymentInputs(p, original, income);
  const plan = planOutgoingPayments(inputs, env.context)[0]!;
  const ledger = await loadInvoiceLedger(tx, orgId, income.id, "INCOME");
  const incomeBefore = beforeStart(berlinDay(income.issueDate), env.bookkeepingStart);
  if (beforeStart(berlinDay(p.paidAt), env.bookkeepingStart)) {
    if (incomeBefore || p.reversesPaymentId !== null) return skipped("BEFORE_START");
    const reversed = await tx.externalIncomePayment.findFirst({ where: { orgId, reversesPaymentId: p.id }, select: { paidAt: true } });
    if (reversed && beforeStart(berlinDay(reversed.paidAt), env.bookkeepingStart)) return skipped("BEFORE_START");
    if (ledger === null) return blocked("DEPENDENCY", "Die Einnahme ist noch nicht gebucht");
    // Vorkasse vor dem Beginn: steht die Umsatzsteuer der Einnahme auf „nicht faellig“, muss ein Mensch entscheiden (wie bei Rechnungen).
    const notDue = new Set([1900, 700].map((rate) => env.accounts[notDueKey(rate)!]));
    const open = [...ledger.lines, ...ledger.settling].filter((l) => notDue.has(l.accountNumber)).reduce((s, l) => s + creditSigned(l), 0);
    return open <= 0 ? skipped("BEFORE_START") : blocked("MANUAL_REQUIRED", PREPAID_TEXT);
  }
  if (plan.kind === "SKIP") return skipped(plan.reason);
  const result = safeReason(
    journalPaymentEntries({ payment: inputs[0]!, plan, invoice: { ledger, beforeStart: incomeBefore }, accounts: env.accounts, priorReversals: [] }),
    plan,
  );
  if (isSkipped(result) || isBlocked(result)) return result;
  return { entries: asIncome(result.entries), coveredKeys: [paymentItemKey(p.id)] };
}
