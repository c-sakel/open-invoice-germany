/**
 * Serialisierer der schreibenden Buchhaltungsschnittstellen (Eingangsseite, Handbuchung, Perioden, Klaerung).
 * Geld nur als Integer-Cent, Tage als Berliner Kalendertag (JJJJ-MM-TT), Zeitstempel ISO 8601. Keine Freitexte
 * ausser den vom Aufrufer selbst gelieferten (Kontierungstext, Notiz).
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { iso } from "./common";
import { berlinDateKey } from "@/lib/berlin-time";
import type { ClarificationItem, ClarificationList, AddedAccountResult, IstCreditPreview, ManualResolutionResult } from "@/domain/accounting/clarify";
import type { BookIncomingResult, ReverseIncomingResult } from "@/domain/accounting/incoming/book";
import type { RecordIncomingPaymentResult, ReverseIncomingPaymentResult } from "@/domain/accounting/incoming/payment";
import type { IncomingAccountingView } from "@/domain/accounting/incoming/read";
import type { ManualEntryResult, ManualReverseResult } from "@/domain/accounting/manual-entry";
import type { ClosePeriodResult, PeriodView } from "@/domain/accounting/period";

const day = (d: Date) => berlinDateKey(d);

// ── Kontierung / Beleg ───────────────────────────────────────────────────────────────────────

export function serializeIncomingAccounting(v: IncomingAccountingView) {
  return {
    objectName: "IncomingAccounting" as const,
    id: v.id,
    enabled: v.enabled,
    docType: v.docType,
    status: v.status,
    header: { issueDate: v.header.issueDate ? day(v.header.issueDate) : null, grossCents: v.header.grossCents, currency: v.header.currency },
    fx: v.fx ? { currency: v.fx.currency, grossCents: v.fx.grossCents, rateMicros: v.fx.rateMicros, rateDate: v.fx.rateDate ? day(v.fx.rateDate) : null, source: v.fx.source as string } : null,
    allocation: {
      lines: v.allocation.lines.map((l) => ({
        lineNo: l.lineNo,
        categoryKey: l.categoryKey,
        netCents: l.netCents,
        taxCode: l.taxCode,
        taxCents: l.taxCents,
        text: l.text,
        source: l.source,
      })),
      updatedAt: iso(v.allocation.updatedAt),
      updatedBy: v.allocation.updatedBy,
    },
    suggestion: v.suggestion.map((s) => ({ categoryKey: s.categoryKey, netCents: s.netCents, taxCode: s.taxCode as string, taxCents: s.taxCents ?? null, text: s.text ?? null })),
    suggestionReason: v.suggestionReason,
    suggestedPaymentMethod: v.suggestedPaymentMethod
      ? { method: v.suggestedPaymentMethod.method as string, mode: v.suggestedPaymentMethod.mode as string, moneyAccountNumber: v.suggestedPaymentMethod.moneyAccountNumber }
      : null,
    booking: v.booking
      ? {
          entryId: v.booking.entryId,
          seq: v.booking.seq,
          fiscalYear: v.booking.fiscalYear,
          number: `${v.booking.seq}/${v.booking.fiscalYear}`,
          originKey: v.booking.originKey,
          documentDate: day(v.booking.documentDate),
          bookingDate: day(v.booking.bookingDate),
          mode: v.booking.mode,
          bookedAt: iso(v.booking.bookedAt),
          bookedBy: v.booking.bookedBy,
        }
      : null,
    openCents: v.openCents,
    openDirection: v.openDirection,
    payments: v.payments.map(serializeIncomingPaymentRow),
    blockers: [...v.blockers] as string[],
    reverseBlockers: [...v.reverseBlockers] as string[],
    hints: [...v.hints] as string[],
    skontoSuggestion: v.skontoSuggestion
      ? { until: v.skontoSuggestion.until, percentBp: v.skontoSuggestion.percentBp, discountCents: v.skontoSuggestion.discountCents, payCents: v.skontoSuggestion.payCents }
      : null,
  };
}

function serializeIncomingPaymentRow(p: IncomingAccountingView["payments"][number]) {
  return {
    id: p.id,
    amountCents: p.amountCents,
    skontoCents: p.skontoCents,
    fxDifferenceCents: p.fxDifferenceCents,
    paidAt: day(p.paidAt),
    moneyAccountNumber: p.moneyAccountNumber,
    journalEntryId: p.journalEntryId,
    reversesPaymentId: p.reversesPaymentId,
    active: p.active,
    note: p.note,
    createdBy: p.createdBy,
    createdAt: iso(p.createdAt),
  };
}

const fxDifferenceSchema = z.number().int().describe("Kursdifferenz eines Belegs in Fremdwährung: ausgeglichen, aber nicht gezahlt; negativ = mehr gezahlt als offen.");

export const paymentRowSchema = z.object({
  id: z.string(),
  amountCents: z.number().int(),
  skontoCents: z.number().int(),
  fxDifferenceCents: fxDifferenceSchema,
  paidAt: z.string().describe("Zahltag (JJJJ-MM-TT)."),
  moneyAccountNumber: z.number().int(),
  journalEntryId: z.string(),
  reversesPaymentId: z.string().nullable().describe("Gesetzt bei einer Storno-Zeile."),
  active: z.boolean().describe("Weder Storno noch storniert."),
  note: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string().nullable(),
});

export const incomingAccountingSchema = z.object({
  objectName: z.literal("IncomingAccounting"),
  id: z.string(),
  enabled: z.boolean().describe("Die Buchhaltung ist eingeschaltet."),
  docType: z.string(),
  status: z.string(),
  header: z.object({ issueDate: z.string().nullable(), grossCents: z.number().int().nullable(), currency: z.string().nullable() }).describe("Wirksame Kopfdaten; bei Fremdwährung mit Kurs in Euro."),
  fx: z
    .object({
      currency: z.string(),
      grossCents: z.number().int().describe("Betrag in der Belegwährung."),
      rateMicros: z.number().int().describe("Fremdwährung je Euro in Millionsteln (1,0840 = 1084000)."),
      rateDate: z.string().nullable(),
      source: z.string().describe("BMF_MONTHLY | ECB_DAILY | MANUAL."),
    })
    .nullable()
    .describe("Belegwährung und Kurs; null bei Euro und ohne Kurs (dann Sperrgrund CURRENCY_UNSUPPORTED)."),
  allocation: z.object({
    lines: z.array(
      z.object({
        lineNo: z.number().int(),
        categoryKey: z.string(),
        netCents: z.number().int(),
        taxCode: z.string(),
        taxCents: z.number().int(),
        text: z.string().nullable(),
        source: z.string(),
      }),
    ),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable(),
  }),
  suggestion: z
    .array(z.object({ categoryKey: z.string(), netCents: z.number().int(), taxCode: z.string(), taxCents: z.number().int().nullable(), text: z.string().nullable() }))
    .describe("Kontierungsvorschlag (nur gelesen, leer bei gebuchtem Beleg)."),
  suggestionReason: z.string().nullable().describe("Woher der Vorschlag stammt, z. B. „wie bei den letzten 3 Belegen dieses Lieferanten“; null = nichts Gelerntes verwendet."),
  suggestedPaymentMethod: z
    .object({
      method: z.string().describe("OPEN | BANK | CASH | PRIVATE."),
      mode: z.string().describe("OPEN | PAID."),
      moneyAccountNumber: z.number().int().nullable().describe("Konto für PAID; null, wenn über den Bankumsatz oder das Kassenbuch gebucht wird."),
    })
    .nullable()
    .describe("Zahlweg wie bei den letzten Belegen dieses Lieferanten (nur Vorschlag, wird nie gebucht)."),
  booking: z
    .object({
      entryId: z.string(),
      seq: z.number().int(),
      fiscalYear: z.number().int(),
      number: z.string(),
      originKey: z.string(),
      documentDate: z.string(),
      bookingDate: z.string(),
      mode: z.string().describe("OPEN | PAID."),
      bookedAt: z.string().nullable(),
      bookedBy: z.string().nullable(),
    })
    .nullable(),
  openCents: z.number().int().nullable().describe("Offener Betrag; null bei ungebuchtem Beleg."),
  openDirection: z.string().nullable().describe("PAYABLE (Verbindlichkeit) | RECEIVABLE (Forderung an den Lieferanten) | null."),
  payments: z.array(paymentRowSchema),
  blockers: z.array(z.string()).describe("Codes, warum nicht gebucht werden kann (leer = buchbar)."),
  reverseBlockers: z.array(z.string()).describe("Codes, warum die Buchung nicht storniert werden kann (leer = stornierbar)."),
  hints: z.array(z.string()),
  skontoSuggestion: z.object({ until: z.string(), percentBp: z.number().int(), discountCents: z.number().int(), payCents: z.number().int() }).nullable(),
});

export function serializeBookResult(r: BookIncomingResult) {
  return {
    objectName: "IncomingBooking" as const,
    entryId: r.entryId,
    seq: r.seq,
    fiscalYear: r.fiscalYear,
    number: `${r.seq}/${r.fiscalYear}`,
    originKey: r.originKey,
    bookingDate: day(r.bookingDate),
    mode: r.mode,
    totalCents: r.totalCents,
  };
}

export const incomingBookingSchema = z.object({
  objectName: z.literal("IncomingBooking"),
  entryId: z.string(),
  seq: z.number().int(),
  fiscalYear: z.number().int(),
  number: z.string(),
  originKey: z.string(),
  bookingDate: z.string(),
  mode: z.string().describe("OPEN | PAID."),
  totalCents: z.number().int(),
});

export function serializeReversal(r: ReverseIncomingResult | ManualReverseResult | ReverseIncomingPaymentResult) {
  const entryId = "reversalEntryId" in r ? r.reversalEntryId : r.id;
  return {
    objectName: "JournalReversal" as const,
    reversalEntryId: entryId,
    seq: r.seq,
    fiscalYear: r.fiscalYear,
    number: `${r.seq}/${r.fiscalYear}`,
    bookingDate: day(r.bookingDate),
    shifted: "shifted" in r ? r.shifted : false,
    ...("reversedPaymentId" in r ? { paymentId: r.paymentId, reversedPaymentId: r.reversedPaymentId } : {}),
  };
}

export const journalReversalSchema = z.object({
  objectName: z.literal("JournalReversal"),
  reversalEntryId: z.string(),
  seq: z.number().int(),
  fiscalYear: z.number().int(),
  number: z.string(),
  bookingDate: z.string(),
  shifted: z.boolean().describe("Das Datum der Gegenbuchung wurde wegen einer geschlossenen Periode verschoben."),
  paymentId: z.string().optional().describe("Nur bei Zahlungsstorno: Id der neuen Storno-Zeile."),
  reversedPaymentId: z.string().optional().describe("Nur bei Zahlungsstorno: Id der stornierten Zahlung."),
});

export function serializePaymentResult(r: RecordIncomingPaymentResult) {
  return {
    objectName: "IncomingPaymentBooking" as const,
    paymentId: r.paymentId,
    entryId: r.entryId,
    seq: r.seq,
    fiscalYear: r.fiscalYear,
    number: `${r.seq}/${r.fiscalYear}`,
    originKey: r.originKey,
    bookingDate: day(r.bookingDate),
    amountCents: r.amountCents,
    skontoCents: r.skontoCents,
    fxDifferenceCents: r.fxDifferenceCents,
    openCents: r.openCents,
    replayed: r.replayed,
  };
}

export const incomingPaymentBookingSchema = z.object({
  objectName: z.literal("IncomingPaymentBooking"),
  paymentId: z.string(),
  entryId: z.string(),
  seq: z.number().int(),
  fiscalYear: z.number().int(),
  number: z.string(),
  originKey: z.string(),
  bookingDate: z.string(),
  amountCents: z.number().int(),
  skontoCents: z.number().int(),
  fxDifferenceCents: fxDifferenceSchema,
  openCents: z.number().int().describe("Offener Betrag nach dieser Zahlung."),
  replayed: z.boolean().describe("Die Idempotenz-Id war mit gleichen Daten schon verbucht; nichts neu geschrieben."),
});

export function serializeManualEntry(r: ManualEntryResult) {
  return {
    objectName: "ManualEntry" as const,
    id: r.id,
    fiscalYear: r.fiscalYear,
    seq: r.seq,
    number: `${r.seq}/${r.fiscalYear}`,
    originKey: r.originKey,
    totalCents: r.totalCents,
    bookingDate: day(r.bookingDate),
    replayed: r.replayed,
  };
}

export const manualEntryResultSchema = z.object({
  objectName: z.literal("ManualEntry"),
  id: z.string(),
  fiscalYear: z.number().int(),
  seq: z.number().int(),
  number: z.string(),
  originKey: z.string(),
  totalCents: z.number().int(),
  bookingDate: z.string(),
  replayed: z.boolean().describe("Die Idempotenz-Id war mit gleichem Inhalt schon verbucht."),
});

// ── Perioden ─────────────────────────────────────────────────────────────────────────────────

export function serializePeriod(p: PeriodView) {
  return {
    objectName: "AccountingPeriod" as const,
    year: p.year,
    month: p.month,
    status: p.status,
    closedAt: iso(p.closedAt),
    closedBy: p.closedBy,
    reopenedAt: iso(p.reopenedAt),
    reopenedBy: p.reopenedBy,
    reopenReason: p.reopenReason,
    handedOverAt: iso(p.handedOverAt),
    handedOverBy: p.handedOverBy,
    supplementOpen: p.supplementOpen,
    openTasks: p.openTasks,
    blockedTasks: p.blockedTasks,
    unbookedDocuments: p.unbookedDocuments,
    openBankTransactions: p.openBankTransactions,
    ignoredBankTransactions: p.ignoredBankTransactions,
    missingReceipts: p.missingReceipts,
    assetCandidates: p.assetCandidates,
  };
}

export const accountingPeriodSchema = z.object({
  objectName: z.literal("AccountingPeriod"),
  year: z.number().int(),
  month: z.number().int(),
  status: z.string().describe("OPEN | CLOSED."),
  closedAt: z.string().nullable(),
  closedBy: z.string().nullable(),
  reopenedAt: z.string().nullable(),
  reopenedBy: z.string().nullable(),
  reopenReason: z.string().nullable(),
  handedOverAt: z.string().nullable(),
  handedOverBy: z.string().nullable(),
  supplementOpen: z.boolean(),
  openTasks: z.number().int().describe("Buchungsaufgaben PENDING mit Quelldatum im Monat."),
  blockedTasks: z.number().int().describe("Buchungsaufgaben BLOCKED mit Quelldatum im Monat."),
  unbookedDocuments: z.number().int().describe("Belege im Monat ohne Buchung."),
  openBankTransactions: z.number().int().describe("Hinweis: Bankumsätze (EUR) im Monat, die noch nicht zugeordnet sind."),
  ignoredBankTransactions: z.number().int().describe("Hinweis: als ignoriert markierte Bankumsätze (EUR) im Monat; sie sind nicht gebucht."),
  missingReceipts: z.number().int().describe("Hinweis: Kategorie-Buchungen von Bank und Kasse mit Belegpflicht im Monat ohne Beleg."),
  assetCandidates: z.number().int().describe("Hinweis: Anschaffungen auf Anlagekonten im Monat ohne Anlagegut (siehe AssetCandidate)."),
});

export function serializeClosePeriod(r: ClosePeriodResult) {
  return {
    objectName: "AccountingPeriodClose" as const,
    year: r.year,
    month: r.month,
    status: "CLOSED" as const,
    unbookedDocuments: r.unbookedDocuments,
    openBankTransactions: r.openBankTransactions,
    ignoredBankTransactions: r.ignoredBankTransactions,
    missingReceipts: r.missingReceipts,
    assetCandidates: r.assetCandidates,
  };
}

export const accountingPeriodCloseSchema = z.object({
  objectName: z.literal("AccountingPeriodClose"),
  year: z.number().int(),
  month: z.number().int(),
  status: z.literal("CLOSED"),
  unbookedDocuments: z.number().int().describe("Hinweis: ungebuchte Belege im Monat (verhindern das Schliessen nicht)."),
  openBankTransactions: z.number().int().describe("Hinweis: offene Bankumsätze im Monat (verhindern das Schließen nicht)."),
  ignoredBankTransactions: z.number().int().describe("Hinweis: ignorierte Bankumsätze im Monat (nicht gebucht, verhindern das Schließen nicht)."),
  missingReceipts: z.number().int().describe("Hinweis: fehlende Belege (Belegpflicht) im Monat (verhindern das Schließen nicht)."),
  assetCandidates: z.number().int().describe("Hinweis: Anschaffungen auf Anlagekonten im Monat ohne Anlagegut (verhindern das Schließen nicht)."),
});

// ── Klaerung ─────────────────────────────────────────────────────────────────────────────────

export function serializeClarificationItem(i: ClarificationItem) {
  return {
    objectName: "Clarification" as const,
    id: i.id,
    origin: i.origin,
    originId: i.originId,
    status: i.status,
    reasonCode: i.reasonCode,
    reasonText: i.reasonText,
    hint: i.hint,
    actions: [...i.actions] as string[],
    attempts: i.attempts,
    retryAfter: iso(i.retryAfter),
    bookingDateOverride: i.bookingDateOverride ? day(i.bookingDateOverride) : null,
    createdAt: iso(i.createdAt),
    ageDays: i.ageDays,
    source: i.source ? { kind: i.source.kind, number: i.source.number, date: day(i.source.date), amountCents: i.source.amountCents } : null,
  };
}

export const clarificationSchema = z.object({
  objectName: z.literal("Clarification"),
  id: z.string(),
  origin: z.string().describe("INVOICE | PAYMENT | INCOME | INCOME_PAYMENT."),
  originId: z.string(),
  status: z.string().describe("PENDING | BLOCKED."),
  reasonCode: z.string().nullable(),
  reasonText: z.string().nullable().describe("Fester Grundtext."),
  hint: z.string().nullable().describe("Fester Hinweis zur Lösung."),
  actions: z.array(z.string()).describe("Mögliche Aktionen: RETRY, ADD_ACCOUNT, BOOK_NEXT_OPEN_MONTH, RESOLVE_MANUALLY, PREVIEW_IST_CREDIT, CONFIRM_IST_CREDIT, DISMISS."),
  attempts: z.number().int(),
  retryAfter: z.string().nullable(),
  bookingDateOverride: z.string().nullable(),
  createdAt: z.string().nullable(),
  ageDays: z.number().int(),
  source: z.object({ kind: z.string(), number: z.string().nullable(), date: z.string(), amountCents: z.number().int() }).nullable(),
});

export function serializeClarificationCounts(c: ClarificationList["counts"]) {
  return { total: c.total, pending: c.pending, byReason: c.byReason };
}

export const clarificationCountsSchema = z.object({ total: z.number().int(), pending: z.number().int(), byReason: z.record(z.string(), z.number().int()) });

export function serializeResolution(r: ManualResolutionResult) {
  return { objectName: "PostingResolution" as const, journalEntryId: r.journalEntryId, fiscalYear: r.fiscalYear, seq: r.seq, number: `${r.seq}/${r.fiscalYear}`, bookingDate: day(r.bookingDate) };
}

export const postingResolutionSchema = z.object({
  objectName: z.literal("PostingResolution"),
  journalEntryId: z.string(),
  fiscalYear: z.number().int(),
  seq: z.number().int(),
  number: z.string(),
  bookingDate: z.string(),
});

export function serializeRetryResult(r: { reset: number; capped: boolean }) {
  return { objectName: "PostingRetry" as const, reset: r.reset, capped: r.capped };
}

export const postingRetrySchema = z.object({
  objectName: z.literal("PostingRetry"),
  reset: z.number().int().describe("Auf PENDING zurückgesetzte Aufgaben."),
  capped: z.boolean().describe("Die Obergrenze je Aufruf wurde erreicht; weitere Aufgaben bleiben blockiert."),
});

export function serializeAddedAccount(r: AddedAccountResult) {
  return { objectName: "AccountGap" as const, accountId: r.accountId, number: r.number, released: r.released };
}

export const accountGapSchema = z.object({
  objectName: z.literal("AccountGap"),
  accountId: z.string(),
  number: z.number().int(),
  released: z.number().int().describe("Wieder offen gewordene Buchungsaufgaben."),
});

export function serializeDismissed(r: { id: string }) {
  return { objectName: "PostingDismissal" as const, id: r.id };
}

export const postingDismissalSchema = z.object({ objectName: z.literal("PostingDismissal"), id: z.string() });

export function serializeNextMonth(r: { bookingDate: Date }) {
  return { objectName: "PostingNextMonth" as const, bookingDate: day(r.bookingDate) };
}

export const postingNextMonthSchema = z.object({ objectName: z.literal("PostingNextMonth"), bookingDate: z.string().describe("Buchungsdatum im nächsten offenen Monat (JJJJ-MM-TT).") });

export function serializeIstCreditPreview(p: IstCreditPreview) {
  if (p.kind === "BLOCKED") return { objectName: "IstCreditPreview" as const, kind: "BLOCKED" as const, reasonCode: p.reasonCode, reasonText: p.reasonText };
  return {
    objectName: "IstCreditPreview" as const,
    kind: "BOOK" as const,
    documentDate: day(p.documentDate),
    bookingDate: day(p.bookingDate),
    text: p.text,
    digest: p.digest,
    lines: p.lines.map((l) => ({ accountNumber: l.accountNumber, side: l.side, amountCents: l.amountCents, taxCode: l.taxCode, vatKz: l.vatKz, vatBaseCents: l.vatBaseCents })),
  };
}

export const istCreditPreviewSchema = z.object({
  objectName: z.literal("IstCreditPreview"),
  kind: z.string().describe("BOOK (Buchung möglich) | BLOCKED."),
  reasonCode: z.string().optional(),
  reasonText: z.string().optional(),
  documentDate: z.string().optional(),
  bookingDate: z.string().optional(),
  text: z.string().optional(),
  digest: z.string().optional().describe("Prüfsumme der Planung; mit der Bestätigung mitschicken, damit eine geänderte Planung nicht gebucht wird."),
  lines: z
    .array(z.object({ accountNumber: z.number().int(), side: z.string(), amountCents: z.number().int(), taxCode: z.string().nullable(), vatKz: z.string().nullable(), vatBaseCents: z.number().int().nullable() }))
    .optional(),
});
