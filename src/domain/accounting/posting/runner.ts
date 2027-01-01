/**
 * Serieller Buchungslauf: verarbeitet die Buchungsaufgaben (`PostingTask`) je Firma nacheinander,
 * Rechnungen und Einnahmen vor ihren Zahlungen, dann nach Anlage (`createdAt`, `id`); offene (PENDING) und blockierte (BLOCKED, Wiederholung).
 *
 * Je Aufgabe eine eigene Transaktion in `withChangeLogRetry`: Org-Sperre (immer zuerst) -> Aufgabe neu lesen
 * (POSTED/SKIPPED = fertig) -> vorhandene aktive Buchung derselben Herkunft (= fertig, nie doppelt) ->
 * Eingaben -> Plan (Kern) -> Regeln -> Journal-Dienst (+ Umbuchung bei Ist) -> Aufgabe POSTED -> Markierung des Altexports
 * (`legacy-export.ts`) -> wartende Aufgaben dieser Herkunft wieder PENDING (`release.ts`).
 * Blockiert/uebergangen: Status und fester Grundtext in derselben Transaktion (nach einem Fehler in einer eigenen kurzen),
 * `attempts` + 1; gleiches Ergebnis wird nicht neu geschrieben. Blockierte Aufgaben werden nur bei Aussicht erneut versucht.
 * Ein unerwarteter Fehler blockiert nur diese Aufgabe (INTERNAL, Details nur im Protokoll), der Lauf geht weiter.
 *
 * Die Fakturierung bleibt unberuehrt: der Lauf liest Belege und Zahlungen nur und schreibt nur Journal und Aufgaben.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { describeError } from "@/lib/safe-error";
import type { Prisma } from "@/generated/prisma/client";
import { BLOCKED_BUDGET, INCOME_BLOCKED_BUDGET, POSTING_BATCH, POSTING_REASON_TEXT, RETRY_BACKOFF_MINUTES, type PostingBlockedReason, type PostingSkippedReason } from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import { ensureFiscalYears } from "@/domain/accounting/fiscal-year";
import { ensureFiscalYearsWithinTx } from "@/domain/accounting/fiscal-year-auto";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { linkRecordedPayments } from "@/domain/bank/recorded";
import { isBlocked, isSkipped } from "./journal-common";
import { findActiveEntry, istTransferMissing, journalCoveredKeys, loadPostingEnvironment, planInvoiceTask, planPaymentTask, withBookingDateOverride } from "./inputs";
import { markLegacyExportWithinTx } from "./legacy-export";
import { isPostingOrigin, POSTING_ORIGIN_ORDER, type PostingOrigin } from "./enqueue";
import { planIncomePaymentTask, planIncomeTask } from "./income";
import { docItemKey, paymentItemKey } from "./outgoing";
import { releaseDependentTasksWithinTx } from "./release";

type Tx = Prisma.TransactionClient;

export interface RunPostingTasksOptions {
  /** Nur diese Firma (sonst alle Firmen mit eingeschalteter Buchhaltung). */
  orgId?: string;
  now?: Date;
  actor?: string;
  /** Hoechstzahl verarbeiteter offener Aufgaben (PENDING) je Firma und Aufruf. */
  limit?: number;
  /** Hoechstzahl erneut versuchter blockierter Aufgaben je Firma und Aufruf (Standard `BLOCKED_BATCH`, je Herkunft begrenzt durch `BLOCKED_BUDGET`; 0 = keine). */
  blockedLimit?: number;
}

export interface PostingRunResult {
  posted: number;
  blocked: number;
  skipped: number;
  /** Offene Aufgaben (PENDING) der verarbeiteten Firmen nach dem Lauf. */
  remaining: number;
  /** Bestand blockierter Aufgaben (BLOCKED) der verarbeiteten Firmen nach dem Lauf. */
  blockedOpen: number;
}

export type PostingTaskOutcome =
  | { kind: "POSTED"; journalEntryId: string }
  | { kind: "BLOCKED"; reasonCode: PostingBlockedReason; reasonText: string }
  | { kind: "SKIPPED"; reasonCode: PostingSkippedReason; reasonText: string }
  /** Aufgabe war schon erledigt (POSTED/SKIPPED) oder existiert nicht (mehr) in dieser Firma. */
  | { kind: "DONE" };

