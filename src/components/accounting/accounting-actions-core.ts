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
import { completeAccountingSetup, previewAccountingSetup, type AccountingSetupPreview, type AccountingSetupResult } from "@/domain/accounting/setup";
import { confirmFiscalYearComplete, createFiscalYear, suggestNextFiscalYear } from "@/domain/accounting/fiscal-year";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { logActivity } from "@/domain/activity/log";
import { dbInternal } from "@/lib/db";
import { getDatevSettings } from "@/domain/export/datev/settings";
import {
  accountingSetupSchema,
  fiscalYearCompleteSchema,
  fiscalYearCreateSchema,
  postingRunSchema,
  type AccountingChart,
  type AccountingTaxation,
  type CreditorMode,
  type FiscalCompleteness,
  type PostingTaskStatus,
  type VatPeriod,
} from "@/schemas/accounting";
import { accountingErrorText, GENERIC_ACCOUNTING_ERROR } from "./accounting-ui";

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface AccountingYearDto {
  year: number;
  taxation: AccountingTaxation;
  completeness: FiscalCompleteness;
  completenessConfirmedAt: string | null;
  completenessReason: string | null;
}

export interface AccountingViewDto {
  setUp: boolean;
  enabled: boolean;
  chart: AccountingChart | null;
  /** Berliner Tag `JJJJ-MM-TT`. */
  bookkeepingStart: string | null;
  vatPeriod: VatPeriod;
  permanentExtension: boolean;
  creditorMode: CreditorMode;
  years: AccountingYearDto[];
  missingAccountCount: number;
  tasks: Record<PostingTaskStatus, number>;
  canEnable: boolean;
  canEnableReason: "NOT_SET_UP" | "ENABLE_LOCKED" | "MAPPING_UNCONFIRMED" | null;
  suggestion: { year: number | null; taxation: AccountingTaxation | null };
  /** Kontenrahmen aus den DATEV-Einstellungen (Vorbelegung des Assistenten). */
  datevChart: AccountingChart | null;
}

function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Ungültige Eingabe." };
  if (e instanceof AccountingError) return { ok: false, error: accountingErrorText(e.code) };
  console.error(`Buchhaltung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_ACCOUNTING_ERROR };
}

export async function loadAccountingViewCore(orgId: string, options: EnvOptions = {}): Promise<AccountingViewDto> {
  const [status, suggestion, datev] = await Promise.all([getAccountingStatus(orgId, options), suggestNextFiscalYear(orgId), getDatevSettings(orgId)]);
  const s = status.settings;
  const m = status.missingAccounts;
  return {
    setUp: s.setupCompletedAt !== null,
    enabled: s.enabled,
    chart: s.chart,
    bookkeepingStart: s.bookkeepingStart ? berlinDateKey(s.bookkeepingStart) : null,
    vatPeriod: s.vatPeriod,
    permanentExtension: s.permanentExtension,
    creditorMode: s.creditorMode,
    years: status.years.map((y) => ({
      year: y.year,
      taxation: y.taxation,
      completeness: y.completeness,
      completenessConfirmedAt: y.completenessConfirmedAt ? y.completenessConfirmedAt.toISOString() : null,
      completenessReason: y.completenessReason,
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

export async function createYearCore(orgId: string, actor: string, input: unknown): Promise<UiResult<AccountingViewDto>> {
  try {
    await createFiscalYear(orgId, fiscalYearCreateSchema.parse(input), actor);
    return { ok: true, data: await loadAccountingViewCore(orgId) };
  } catch (e) {
    return failure(e, "Geschäftsjahr");
  }
}

const confirmYearSchema = fiscalYearCompleteSchema.extend({
  year: z.number("Jahr: ganze Zahl von 2000 bis 2999").int("Jahr: ganze Zahl von 2000 bis 2999").min(2000, "Jahr: ganze Zahl von 2000 bis 2999").max(2999, "Jahr: ganze Zahl von 2000 bis 2999"),
});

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
