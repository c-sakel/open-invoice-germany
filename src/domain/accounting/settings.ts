/**
 * Einstellungen und Status der Buchhaltung je Firma; Ein-/Ausschalten.
 *
 * Einschalten nur nach der Einrichtung (ohne Bestaetigung der DATEV-Kontenzuordnung); der Betreiber kann es mit
 * `ACCOUNTING_ENABLE=0` sperren. Ausschalten jederzeit; das Journal bleibt unveraendert. In der Aus-Phase entstehen
 * keine Buchungsaufgaben; beim Wiedereinschalten werden sie fuer alle Vorgaenge seit dem letzten Ausschalten nachgeholt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { zmPeriodSchema, type ZmPeriod } from "@/schemas/accounting-report";
import type { AccountingChart, AccountingTaxation, CreditorMode, FiscalCompleteness, PostingTaskStatus, VatPeriod } from "@/schemas/accounting";
import { ACCOUNTING_ENABLE_ENV } from "./constants";
import { AccountingError, type AccountingErrorCode } from "./errors";
import { ACCOUNTING_SETTINGS_ENTITY, findAccountGaps, type AccountGaps } from "./setup";

export interface AccountingSettingsView {
  exists: boolean;
  enabled: boolean;
  chart: AccountingChart | null;
  bookkeepingStart: Date | null;
  vatPeriod: VatPeriod;
  permanentExtension: boolean;
  creditorMode: CreditorMode;
  /** Meldezeitraum der Zusammenfassenden Meldung (null = nicht festgelegt). */
  zmPeriod: ZmPeriod | null;
  setupCompletedAt: Date | null;
  enabledAt: Date | null;
}

export interface FiscalYearStatus {
  year: number;
  taxation: AccountingTaxation;
  completeness: FiscalCompleteness;
  completenessConfirmedAt: Date | null;
  completenessReason: string | null;
}

export interface AccountingStatus {
  settings: AccountingSettingsView;
  years: FiscalYearStatus[];
  /** Pflichtkonten, die nach der Einrichtung noch fehlen (leer = vollstaendig). */
  missingAccounts: AccountGaps;
  tasks: Record<PostingTaskStatus, number>;
  canEnable: boolean;
  /** Grund, warum Einschalten nicht moeglich ist (null = moeglich). */
  canEnableReason: Extract<AccountingErrorCode, "NOT_SET_UP" | "ENABLE_LOCKED"> | null;
}

export interface EnvOptions {
  env?: Readonly<Record<string, string | undefined>>;
  now?: Date;
}

const SETTINGS_SELECT = {
  enabled: true,
  chart: true,
  bookkeepingStart: true,
  vatPeriod: true,
  permanentExtension: true,
  creditorMode: true,
  zmPeriod: true,
  setupCompletedAt: true,
  enabledAt: true,
} as const;

function narrowChart(v: string | null): AccountingChart | null {
  return v === "SKR03" || v === "SKR04" ? v : null;
}
function narrowVat(v: string): VatPeriod {
  return v === "MONTH" || v === "NONE" ? v : "QUARTER";
}
function narrowCreditor(v: string): CreditorMode {
  return v === "PERSONAL" ? "PERSONAL" : "COLLECTIVE";
}

export async function getAccountingSettings(orgId: string): Promise<AccountingSettingsView> {
  const row = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: SETTINGS_SELECT });
  if (!row) {
    return {
      exists: false,
      enabled: false,
      chart: null,
      bookkeepingStart: null,
      vatPeriod: "QUARTER",
      permanentExtension: false,
      creditorMode: "COLLECTIVE",
      zmPeriod: null,
      setupCompletedAt: null,
      enabledAt: null,
    };
  }
  return {
    exists: true,
    enabled: row.enabled,
    chart: narrowChart(row.chart),
    bookkeepingStart: row.bookkeepingStart,
    vatPeriod: narrowVat(row.vatPeriod),
    permanentExtension: row.permanentExtension,
    creditorMode: narrowCreditor(row.creditorMode),
    zmPeriod: row.zmPeriod === "MONTH" || row.zmPeriod === "QUARTER" ? row.zmPeriod : null,
    setupCompletedAt: row.setupCompletedAt,
    enabledAt: row.enabledAt,
  };
}

function enableAllowedByEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[ACCOUNTING_ENABLE_ENV] !== "0";
}

export async function getAccountingStatus(orgId: string, options: EnvOptions = {}): Promise<AccountingStatus> {
  const env = options.env ?? process.env;
  const settings = await getAccountingSettings(orgId);
  const yearRows = await dbInternal.fiscalYear.findMany({
    where: { orgId },
    select: { year: true, taxation: true, completeness: true, completenessConfirmedAt: true, completenessReason: true },
    orderBy: { year: "asc" },
  });
  const years: FiscalYearStatus[] = yearRows.map((y) => ({
    year: y.year,
    taxation: y.taxation === "IST" ? "IST" : "SOLL",
    completeness: y.completeness === "PARTIAL" ? "PARTIAL" : "COMPLETE",
    completenessConfirmedAt: y.completenessConfirmedAt,
    completenessReason: y.completenessReason,
  }));
  const grouped = await dbInternal.postingTask.groupBy({ by: ["status"], where: { orgId }, _count: { _all: true } });
  const tasks: Record<PostingTaskStatus, number> = { PENDING: 0, POSTED: 0, BLOCKED: 0, SKIPPED: 0 };
  for (const g of grouped) if (g.status === "PENDING" || g.status === "POSTED" || g.status === "BLOCKED" || g.status === "SKIPPED") tasks[g.status] = g._count._all;

  const missingAccounts: AccountGaps = settings.chart
    ? await findAccountGaps(dbInternal, orgId, settings.chart, years.some((y) => y.taxation === "IST"), [])
    : { system: [], optional: [], datev: [], numberTaken: [] };

  let canEnableReason: AccountingStatus["canEnableReason"] = null;
  if (!settings.setupCompletedAt) canEnableReason = "NOT_SET_UP";
  else if (!enableAllowedByEnv(env)) canEnableReason = "ENABLE_LOCKED";
  return { settings, years, missingAccounts, tasks, canEnable: canEnableReason === null, canEnableReason };
}

/** Puffer vor dem Zeitpunkt des Ausschaltens: Vorgaenge, deren Transaktion das Ausschalten ueberlappte, zaehlen mit. */
const CATCH_UP_MARGIN_MS = 5 * 60_000;

/**
 * Wiedereinschalten: legt fuer festgeschriebene Belege (Festschreibezeit) und Zahlungszeilen (Anlagezeit) seit dem letzten
 * Ausschalten, die keine Buchungsaufgabe haben, die fehlenden Aufgaben an (Belege vor Zahlungen, in Buchungsreihenfolge,
 * Vorgaenge vor dem Buchfuehrungsbeginn nicht). Ohne frueheres Ausschalten (erstes Einschalten) nichts: der Bestand
 * wird bewusst ueber den Bestandsaufbau gebucht. Liefert die Zahl angelegter Aufgaben.
 */
