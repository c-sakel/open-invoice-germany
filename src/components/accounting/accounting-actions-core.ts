/**
 * Kern der Server-Actions der Buchhaltungs-Oberflaeche: dieselben Domainfunktionen und Zod-Schemas wie REST/MCP, mit
 * festen Texten fuer die Oberflaeche. Organisation und Akteur kommen vom Aufrufer (Sitzung). Servertexte und Eingabe-
 * inhalte werden nie weitergegeben; unbekannte Fehler gehen nur ueber describeError ins Protokoll.
 */
import { z, ZodError } from "zod";
import { describeError } from "@/lib/safe-error";
import { berlinDateKey } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountingSettings, getAccountingStatus, setAccountingEnabled, type EnvOptions } from "@/domain/accounting/settings";
import { answerZeroRateQuestion } from "@/domain/accounting/zero-rate";
import { changeBookkeepingStart, completeAccountingSetup, previewAccountingSetup, type AccountingSetupPreview, type AccountingSetupResult } from "@/domain/accounting/setup";
import { confirmFiscalYearComplete, createYearLikeLast, setTaxation, suggestNextFiscalYear } from "@/domain/accounting/fiscal-year";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import {
  addMissingAccount,
  bookInNextOpenMonth,
  confirmIstCredit,
  dismissTask,
  previewIstCredit,
  resolveManually,
  retryTasks,
} from "@/domain/accounting/clarify";
import { closePeriod, handOverPeriod, reopenPeriod } from "@/domain/accounting/period";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { POSTING_REASON } from "@/domain/accounting/constants";
import { logActivity } from "@/domain/activity/log";
import { dbInternal } from "@/lib/db";
import { getDatevSettings } from "@/domain/export/datev/settings";
import {
  ACCOUNTING_TAXATIONS,
  bookkeepingStartSchema,
  accountingSetupSchema,
  fiscalYearCompleteSchema,
  LEDGER_KINDS,
  manualEntrySchema,
  periodCloseSchema,
  periodReopenSchema,
  postingRunSchema,
  taskDismissSchema,
  taskResolveSchema,
  type AccountingChart,
  type AccountingTaxation,
  type CreditorMode,
  type FiscalCompleteness,
  type PostingTaskStatus,
  type VatPeriod,
} from "@/schemas/accounting";
import { accountingErrorMessage, GENERIC_ACCOUNTING_ERROR } from "./accounting-ui";
import { firstError } from "@/lib/forms/issue-text";

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface AccountingYearDto {
  year: number;
  taxation: AccountingTaxation;
  completeness: FiscalCompleteness;
  completenessConfirmedAt: string | null;
  completenessReason: string | null;
  /** true: im Jahr ist schon gebucht, die Versteuerung bleibt. */
  taxationLocked: boolean;
}

export interface AccountingViewDto {
  setUp: boolean;
  enabled: boolean;
  chart: AccountingChart | null;
  /** Berliner Tag `JJJJ-MM-TT`. */
  bookkeepingStart: string | null;
  /** Tag der ersten Buchung: weiter nach hinten laesst sich der Beginn nicht verschieben; null = noch nichts gebucht. */
  firstBookingDay: string | null;
  vatPeriod: VatPeriod;
  permanentExtension: boolean;
  creditorMode: CreditorMode;
  years: AccountingYearDto[];
  missingAccountCount: number;
  tasks: Record<PostingTaskStatus, number>;
  canEnable: boolean;
  canEnableReason: "NOT_SET_UP" | "ENABLE_LOCKED" | null;
  suggestion: { year: number | null; taxation: AccountingTaxation | null };
  /** Kontenrahmen aus den DATEV-Einstellungen (Vorbelegung des Assistenten). */
  datevChart: AccountingChart | null;
}

