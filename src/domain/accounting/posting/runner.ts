/**
 * Serieller Buchungslauf (Spec 3.4): verarbeitet die Buchungsaufgaben (`PostingTask`) je Firma nacheinander,
 * Rechnungen vor Zahlungen, dann nach Anlage (`createdAt`, `id`); offene (PENDING) und blockierte (BLOCKED, Wiederholung).
 *
 * Je Aufgabe eine eigene Transaktion in `withChangeLogRetry`: Org-Sperre (immer zuerst) -> Aufgabe neu lesen
 * (POSTED/SKIPPED = fertig) -> vorhandene aktive Buchung derselben Herkunft (= fertig, nie doppelt) -> Zuordnung bestaetigt ->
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
import { POSTING_BATCH, type PostingBlockedReason, type PostingSkippedReason } from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import { checkFiscalYearReminder } from "@/domain/accounting/fiscal-year";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { isBlocked, isSkipped } from "./journal-common";
import { findActiveEntry, istTransferMissing, journalCoveredKeys, loadPostingEnvironment, planInvoiceTask, planPaymentTask } from "./inputs";
import { markLegacyExportWithinTx } from "./legacy-export";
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
  /** Hoechstzahl erneut versuchter blockierter Aufgaben je Firma und Aufruf (Standard `BLOCKED_BATCH`, hoechstens `limit`; 0 = keine). */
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
const SKIPPED_TEXT: Readonly<Record<PostingSkippedReason, string>> = {
  BEFORE_START: "Vor dem Buchführungsbeginn, wird nicht gebucht",
  CREDIT_OFFSET: "Verrechnung mit Gutschrift, bucht über die Gutschrift",
  FOLDED_SKONTO: "Skonto, gebucht mit der zugehörigen Zahlung",
  EMPTY: "Betrag 0, keine Buchung",
  DISMISSED: "Vom Bediener verworfen, wird nicht gebucht",
};
const INTERNAL_TEXT = "Interner Fehler beim Buchen, Details im Protokoll";
const MAPPING_UNCONFIRMED_TEXT = "Kontenzuordnung nicht bestätigt";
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
  return { kind: "SKIPPED", reasonCode, reasonText: SKIPPED_TEXT[reasonCode] };
}