/** Feste Grundtexte (sichtbar in REST/MCP): keine Fehlermeldungen, keine Belegdaten. */
const INTERNAL_TEXT = POSTING_REASON_TEXT.INTERNAL;
const REASON_TEXT_MAX = 200;

/** Erste Zeile, Leerraum zusammengefasst, hoechstens 200 Zeichen. */
function shortText(text: string): string {
  const first = (text.split(/\r?\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  const t = first.length > 0 ? first : INTERNAL_TEXT;
  return t.length > REASON_TEXT_MAX ? `${t.slice(0, REASON_TEXT_MAX - 1)}…` : t;
}

function blockedOutcome(reasonCode: PostingBlockedReason, reasonText: string): PostingTaskOutcome {
  return { kind: "BLOCKED", reasonCode, reasonText: shortText(reasonText) };
}

function skippedOutcome(reasonCode: PostingSkippedReason): PostingTaskOutcome {
  return { kind: "SKIPPED", reasonCode, reasonText: POSTING_REASON_TEXT[reasonCode] };
}

/** Fehler des Journal-Dienstes -> Ergebnis der Aufgabe (fachliche Gruende fest, alles andere INTERNAL). */
function outcomeOfError(e: unknown): PostingTaskOutcome {
  if (e instanceof AccountingError) {
    switch (e.code) {
      case "BEFORE_START":
        return skippedOutcome("BEFORE_START");
      case "FISCAL_YEAR_MISSING":
        return blockedOutcome("FISCAL_YEAR_MISSING", "Für das Buchungsjahr ist kein Geschäftsjahr angelegt");
      case "PERIOD_CLOSED":
        return blockedOutcome("PERIOD_CLOSED", POSTING_REASON_TEXT.PERIOD_CLOSED);
      case "ACCOUNT_UNKNOWN":
        return blockedOutcome("UNKNOWN_ACCOUNT", "Ein Konto der Buchung fehlt im Kontenplan");
      case "ACCOUNT_ARCHIVED":
        return blockedOutcome("UNKNOWN_ACCOUNT", "Ein Konto der Buchung ist archiviert");
      default:
        break;
    }
  }
  console.error("buchungslauf: Aufgabe nicht buchbar", describeError(e));
  return blockedOutcome("INTERNAL", INTERNAL_TEXT);
}

type NotPosted = Extract<PostingTaskOutcome, { kind: "BLOCKED" | "SKIPPED" }>;

/**
 * Status und Grund einer nicht gebuchten Aufgabe (POSTED/SKIPPED bleiben unberuehrt; Pruefen und Schreiben in derselben
 * Transaktion). Gleiches Ergebnis (Status, Code, Text) wird nicht neu geschrieben; nur der Versuchszaehler steigt und
 * markiert ueber `updatedAt` den letzten Versuch (Grundlage der Aenderungspruefung in `blockedIds`). Liefert false, wenn
 * die Aufgabe inzwischen erledigt ist.
 */
async function recordOutcomeWithinTx(tx: Tx, orgId: string, taskId: string, outcome: NotPosted, now: Date): Promise<boolean> {
  const cur = await tx.postingTask.findFirst({ where: { id: taskId, orgId }, select: { status: true, reasonCode: true, reasonText: true, attempts: true } });
  if (!cur || (cur.status !== "PENDING" && cur.status !== "BLOCKED")) return false;
  const same = cur.status === outcome.kind && cur.reasonCode === outcome.reasonCode && cur.reasonText === outcome.reasonText;
  const retryAfter = retryAfterOf(outcome, same, cur.attempts + 1, now);
  const res = await tx.postingTask.updateMany({
    where: { id: taskId, orgId, status: { in: ["PENDING", "BLOCKED"] } },
    data: same
      ? { attempts: { increment: 1 }, retryAfter }
      : { status: outcome.kind, reasonCode: outcome.reasonCode, reasonText: outcome.reasonText, attempts: { increment: 1 }, retryAfter },
  });
  return res.count > 0;
}

/**
 * Fruehester naechster Versuch: INTERNAL ab dem ersten Fehler, dauerhafte Gruende erst bei wiederholt gleichem Ergebnis
 * (der erste Versuch nach einer Korrektur bleibt sofort moeglich); DEPENDENCY (Freigabe per Ereignis) und uebergangene
 * Aufgaben nie. Stufe nach Versuchszahl (`RETRY_BACKOFF_MINUTES`, hoechste Stufe bleibt).
 */
function retryAfterOf(outcome: NotPosted, same: boolean, attempts: number, now: Date): Date | null {
  if (outcome.kind !== "BLOCKED" || outcome.reasonCode === "DEPENDENCY") return null;
  if (outcome.reasonCode !== "INTERNAL" && !same) return null;
  const step = outcome.reasonCode === "INTERNAL" ? attempts - 1 : attempts - 2;
  const minutes = RETRY_BACKOFF_MINUTES[Math.max(0, Math.min(step, RETRY_BACKOFF_MINUTES.length - 1))];
  return new Date(now.getTime() + minutes * 60_000);
}

const PLANNERS = { INVOICE: planInvoiceTask, PAYMENT: planPaymentTask, INCOME: planIncomeTask, INCOME_PAYMENT: planIncomePaymentTask } as const;

type TxResult = { outcome: PostingTaskOutcome; recorded: boolean };

/** Bucht eine Aufgabe in einer Transaktion; blockiert/uebergangen wird in derselben Transaktion vermerkt. */
async function postWithinTx(tx: Tx, orgId: string, taskId: string, now: Date, actor: string): Promise<TxResult> {
  await lockOrganization(tx, orgId);
  const task = await tx.postingTask.findUnique({ where: { id: taskId }, select: { orgId: true, origin: true, originId: true, status: true, bookingDateOverride: true } });
  if (!task || task.orgId !== orgId || task.status === "POSTED" || task.status === "SKIPPED") return { outcome: { kind: "DONE" }, recorded: true };
  const notPosted = async (o: PostingTaskOutcome): Promise<TxResult> => {
    if (o.kind !== "BLOCKED" && o.kind !== "SKIPPED") return { outcome: o, recorded: true };
    return (await recordOutcomeWithinTx(tx, orgId, taskId, o, now)) ? { outcome: o, recorded: true } : { outcome: { kind: "DONE" }, recorded: true };
  };
  const origin = task.origin;
  if (!isPostingOrigin(origin)) return notPosted(blockedOutcome("INTERNAL", "Unbekannte Herkunft der Aufgabe"));

  const existing = await findActiveEntry(tx, orgId, origin, task.originId);
  if (existing) {
    // Fremdpfad: Zahlung unter Ist ohne Umbuchung wuerde die USt-Faelligkeit verlieren -> nicht als erledigt werten.
    if ((origin === "PAYMENT" || origin === "INCOME_PAYMENT") && (await istTransferMissing(tx, orgId, task.originId, origin))) {
      return notPosted(blockedOutcome("MANUAL_REQUIRED", "Zahlung bereits gebucht, Umbuchung der Umsatzsteuer fehlt, von Hand klären"));
    }
    await tx.postingTask.update({
      where: { id: taskId },
      data: { status: "POSTED", journalEntryId: existing, postedAt: now, attempts: { increment: 1 }, reasonCode: null, reasonText: null, retryAfter: null },
      select: { id: true },
    });
    // Umbuchung derselben Herkunft (Zahlung bei Ist bzw. Abschlag; Schlussrechnung bei Soll mit offener Abschlagssteuer).
    if (origin === "INVOICE" || origin === "PAYMENT") {
      const transfer = await findActiveEntry(tx, orgId, "TAX_TRANSFER", task.originId);
      const primary = origin === "INVOICE" ? docItemKey(task.originId) : paymentItemKey(task.originId);
      const covered = await journalCoveredKeys(tx, orgId, origin, task.originId);
      await markLegacyExportWithinTx(tx, orgId, primary, covered, transfer ? [existing, transfer] : [existing]);
    }
    await releaseDependentTasksWithinTx(tx, orgId, origin, task.originId);
    return { outcome: { kind: "POSTED", journalEntryId: existing }, recorded: true };
  }

  await ensureFiscalYearsWithinTx(tx, orgId, now);
  const env = await loadPostingEnvironment(tx, orgId);
  const planned = await PLANNERS[origin](tx, orgId, task.originId, env);
  const plan = withBookingDateOverride(planned, task.bookingDateOverride);
  if (isSkipped(plan)) return notPosted(skippedOutcome(plan.reasonCode));
  if (isBlocked(plan)) return notPosted(blockedOutcome(plan.reasonCode, plan.reasonText));

  const ids: string[] = [];
  for (const draft of plan.entries) {
    const written = await writeJournalEntryWithinTx(tx, orgId, draft, { actor, now });
    ids.push(written.id);
  }
  await tx.postingTask.update({
    where: { id: taskId },
    data: { status: "POSTED", journalEntryId: ids[0], postedAt: now, attempts: { increment: 1 }, reasonCode: null, reasonText: null, retryAfter: null },
    select: { id: true },
  });
  // Einnahmen ohne eigene Rechnung kennt der bisherige DATEV-Export nicht: kein Vermerk noetig.
  if (origin === "INVOICE" || origin === "PAYMENT") {
    const primary = origin === "INVOICE" ? docItemKey(task.originId) : paymentItemKey(task.originId);
    await markLegacyExportWithinTx(tx, orgId, primary, plan.coveredKeys, ids);
  }
  await releaseDependentTasksWithinTx(tx, orgId, origin, task.originId);
  return { outcome: { kind: "POSTED", journalEntryId: ids[0] }, recorded: true };
}

/** Verarbeitet genau eine Aufgabe (oeffentlich fuer Tests und den Bestandsaufbau). Wirft nie. */
export async function processPostingTask(orgId: string, taskId: string, opts: { now?: Date; actor?: string } = {}): Promise<PostingTaskOutcome> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  try {
    return (await withChangeLogRetry(() => dbInternal.$transaction((tx) => postWithinTx(tx, orgId, taskId, now, actor)))).outcome;
  } catch (e) {
    // Die Buchungstransaktion ist zurueckgerollt (unter Postgres abgebrochen): Status in einer eigenen kurzen Transaktion.
    const outcome = outcomeOfError(e);
    if (outcome.kind !== "BLOCKED" && outcome.kind !== "SKIPPED") return outcome;
    try {
      const changed = await withChangeLogRetry(() =>
        dbInternal.$transaction(async (tx) => {
          await lockOrganization(tx, orgId);
          return recordOutcomeWithinTx(tx, orgId, taskId, outcome, now);
        }),
      );
      return changed ? outcome : { kind: "DONE" };
    } catch (e2) {
      console.error("buchungslauf: Status der Aufgabe nicht gespeichert", describeError(e2));
      return blockedOutcome("INTERNAL", INTERNAL_TEXT);
    }
  }
}

async function enabledOrgIds(orgId?: string): Promise<string[]> {
  const rows = await dbInternal.accountingSettings.findMany({
    where: { enabled: true, ...(orgId ? { orgId } : {}) },
    select: { orgId: true },
    orderBy: { orgId: "asc" },
  });
  return rows.map((r) => r.orgId);
}

/** Blockierte Aufgaben je Firma und Lauf (eigenes Budget neben den offenen, rotierend nach letztem Versuch): Summe der Budgets je Herkunft. */
export const BLOCKED_BATCH = BLOCKED_BUDGET.INVOICE + BLOCKED_BUDGET.PAYMENT + INCOME_BLOCKED_BUDGET.INCOME + INCOME_BLOCKED_BUDGET.INCOME_PAYMENT;

function latest(dates: readonly (Date | null | undefined)[]): Date | null {
  let max: Date | null = null;
  for (const d of dates) if (d && (max === null || d.getTime() > max.getTime())) max = d;
  return max;
}

/** Letzte Aenderung der Konfiguration (Einstellungen, DATEV-Zuordnung, Kontenplan, Geschaeftsjahre, Perioden); Systemzeit der Zeilen. */
async function configChangedAt(orgId: string): Promise<Date | null> {
  const [acc, datev, mapping, ledger, years, periods] = await Promise.all([
    dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { updatedAt: true } }),
    dbInternal.datevSettings.findUnique({ where: { orgId }, select: { updatedAt: true } }),
    dbInternal.datevAccountMapping.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
    dbInternal.ledgerAccount.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
    dbInternal.fiscalYear.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
    dbInternal.accountingPeriod.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
  ]);
  return latest([acc?.updatedAt, datev?.updatedAt, mapping._max.updatedAt, ledger._max.updatedAt, years._max.updatedAt, periods._max.updatedAt]);
}