function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) return { ok: false, error: accountingErrorMessage(e.code, e.details) };
  console.error(`Buchhaltung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_ACCOUNTING_ERROR };
}

export async function loadAccountingViewCore(orgId: string, options: EnvOptions = {}): Promise<AccountingViewDto> {
  const [status, suggestion, datev, firstEntry, booked] = await Promise.all([
    getAccountingStatus(orgId, options),
    suggestNextFiscalYear(orgId),
    getDatevSettings(orgId),
    dbInternal.journalEntry.findFirst({ where: { orgId }, orderBy: { bookingDate: "asc" }, select: { bookingDate: true } }),
    dbInternal.journalEntry.findMany({ where: { orgId }, distinct: ["fiscalYear"], select: { fiscalYear: true } }),
  ]);
  const bookedYears = new Set(booked.map((b) => b.fiscalYear));
  const s = status.settings;
  const m = status.missingAccounts;
  return {
    setUp: s.setupCompletedAt !== null,
    enabled: s.enabled,
    chart: s.chart,
    bookkeepingStart: s.bookkeepingStart ? berlinDateKey(s.bookkeepingStart) : null,
    firstBookingDay: firstEntry ? berlinDateKey(firstEntry.bookingDate) : null,
    vatPeriod: s.vatPeriod,
    permanentExtension: s.permanentExtension,
    creditorMode: s.creditorMode,
    years: status.years.map((y) => ({
      year: y.year,
      taxation: y.taxation,
      completeness: y.completeness,
      completenessConfirmedAt: y.completenessConfirmedAt ? y.completenessConfirmedAt.toISOString() : null,
      completenessReason: y.completenessReason,
      taxationLocked: bookedYears.has(y.year),
    })),
    missingAccountCount: m.system.length + m.datev.length,
    tasks: status.tasks,
    canEnable: status.canEnable,
    canEnableReason: status.canEnableReason,
    suggestion,
    datevChart: datev.chartOfAccounts === "SKR03" || datev.chartOfAccounts === "SKR04" ? datev.chartOfAccounts : null,
  };
}

export async function previewSetupCore(orgId: string, input: unknown): Promise<UiResult<AccountingSetupPreview>> {
  try {
    return { ok: true, data: await previewAccountingSetup(orgId, accountingSetupSchema.parse(input)) };
  } catch (e) {
    return failure(e, "Vorschau");
  }
}

export async function completeSetupCore(orgId: string, actor: string, input: unknown): Promise<UiResult<AccountingSetupResult>> {
  try {
    return { ok: true, data: await completeAccountingSetup(orgId, accountingSetupSchema.parse(input), actor) };
  } catch (e) {
    return failure(e, "Einrichtung");
  }
}

export async function changeStartCore(orgId: string, actor: string, input: unknown): Promise<UiResult<AccountingViewDto>> {
  try {
    await changeBookkeepingStart(orgId, bookkeepingStartSchema.parse(input), actor);
    return { ok: true, data: await loadAccountingViewCore(orgId) };
  } catch (e) {
    return failure(e, "Buchführungsbeginn");
  }
}

const zeroRateSchema = z.object({ category: z.enum(["G", "AE"], "Steuerfall unbekannt"), choice: z.enum(["SERVICE", "GOODS", "DOMESTIC"], "Antwort unbekannt") }).strict();

/** Antwort auf „Was hast du verkauft?“: speichert die Zuordnung und gibt die wartenden Aufgaben frei. */
export async function answerZeroRateCore(orgId: string, actor: string, input: unknown): Promise<UiResult<{ account: number; released: number }>> {
  try {
    const v = zeroRateSchema.parse(input);
    return { ok: true, data: await answerZeroRateQuestion(orgId, v.category, v.choice, actor) };
  } catch (e) {
    return failure(e, "Rechnungen ohne Umsatzsteuer");
  }
}

const enableSchema = z.object({ on: z.boolean("Schalter: ein oder aus") });

/** Einschalten nur mit freigegebener Umgebung; `options.env` nur fuer Tests. */
export async function setEnabledCore(orgId: string, actor: string, input: unknown, options: EnvOptions = {}): Promise<UiResult<AccountingViewDto>> {
  try {
    const { on } = enableSchema.parse(input);
    await setAccountingEnabled(orgId, on, actor, options);
    return { ok: true, data: await loadAccountingViewCore(orgId, options) };
  } catch (e) {
    return failure(e, "Schalter");
  }
}

const YEAR_TEXT = "Jahr: ganze Zahl von 2000 bis 2999";
const yearField = z.number(YEAR_TEXT).int(YEAR_TEXT).min(2000, YEAR_TEXT).max(2999, YEAR_TEXT);
const yearLikeLastSchema = z.object({ year: yearField }).strict();
const taxationSchema = z.object({ year: yearField, taxation: z.enum(ACCOUNTING_TAXATIONS, "Versteuerung: bitte wählen") }).strict();

/** „2027 anlegen, alles wie 2026“. */
export async function createYearLikeLastCore(orgId: string, actor: string, input: unknown, options: { now?: Date } = {}): Promise<UiResult<AccountingViewDto>> {
  try {
    await createYearLikeLast(orgId, yearLikeLastSchema.parse(input).year, actor, options);
    return { ok: true, data: await loadAccountingViewCore(orgId) };
  } catch (e) {
    return failure(e, "Geschäftsjahr");
  }
}

/** Versteuerung eines Jahres ändern, solange darin nichts gebucht ist. */
export async function setTaxationCore(orgId: string, actor: string, input: unknown): Promise<UiResult<AccountingViewDto>> {
  try {
    const p = taxationSchema.parse(input);
    await setTaxation(orgId, p.year, p.taxation, actor);
    return { ok: true, data: await loadAccountingViewCore(orgId) };
  } catch (e) {
    return failure(e, "Versteuerung");
  }
}

const confirmYearSchema = fiscalYearCompleteSchema.extend({ year: yearField });

export async function confirmYearCore(orgId: string, actor: string, input: unknown): Promise<UiResult<AccountingViewDto>> {
  try {
    const p = confirmYearSchema.parse(input);
    await confirmFiscalYearComplete(orgId, p.year, p.reason, actor);
    return { ok: true, data: await loadAccountingViewCore(orgId) };
  } catch (e) {
    return failure(e, "Vollständigkeit");
  }
}

/** Serverseitige Sperre: Buchungslauf und Bestandsaufbau nur bei eingerichteter UND eingeschalteter Buchhaltung. */
async function assertEnabled(orgId: string): Promise<void> {
  const s = await getAccountingSettings(orgId);
  if (!s.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

export interface PostingRunDto {
  posted: number;
  blocked: number;
  skipped: number;
  remaining: number;
}

/** "Jetzt buchen": verarbeitet offene (und erneut versuchbare blockierte) Aufgaben dieser Firma. */
export async function runPostingCore(orgId: string, actor: string, input: unknown): Promise<UiResult<PostingRunDto>> {
  try {
    const { limit } = postingRunSchema.parse(input ?? {});
    await assertEnabled(orgId);
    const r = await runPostingTasks({ orgId, actor, limit });
    return { ok: true, data: { posted: r.posted, blocked: r.blocked, skipped: r.skipped, remaining: r.remaining } };
  } catch (e) {
    return failure(e, "Buchungslauf");
  }
}

export interface BackfillDto extends PostingRunDto {
  enqueued: number;
}

/** "Bestand aufbauen": legt fehlende Aufgaben ab dem Buchführungsbeginn an und bucht sie (Wiederaufnahme = erneuter Aufruf). */
export async function backfillCore(orgId: string, actor: string, input: unknown): Promise<UiResult<BackfillDto>> {
  try {
    const { limit } = postingRunSchema.parse(input ?? {});
    await assertEnabled(orgId);
    // Buchungen laufen unter dem Akteur "backfill" (Spec 3.8); wer den Lauf ausgeloest hat, steht im Aktivitaetsprotokoll.
    await logActivity(dbInternal, { orgId, entityType: "ACCOUNTING", entityId: orgId, type: "ACCOUNTING_BACKFILL", actor, data: { limit } });
    const r = await runAccountingBackfill(orgId, { actor: "backfill", now: new Date(), limit });
    return { ok: true, data: { enqueued: r.enqueued, posted: r.posted, blocked: r.blocked, skipped: r.skipped, remaining: r.remaining } };
  } catch (e) {
    return failure(e, "Bestandsaufbau");
  }
}


/* ---------------------------------------------------------------------------------------------------------------------
 * Buchungen klären, Perioden, Handbuchung (Phase 24b2). Jede Funktion prueft serverseitig "eingerichtet und eingeschaltet"
 * (zusaetzlich zur Pruefung im Dienst), validiert mit Zod und liefert feste Texte. `options.now` nur fuer Tests.
 * ------------------------------------------------------------------------------------------------------------------ */

interface NowOption {
  now?: Date;
}

const taskIdSchema = z.object({ taskId: z.string("Aufgabe fehlt").min(1, "Aufgabe fehlt").max(100, "Aufgabe fehlt") });
const retrySchema = z.union([
  z.object({ ids: z.array(z.string().min(1).max(100)).min(1, "Keine Aufgabe ausgewählt").max(200, "Höchstens 200 Aufgaben je Aktion") }).strict(),
  z.object({ reason: z.enum(POSTING_REASON.BLOCKED, "Grund unbekannt") }).strict(),
], "Auswahl ungültig");

export interface RetryDto {
  reset: number;
  capped: boolean;
}

export async function retryClarifyCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<RetryDto>> {
  try {
    const sel = retrySchema.parse(input);
    await assertEnabled(orgId);
    const r = await retryTasks(orgId, sel, actor, options);
    return { ok: true, data: { reset: r.reset, capped: r.capped } };
  } catch (e) {
    return failure(e, "Erneut versuchen");
  }
}

const NAME_MESSAGE = "Kontobezeichnung: 1 bis 60 Zeichen";
const addAccountSchema = z
  .object({
    number: z.number("Konto: ganze Zahl von 1 bis 99999999").int("Konto: ganze Zahl von 1 bis 99999999").min(1, "Konto: ganze Zahl von 1 bis 99999999").max(99_999_999, "Konto: ganze Zahl von 1 bis 99999999"),
    name: z.string(NAME_MESSAGE).trim().min(1, NAME_MESSAGE).max(60, NAME_MESSAGE),
    /** Fehlendes Systemkonto (Pflicht bei fehlendem Steuer-/Systemkonto: Art, Kennzahlen und Vorlage kommen aus dem Kontenrahmen). */
    systemKey: z.string("Systemkonto ungültig").trim().min(1, "Systemkonto ungültig").max(60, "Systemkonto ungültig").optional(),
    kind: z.enum(LEDGER_KINDS, "Kontoart wählen").optional(),
  })
  .strict()
  .refine((v) => v.systemKey !== undefined || v.kind !== undefined, { message: "Kontoart wählen", path: ["kind"] });

export interface AddedAccountDto {
  number: number;
  released: number;
}

export async function addAccountCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<AddedAccountDto>> {
  try {
    const v = addAccountSchema.parse(input);
    await assertEnabled(orgId);
    const r = await addMissingAccount(orgId, v, actor, options);
    return { ok: true, data: { number: r.number, released: r.released } };
  } catch (e) {
    return failure(e, "Konto nachtragen");
  }
}

export async function bookNextOpenMonthCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ bookingDay: string }>> {
  try {
    const { taskId } = taskIdSchema.parse(input);
    await assertEnabled(orgId);
    const r = await bookInNextOpenMonth(orgId, taskId, actor, options);
    return { ok: true, data: { bookingDay: berlinDateKey(r.bookingDate) } };
  } catch (e) {
    return failure(e, "Nächster offener Monat");
  }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const resolveInputSchema = taskIdSchema.extend({
  reason: taskResolveSchema.shape.reason,
  lines: z.array(taskResolveSchema.shape.lines.element.extend({ settlesEntryId: z.string("Buchung ungültig").min(1).max(100).optional() })).min(2, "Mindestens 2 Zeilen").max(50, "Höchstens 50 Zeilen"),
  date: z.string("Datum: Tag im Format JJJJ-MM-TT").regex(ISO_DAY, "Datum: Tag im Format JJJJ-MM-TT").optional(),
  text: z.string().trim().min(1, "Buchungstext: 1 bis 200 Zeichen").max(200, "Buchungstext: 1 bis 200 Zeichen").optional(),
});

export interface ResolvedDto {
  journalEntryId: string;
  fiscalYear: number;
  seq: number;
  bookingDay: string;
}

export async function resolveManuallyCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ResolvedDto>> {
  try {
    const { taskId, ...body } = resolveInputSchema.parse(input);
    await assertEnabled(orgId);
    const r = await resolveManually(orgId, taskId, body, actor, options);
    return { ok: true, data: { journalEntryId: r.journalEntryId, fiscalYear: r.fiscalYear, seq: r.seq, bookingDay: berlinDateKey(r.bookingDate) } };
  } catch (e) {
    return failure(e, "Von Hand buchen");
  }
}

export interface IstCreditPreviewDto {
  kind: "BOOK";
  bookingDay: string;
  text: string;
  digest: string;
  lines: { accountNumber: number; side: "D" | "C"; amountCents: number; taxCode: string | null; vatKz: string | null }[];
}

export type IstCreditPreviewResult = IstCreditPreviewDto | { kind: "BLOCKED"; reasonText: string };

export async function previewIstCreditCore(orgId: string, input: unknown): Promise<UiResult<IstCreditPreviewResult>> {
  try {
    const { taskId } = taskIdSchema.parse(input);
    await assertEnabled(orgId);
    const p = await previewIstCredit(orgId, taskId);
    if (p.kind === "BLOCKED") return { ok: true, data: { kind: "BLOCKED", reasonText: p.reasonText } };
    return {
      ok: true,
      data: {
        kind: "BOOK",
        bookingDay: berlinDateKey(p.bookingDate),
        text: p.text,
        digest: p.digest,
        lines: p.lines.map((l) => ({ accountNumber: l.accountNumber, side: l.side, amountCents: l.amountCents, taxCode: l.taxCode, vatKz: l.vatKz })),
      },
    };
  } catch (e) {
    return failure(e, "Vorschau Gutschrift");
  }
}

const confirmCreditSchema = taskIdSchema.extend({ digest: z.string("Vorschau fehlt").regex(/^[0-9a-f]{64}$/, "Vorschau fehlt") });

export async function confirmIstCreditCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ResolvedDto>> {
  try {
    const { taskId, digest } = confirmCreditSchema.parse(input);
    await assertEnabled(orgId);
    const r = await confirmIstCredit(orgId, taskId, actor, { ...options, digest });
    return { ok: true, data: { journalEntryId: r.journalEntryId, fiscalYear: r.fiscalYear, seq: r.seq, bookingDay: berlinDateKey(r.bookingDate) } };
  } catch (e) {
    return failure(e, "Gutschrift bestätigen");
  }
}

const dismissInputSchema = taskIdSchema.extend({ reason: taskDismissSchema.shape.reason });

export async function dismissTaskCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ id: string }>> {
  try {
    const { taskId, reason } = dismissInputSchema.parse(input);
    await assertEnabled(orgId);
    return { ok: true, data: await dismissTask(orgId, taskId, { reason }, actor, options) };
  } catch (e) {
    return failure(e, "Erledigen");
  }
}

/** Zaehler fuer die Navigation: blockierte Buchungsaufgaben; `enabled: false` (Zaehler 0), solange die Buchhaltung nicht eingeschaltet ist. */
export async function clarifyCountCore(orgId: string): Promise<{ enabled: boolean; count: number }> {
  const s = await getAccountingSettings(orgId);
  if (!s.setupCompletedAt || !s.enabled) return { enabled: false, count: 0 };
  return { enabled: true, count: await dbInternal.postingTask.count({ where: { orgId, status: "BLOCKED" } }) };
}

export interface ClosedPeriodDto {
  unbookedDocuments: number;
  openBankTransactions: number;
  ignoredBankTransactions: number;
  missingReceipts: number;
  assetCandidates: number;
}

export async function closePeriodCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ClosedPeriodDto>> {
  try {
    const v = periodCloseSchema.parse(input);
    await assertEnabled(orgId);
    const r = await closePeriod(orgId, v.year, v.month, actor, options);
    return { ok: true, data: { unbookedDocuments: r.unbookedDocuments, openBankTransactions: r.openBankTransactions, ignoredBankTransactions: r.ignoredBankTransactions, missingReceipts: r.missingReceipts, assetCandidates: r.assetCandidates } };
  } catch (e) {
    return failure(e, "Periode schließen");
  }
}

export async function reopenPeriodCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<null>> {
  try {
    const v = periodReopenSchema.parse(input);
    await assertEnabled(orgId);
    await reopenPeriod(orgId, v.year, v.month, { reason: v.reason, supplement: v.supplement }, actor, options);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Periode wieder öffnen");
  }
}

export async function handOverPeriodCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<null>> {
  try {
    const v = periodCloseSchema.parse(input);
    await assertEnabled(orgId);
    await handOverPeriod(orgId, v.year, v.month, actor, options);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Periode übergeben");
  }
}

export interface ManualEntryDto {
  id: string;
  fiscalYear: number;
  seq: number;
  totalCents: number;
  bookingDay: string;
  /** true: die Idempotenz-Id war schon verbucht, es wurde nichts neu geschrieben. */
  replayed: boolean;
}

export async function createManualEntryCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ManualEntryDto>> {
  try {
    const v = manualEntrySchema.parse(input);
    await assertEnabled(orgId);
    const r = await createManualEntry(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, fiscalYear: r.fiscalYear, seq: r.seq, totalCents: r.totalCents, bookingDay: berlinDateKey(r.bookingDate), replayed: r.replayed } };
  } catch (e) {
    return failure(e, "Handbuchung");
  }
}

const reverseInputSchema = z.object({
  entryId: z.string("Buchung fehlt").min(1, "Buchung fehlt").max(200, "Buchung fehlt"),
  reason: z.string("Grund: 10 bis 500 Zeichen").trim().min(10, "Grund: 10 bis 500 Zeichen").max(500, "Grund: 10 bis 500 Zeichen"),
});

export interface ReversedDto {
  fiscalYear: number;
  seq: number;
  bookingDay: string;
  /** true: der Monat der Buchung ist geschlossen, die Gegenbuchung steht im nächsten offenen Monat. */
  shifted: boolean;
}

export async function reverseEntryCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ReversedDto>> {
  try {
    const v = reverseInputSchema.parse(input);
    await assertEnabled(orgId);
    const r = await reverseJournalEntry(orgId, v.entryId, { reason: v.reason }, actor, options);
    return { ok: true, data: { fiscalYear: r.fiscalYear, seq: r.seq, bookingDay: berlinDateKey(r.bookingDate), shifted: r.shifted } };
  } catch (e) {
    return failure(e, "Gegenbuchung");
  }
}