/** Fehler des Journal-Dienstes -> Ergebnis der Aufgabe (fachliche Gruende fest, alles andere INTERNAL). */
function outcomeOfError(e: unknown): PostingTaskOutcome {
  if (e instanceof AccountingError) {
    switch (e.code) {
      case "BEFORE_START":
        return skippedOutcome("BEFORE_START");
      case "FISCAL_YEAR_MISSING":
        return blockedOutcome("FISCAL_YEAR_MISSING", "Für das Buchungsjahr ist kein Geschäftsjahr angelegt");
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
async function recordOutcomeWithinTx(tx: Tx, orgId: string, taskId: string, outcome: NotPosted): Promise<boolean> {
  const cur = await tx.postingTask.findFirst({ where: { id: taskId, orgId }, select: { status: true, reasonCode: true, reasonText: true } });
  if (!cur || (cur.status !== "PENDING" && cur.status !== "BLOCKED")) return false;
  const same = cur.status === outcome.kind && cur.reasonCode === outcome.reasonCode && cur.reasonText === outcome.reasonText;
  const res = await tx.postingTask.updateMany({
    where: { id: taskId, orgId, status: { in: ["PENDING", "BLOCKED"] } },
    data: same
      ? { attempts: { increment: 1 } }
      : { status: outcome.kind, reasonCode: outcome.reasonCode, reasonText: outcome.reasonText, attempts: { increment: 1 } },
  });
  return res.count > 0;
}

type TxResult = { outcome: PostingTaskOutcome; recorded: boolean };

/** Bucht eine Aufgabe in einer Transaktion; blockiert/uebergangen wird in derselben Transaktion vermerkt. */
async function postWithinTx(tx: Tx, orgId: string, taskId: string, now: Date, actor: string): Promise<TxResult> {
  await lockOrganization(tx, orgId);
  const task = await tx.postingTask.findUnique({ where: { id: taskId }, select: { orgId: true, origin: true, originId: true, status: true } });
  if (!task || task.orgId !== orgId || task.status === "POSTED" || task.status === "SKIPPED") return { outcome: { kind: "DONE" }, recorded: true };
  const notPosted = async (o: PostingTaskOutcome): Promise<TxResult> => {
    if (o.kind !== "BLOCKED" && o.kind !== "SKIPPED") return { outcome: o, recorded: true };
    return (await recordOutcomeWithinTx(tx, orgId, taskId, o)) ? { outcome: o, recorded: true } : { outcome: { kind: "DONE" }, recorded: true };
  };
  if (task.origin !== "INVOICE" && task.origin !== "PAYMENT") return notPosted(blockedOutcome("INTERNAL", "Unbekannte Herkunft der Aufgabe"));

  const existing = await findActiveEntry(tx, orgId, task.origin, task.originId);
  if (existing) {
    // Fremdpfad: Zahlung unter Ist ohne Umbuchung wuerde die USt-Faelligkeit verlieren -> nicht als erledigt werten.
    if (task.origin === "PAYMENT" && (await istTransferMissing(tx, orgId, task.originId))) {
      return notPosted(blockedOutcome("MANUAL_REQUIRED", "Zahlung bereits gebucht, Umbuchung der Umsatzsteuer fehlt, von Hand klären"));
    }
    await tx.postingTask.update({
      where: { id: taskId },
      data: { status: "POSTED", journalEntryId: existing, postedAt: now, attempts: { increment: 1 }, reasonCode: null, reasonText: null },
      select: { id: true },
    });
    const transfer = task.origin === "PAYMENT" ? await findActiveEntry(tx, orgId, "TAX_TRANSFER", task.originId) : null;
    const primary = task.origin === "INVOICE" ? docItemKey(task.originId) : paymentItemKey(task.originId);
    const covered = await journalCoveredKeys(tx, orgId, task.origin, task.originId);
    await markLegacyExportWithinTx(tx, orgId, primary, covered, transfer ? [existing, transfer] : [existing]);
    await releaseDependentTasksWithinTx(tx, orgId, task.origin, task.originId);
    return { outcome: { kind: "POSTED", journalEntryId: existing }, recorded: true };
  }

  const env = await loadPostingEnvironment(tx, orgId);
  if (!env.confirmed) return notPosted(blockedOutcome("MAPPING_UNCONFIRMED", MAPPING_UNCONFIRMED_TEXT));
  const plan = task.origin === "INVOICE" ? await planInvoiceTask(tx, orgId, task.originId, env) : await planPaymentTask(tx, orgId, task.originId, env);
  if (isSkipped(plan)) return notPosted(skippedOutcome(plan.reasonCode));
  if (isBlocked(plan)) return notPosted(blockedOutcome(plan.reasonCode, plan.reasonText));

  const ids: string[] = [];
  for (const draft of plan.entries) {
    const written = await writeJournalEntryWithinTx(tx, orgId, draft, { actor, now });
    ids.push(written.id);
  }
  await tx.postingTask.update({
    where: { id: taskId },
    data: { status: "POSTED", journalEntryId: ids[0], postedAt: now, attempts: { increment: 1 }, reasonCode: null, reasonText: null },
    select: { id: true },
  });
  const primary = task.origin === "INVOICE" ? docItemKey(task.originId) : paymentItemKey(task.originId);
  await markLegacyExportWithinTx(tx, orgId, primary, plan.coveredKeys, ids);
  await releaseDependentTasksWithinTx(tx, orgId, task.origin, task.originId);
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
          return recordOutcomeWithinTx(tx, orgId, taskId, outcome);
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

/** Blockierte Aufgaben je Firma und Lauf (eigenes Budget neben den offenen, rotierend nach letztem Versuch). */
export const BLOCKED_BATCH = 100;

function latest(dates: readonly (Date | null | undefined)[]): Date | null {
  let max: Date | null = null;
  for (const d of dates) if (d && (max === null || d.getTime() > max.getTime())) max = d;
  return max;
}

/** Letzte Aenderung der Konfiguration (Einstellungen, DATEV-Zuordnung, Kontenplan, Geschaeftsjahre); Systemzeit der Zeilen. */
async function configChangedAt(orgId: string): Promise<Date | null> {
  const [acc, datev, mapping, ledger, years] = await Promise.all([
    dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { updatedAt: true } }),
    dbInternal.datevSettings.findUnique({ where: { orgId }, select: { updatedAt: true } }),
    dbInternal.datevAccountMapping.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
    dbInternal.ledgerAccount.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
    dbInternal.fiscalYear.aggregate({ where: { orgId }, _max: { updatedAt: true } }),
  ]);
  return latest([acc?.updatedAt, datev?.updatedAt, mapping._max.updatedAt, ledger._max.updatedAt, years._max.updatedAt]);
}

/** Letzter Fortschritt im Journal (zuletzt erledigte Aufgabe); loest Abhaengigkeiten (Zahlung wartet auf Rechnung). */
async function progressAt(orgId: string): Promise<Date | null> {
  const agg = await dbInternal.postingTask.aggregate({ where: { orgId, status: { in: ["POSTED", "SKIPPED"] } }, _max: { updatedAt: true } });
  return agg._max.updatedAt;
}

type TaskRow = { id: string; createdAt: Date };
const byCreated = (a: TaskRow, b: TaskRow): number => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function pendingIds(orgId: string, origin: "INVOICE" | "PAYMENT", take: number): Promise<TaskRow[]> {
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
 * Fortschritt im Journal, alle uebrigen Gruende nur nach einer Aenderung der Konfiguration seit dem letzten Versuch.
 * Ausgewaehlt nach letztem Versuch (aelteste zuerst), verarbeitet in Anlagereihenfolge; je Lauf hoechstens ein Versuch.
 */
async function blockedIds(orgId: string, origin: "INVOICE" | "PAYMENT", take: number, runStartedAt: Date): Promise<TaskRow[]> {
  if (take <= 0) return [];
  const [config, progress] = await Promise.all([configChangedAt(orgId), progressAt(orgId)]);
  const retry: Prisma.PostingTaskWhereInput[] = [{ reasonCode: "INTERNAL" }, { reasonCode: null }];
  if (progress) retry.push({ reasonCode: "DEPENDENCY", updatedAt: { lt: progress } });
  if (config) retry.push({ reasonCode: { notIn: ["INTERNAL", "DEPENDENCY"] }, updatedAt: { lt: config } });
  const rows = await dbInternal.postingTask.findMany({
    // In diesem Lauf bereits versuchte Aufgaben (updatedAt ab Laufbeginn) nicht ein zweites Mal.
    where: { orgId, origin, status: "BLOCKED", updatedAt: { lt: runStartedAt }, OR: retry },
    select: { id: true, createdAt: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take,
  });
  return rows.sort(byCreated);
}

/**
 * Serieller Buchungslauf je Firma (nur eingeschaltete Buchhaltung). Reihenfolge: offene Rechnungen, blockierte Rechnungen,
 * offene Zahlungen, blockierte Zahlungen (Zahlungen brauchen die Rechnungsbuchung). Offene Aufgaben haben Vorrang und das
 * Budget `limit`; blockierte ein eigenes kleines Budget (`BLOCKED_BATCH`), damit sie neue Aufgaben nie verdraengen.
 */
export async function runPostingTasks(opts: RunPostingTasksOptions = {}): Promise<PostingRunResult> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  const limit = Math.max(1, Math.min(opts.limit ?? POSTING_BATCH, 10_000));
  const result: PostingRunResult = { posted: 0, blocked: 0, skipped: 0, remaining: 0, blockedOpen: 0 };
  for (const orgId of await enabledOrgIds(opts.orgId)) {
    const runStartedAt = new Date();
    let pendingLeft = limit;
    let blockedLeft = Math.max(0, Math.min(opts.blockedLimit ?? BLOCKED_BATCH, limit));
    for (const origin of ["INVOICE", "PAYMENT"] as const) {
      const pending = await pendingIds(orgId, origin, pendingLeft);
      pendingLeft -= pending.length;
      const phases: (() => Promise<TaskRow[]>)[] = [async () => pending, async () => {
        const b = await blockedIds(orgId, origin, blockedLeft, runStartedAt);
        blockedLeft -= b.length;
        return b;
      }];
      for (const phase of phases) {
        for (const t of await phase()) {
          const outcome = await processPostingTask(orgId, t.id, { now, actor });
          if (outcome.kind === "POSTED") result.posted++;
          else if (outcome.kind === "BLOCKED") result.blocked++;
          else if (outcome.kind === "SKIPPED") result.skipped++;
        }
      }
    }
    result.remaining += await dbInternal.postingTask.count({ where: { orgId, status: "PENDING" } });
    result.blockedOpen += await dbInternal.postingTask.count({ where: { orgId, status: "BLOCKED" } });
  }
  return result;
}

/**
 * Scheduler-Job `accounting`: Erinnerung an das fehlende Folgejahr (ab 01.12.) und Buchungslauf fuer alle Firmen mit
 * eingeschalteter Buchhaltung. Die Sperre haelt der Scheduler-Runner (`SchedulerLock`). Der Schluessel `skipped` ist im
 * Runner fuer uebersprungene Jobs reserviert, daher heisst die Zahl der uebergangenen Aufgaben hier `skippedTasks`.
 */
export async function runAccountingJob(now: Date): Promise<Record<string, unknown>> {
  const orgIds = await enabledOrgIds();
  let fiscalYearReminders = 0;
  for (const orgId of orgIds) {
    try {
      fiscalYearReminders += await checkFiscalYearReminder(orgId, now);
    } catch (e) {
      console.error("buchungslauf: Erinnerung Geschaeftsjahr fehlgeschlagen", describeError(e));
    }
  }
  const { posted, blocked, skipped, remaining, blockedOpen } = await runPostingTasks({ now });
  return { orgs: orgIds.length, posted, blocked, skippedTasks: skipped, remaining, blockedOpen, fiscalYearReminders };
}