/** Letzter Fortschritt im Journal (zuletzt erledigte Aufgabe); loest Abhaengigkeiten (Zahlung wartet auf Rechnung). */
async function progressAt(orgId: string): Promise<Date | null> {
  const agg = await dbInternal.postingTask.aggregate({ where: { orgId, status: { in: ["POSTED", "SKIPPED"] } }, _max: { updatedAt: true } });
  return agg._max.updatedAt;
}

type TaskRow = { id: string; createdAt: Date };
const byCreated = (a: TaskRow, b: TaskRow): number => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function pendingIds(orgId: string, origin: PostingOrigin, take: number): Promise<TaskRow[]> {
  if (take <= 0) return [];
  return dbInternal.postingTask.findMany({
    where: { orgId, origin, status: "PENDING" },
    select: { id: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
  });
}

/**
 * Blockierte Aufgaben, die einen neuen Versuch lohnen: INTERNAL immer (rotierend nach letztem Versuch), DEPENDENCY nach
 * Fortschritt im Journal, MAPPING_UNCONFIRMED immer (Altbestand: diese Sperre gibt es nicht mehr), alle uebrigen Gruende nur nach einer Aenderung der Konfiguration seit dem letzten Versuch.
 * Zusaetzlich nur ohne laufende Wartezeit (`retryAfter` leer oder erreicht). Ausgewaehlt nach letztem Versuch (aelteste zuerst),
 * verarbeitet in Anlagereihenfolge; je Lauf hoechstens ein Versuch.
 */
async function blockedIds(orgId: string, origin: PostingOrigin, take: number, runStartedAt: Date, clock: Date): Promise<TaskRow[]> {
  if (take <= 0) return [];
  const [config, progress] = await Promise.all([configChangedAt(orgId), progressAt(orgId)]);
  const retry: Prisma.PostingTaskWhereInput[] = [{ reasonCode: "INTERNAL" }, { reasonCode: "MAPPING_UNCONFIRMED" }, { reasonCode: null }];
  if (progress) retry.push({ reasonCode: "DEPENDENCY", updatedAt: { lt: progress } });
  if (config) retry.push({ reasonCode: { notIn: ["INTERNAL", "DEPENDENCY"] }, updatedAt: { lt: config } });
  const rows = await dbInternal.postingTask.findMany({
    // In diesem Lauf bereits versuchte Aufgaben (updatedAt ab Laufbeginn) nicht ein zweites Mal.
    // Wartezeit (`retryAfter`) bei wiederholtem Fehler: erst danach wieder versuchen.
    where: { orgId, origin, status: "BLOCKED", updatedAt: { lt: runStartedAt }, AND: [{ OR: retry }, { OR: [{ retryAfter: null }, { retryAfter: { lte: clock } }] }] },
    select: { id: true, createdAt: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take,
  });
  return rows.sort(byCreated);
}

/**
 * Serieller Buchungslauf je Firma (nur eingeschaltete Buchhaltung). Reihenfolge: offene Rechnungen, blockierte Rechnungen,
 * offene Zahlungen, blockierte Zahlungen (Zahlungen brauchen die Rechnungsbuchung). Offene Aufgaben haben Vorrang und das
 * Budget `limit`; blockierte ein eigenes Budget je Herkunft (`BLOCKED_BUDGET`, ungenutzter Rest der Rechnungen geht an die
 * Zahlungen), unabhaengig von `limit`: dauerhaft fehlerhafte Rechnungen verdraengen weder neue Aufgaben noch blockierte Zahlungen.
 */
export async function runPostingTasks(opts: RunPostingTasksOptions = {}): Promise<PostingRunResult> {
  // Ohne Testwert je Aufgabe die aktuelle Zeit (Protokoll und `postedAt` eines langen Laufs tragen sonst den Laufbeginn).
  const fixedNow = opts.now;
  const actor = opts.actor ?? "system";
  const limit = Math.max(1, Math.min(opts.limit ?? POSTING_BATCH, 10_000));
  const result: PostingRunResult = { posted: 0, blocked: 0, skipped: 0, remaining: 0, blockedOpen: 0 };
  for (const orgId of await enabledOrgIds(opts.orgId)) {
    const runStartedAt = new Date();
    let pendingLeft = limit;
    // Blockiert-Budget je Herkunft; was die Rechnungen nicht brauchen, steht den Zahlungen zusaetzlich zur Verfuegung.
    const blockedTotal = Math.max(0, opts.blockedLimit ?? BLOCKED_BATCH);
    let blockedUsed = 0;
    let invoiceBudgetUnused = 0;
    for (const origin of POSTING_ORIGIN_ORDER) {
      const cap = origin === "INVOICE" ? BLOCKED_BUDGET.INVOICE : origin === "PAYMENT" ? BLOCKED_BUDGET.PAYMENT + invoiceBudgetUnused : INCOME_BLOCKED_BUDGET[origin];
      const blockedLeft = Math.max(0, Math.min(cap, blockedTotal - blockedUsed));
      const pending = await pendingIds(orgId, origin, pendingLeft);
      pendingLeft -= pending.length;
      const phases: (() => Promise<TaskRow[]>)[] = [async () => pending, async () => {
        const b = await blockedIds(orgId, origin, blockedLeft, runStartedAt, fixedNow ?? runStartedAt);
        blockedUsed += b.length;
        if (origin === "INVOICE") invoiceBudgetUnused = Math.max(0, BLOCKED_BUDGET.INVOICE - b.length);
        return b;
      }];
      for (const phase of phases) {
        for (const t of await phase()) {
          const outcome = await processPostingTask(orgId, t.id, { now: fixedNow ?? new Date(), actor });
          if (outcome.kind === "POSTED") result.posted++;
          else if (outcome.kind === "BLOCKED") result.blocked++;
          else if (outcome.kind === "SKIPPED") result.skipped++;
        }
      }
    }
    // Zahlungen sind jetzt gebucht: PayPal-Umsaetze, die dazu gehoeren, verbinden und mit buchen.
    await linkRecordedPayments(orgId, { now: fixedNow ?? new Date() });
    result.remaining += await dbInternal.postingTask.count({ where: { orgId, status: "PENDING" } });
    result.blockedOpen += await dbInternal.postingTask.count({ where: { orgId, status: "BLOCKED" } });
  }
  return result;
}

/**
 * Scheduler-Job `accounting`: neues Geschaeftsjahr (ab 01.12. das naechste) und Buchungslauf fuer alle Firmen mit
 * eingeschalteter Buchhaltung. Die Sperre haelt der Scheduler-Runner (`SchedulerLock`). Der Schluessel `skipped` ist im
 * Runner fuer uebersprungene Jobs reserviert, daher heisst die Zahl der uebergangenen Aufgaben hier `skippedTasks`.
 */
export async function runAccountingJob(now: Date): Promise<Record<string, unknown>> {
  const orgIds = await enabledOrgIds();
  let fiscalYearsCreated = 0;
  for (const orgId of orgIds) {
    try {
      fiscalYearsCreated += (await ensureFiscalYears(orgId, now)).length;
    } catch (e) {
      console.error("buchungslauf: Geschäftsjahr nicht angelegt", describeError(e));
    }
  }
  const { posted, blocked, skipped, remaining, blockedOpen } = await runPostingTasks({ now });
  return { orgs: orgIds.length, posted, blocked, skippedTasks: skipped, remaining, blockedOpen, fiscalYearsCreated };
}