async function enqueueMissedWhileDisabledWithinTx(tx: Prisma.TransactionClient, orgId: string, actor: string): Promise<number> {
  const last = await tx.changeLog.findFirst({
    where: { orgId, entity: ACCOUNTING_SETTINGS_ENTITY, action: "DISABLE" },
    orderBy: { id: "desc" },
    select: { at: true },
  });
  if (!last) return 0;
  const since = new Date(last.at.getTime() - CATCH_UP_MARGIN_MS);
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } });
  const start = settings?.bookkeepingStart ?? null;
  const finalized = { orgId, status: { not: "DRAFT" }, number: { not: null } } as const;
  const invoices = await tx.invoice.findMany({
    where: { ...finalized, finalizedAt: { gte: since }, ...(start ? { issueDate: { gte: start } } : {}) },
    select: { id: true },
    orderBy: [{ issueDate: "asc" }, { number: "asc" }, { id: "asc" }],
  });
  const payments = await tx.payment.findMany({
    where: { createdAt: { gte: since }, invoice: finalized, ...(start ? { paidAt: { gte: start } } : {}) },
    select: { id: true },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const incomes = await tx.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", confirmedAt: { gte: since }, ...(start ? { issueDate: { gte: start } } : {}) },
    select: { id: true },
    orderBy: [{ correctsId: { sort: "asc", nulls: "first" } }, { issueDate: "asc" }, { id: "asc" }],
  });
  const incomePayments = await tx.externalIncomePayment.findMany({
    where: { orgId, createdAt: { gte: since }, income: { status: "CONFIRMED" }, ...(start ? { paidAt: { gte: start } } : {}) },
    select: { id: true },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  let clock = Date.now();
  let created = 0;
  for (const [origin, ids] of [["INVOICE", invoices.map((r) => r.id)], ["INCOME", incomes.map((r) => r.id)], ["PAYMENT", payments.map((r) => r.id)], ["INCOME_PAYMENT", incomePayments.map((r) => r.id)]] as const) {
    if (ids.length === 0) continue;
    const existing = await tx.postingTask.findMany({ where: { orgId, origin, originId: { in: ids } }, select: { originId: true } });
    const taken = new Set(existing.map((e) => e.originId));
    const fresh = ids.filter((id) => !taken.has(id));
    if (fresh.length === 0) continue;
    // Streng steigende Anlagezeit: der Lauf bucht in derselben Reihenfolge.
    await tx.postingTask.createMany({ data: fresh.map((originId) => ({ orgId, origin, originId, createdBy: actor, createdAt: new Date(clock++) })) });
    created += fresh.length;
  }
  return created;
}

/**
 * Schaltet die Buchhaltung ein oder aus. Einschalten: nur nach der Einrichtung (NOT_SET_UP), mit freigegebener
 * Umgebung (ENABLE_LOCKED). Die Bestaetigung der DATEV-Kontenzuordnung braucht nur der DATEV-Export. Ausschalten jederzeit.
 * Wiedereinschalten holt die Aufgaben der Aus-Phase in derselben Transaktion nach (`enqueueMissedWhileDisabledWithinTx`).
 */
export async function setAccountingEnabled(orgId: string, on: boolean, actor: string, options: EnvOptions = {}): Promise<AccountingSettingsView> {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const who = actor.trim();
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, enabled: true, setupCompletedAt: true } });
      if (on) {
        if (!row || !row.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
        if (!enableAllowedByEnv(env)) throw new AccountingError("ENABLE_LOCKED");
        if (row.enabled) return;
        await tx.accountingSettings.update({ where: { orgId }, data: { enabled: true, enabledAt: now, enabledBy: who }, select: { id: true } });
        const caughtUp = await enqueueMissedWhileDisabledWithinTx(tx, orgId, who);
        await appendChangeLog(tx, {
          orgId,
          entity: ACCOUNTING_SETTINGS_ENTITY,
          entityId: row.id,
          action: "ENABLE",
          actor: who,
          at: now,
          diff: caughtUp > 0 ? { enabled: true, caughtUpTasks: caughtUp } : { enabled: true },
        });
      } else {
        if (!row || !row.enabled) return;
        await tx.accountingSettings.update({ where: { orgId }, data: { enabled: false, enabledAt: null, enabledBy: null }, select: { id: true } });
        await appendChangeLog(tx, { orgId, entity: ACCOUNTING_SETTINGS_ENTITY, entityId: row.id, action: "DISABLE", actor: who, at: now, diff: { enabled: false } });
      }
    }),
  );
  return getAccountingSettings(orgId);
}

/**
 * Meldezeitraum der Zusammenfassenden Meldung festlegen (nur Oberflaeche, kein REST/MCP). Nur nach der Einrichtung
 * (NOT_SET_UP); gleicher Wert aendert nichts. Ein ChangeLog-Eintrag mit altem und neuem Wert.
 */
export async function setZmPeriod(orgId: string, rawInput: unknown, actor: string, options: Pick<EnvOptions, "now"> = {}): Promise<AccountingSettingsView> {
  const parsed = zmPeriodSchema.safeParse(rawInput);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { zmPeriod } = parsed.data;
  const now = options.now ?? new Date();
  const who = actor.trim();
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, zmPeriod: true, setupCompletedAt: true } });
      if (!row || !row.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      if (row.zmPeriod === zmPeriod) return;
      await tx.accountingSettings.update({ where: { orgId }, data: { zmPeriod }, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: ACCOUNTING_SETTINGS_ENTITY,
        entityId: row.id,
        action: "ZM_PERIOD",
        actor: who,
        at: now,
        diff: { from: row.zmPeriod, to: zmPeriod },
      });
    }),
  );
  return getAccountingSettings(orgId);
}
