/**
 * Serieller Buchungslauf (Spec 3.4): verarbeitet die Buchungsaufgaben (`PostingTask`) je Firma nacheinander,
 * Rechnungen vor Zahlungen, dann nach Anlage (`createdAt`, `id`); offene (PENDING) und blockierte (BLOCKED, Wiederholung).
 *
 * Je Aufgabe eine eigene Transaktion in `withChangeLogRetry`: Org-Sperre (immer zuerst) -> Aufgabe neu lesen
 * (POSTED/SKIPPED = fertig) -> vorhandene aktive Buchung derselben Herkunft (= fertig, nie doppelt) -> Zuordnung bestaetigt ->
 * Eingaben -> Plan (Kern) -> Regeln -> Journal-Dienst (+ Umbuchung bei Ist) -> Aufgabe POSTED.
 * Blockiert/uebergangen: Status und fester Grundtext in einer eigenen kurzen Transaktion, `attempts` + 1.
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
import { findActiveEntry, loadPostingEnvironment, planInvoiceTask, planPaymentTask } from "./inputs";

type Tx = Prisma.TransactionClient;

export interface RunPostingTasksOptions {
  /** Nur diese Firma (sonst alle Firmen mit eingeschalteter Buchhaltung). */
  orgId?: string;
  now?: Date;
  actor?: string;
  /** Hoechstzahl verarbeiteter Aufgaben je Firma und Aufruf. */
  limit?: number;
}

export interface PostingRunResult {
  posted: number;
  blocked: number;
  skipped: number;
  /** Offene Aufgaben (PENDING) der verarbeiteten Firmen nach dem Lauf. */
  remaining: number;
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

/** Haken fuer die Markierung des Altexports (T10); hier ohne Wirkung. */
async function markLegacyExportWithinTx(tx: Tx, orgId: string, journalEntryIds: readonly string[]): Promise<void> {
  void tx;
  void orgId;
  void journalEntryIds;
}

/** Bucht eine Aufgabe in einer Transaktion; blockiert/uebergangen wird nur gemeldet (Status setzt `recordOutcome`). */
async function postWithinTx(tx: Tx, orgId: string, taskId: string, now: Date, actor: string): Promise<PostingTaskOutcome> {
  await lockOrganization(tx, orgId);
  const task = await tx.postingTask.findUnique({ where: { id: taskId }, select: { orgId: true, origin: true, originId: true, status: true } });
  if (!task || task.orgId !== orgId || task.status === "POSTED" || task.status === "SKIPPED") return { kind: "DONE" };
  if (task.origin !== "INVOICE" && task.origin !== "PAYMENT") return blockedOutcome("INTERNAL", "Unbekannte Herkunft der Aufgabe");

  const existing = await findActiveEntry(tx, orgId, task.origin, task.originId);
  if (existing) {
    await tx.postingTask.update({
      where: { id: taskId },
      data: { status: "POSTED", journalEntryId: existing, postedAt: now, reasonCode: null, reasonText: null },
      select: { id: true },
    });
    return { kind: "POSTED", journalEntryId: existing };
  }

  const env = await loadPostingEnvironment(tx, orgId);
  if (!env.confirmed) return blockedOutcome("MAPPING_UNCONFIRMED", MAPPING_UNCONFIRMED_TEXT);
  const plan = task.origin === "INVOICE" ? await planInvoiceTask(tx, orgId, task.originId, env) : await planPaymentTask(tx, orgId, task.originId, env);
  if (isSkipped(plan)) return skippedOutcome(plan.reasonCode);
  if (isBlocked(plan)) return blockedOutcome(plan.reasonCode, plan.reasonText);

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
  await markLegacyExportWithinTx(tx, orgId, ids);
  return { kind: "POSTED", journalEntryId: ids[0] };
}

/** Status und Grund einer nicht gebuchten Aufgabe (eigene kurze Transaktion, POSTED/SKIPPED bleiben unberuehrt). */
async function recordOutcome(orgId: string, taskId: string, outcome: Extract<PostingTaskOutcome, { kind: "BLOCKED" | "SKIPPED" }>): Promise<boolean> {
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const res = await tx.postingTask.updateMany({
        where: { id: taskId, orgId, status: { in: ["PENDING", "BLOCKED"] } },
        data: { status: outcome.kind, reasonCode: outcome.reasonCode, reasonText: outcome.reasonText, attempts: { increment: 1 } },
      });
      return res.count > 0;
    }),
  );
}

/** Verarbeitet genau eine Aufgabe (oeffentlich fuer Tests und den Bestandsaufbau). Wirft nie. */
export async function processPostingTask(orgId: string, taskId: string, opts: { now?: Date; actor?: string } = {}): Promise<PostingTaskOutcome> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  let outcome: PostingTaskOutcome;
  try {
    outcome = await withChangeLogRetry(() => dbInternal.$transaction((tx) => postWithinTx(tx, orgId, taskId, now, actor)));
  } catch (e) {
    outcome = outcomeOfError(e);
  }
  if (outcome.kind === "BLOCKED" || outcome.kind === "SKIPPED") {
    try {
      const changed = await recordOutcome(orgId, taskId, outcome);
      if (!changed) return { kind: "DONE" };
    } catch (e) {
      console.error("buchungslauf: Status der Aufgabe nicht gespeichert", describeError(e));
      return blockedOutcome("INTERNAL", INTERNAL_TEXT);
    }
  }
  return outcome;
}

async function enabledOrgIds(orgId?: string): Promise<string[]> {
  const rows = await dbInternal.accountingSettings.findMany({
    where: { enabled: true, ...(orgId ? { orgId } : {}) },
    select: { orgId: true },
    orderBy: { orgId: "asc" },
  });
  return rows.map((r) => r.orgId);
}

/** Serieller Buchungslauf je Firma (nur eingeschaltete Buchhaltung). */
export async function runPostingTasks(opts: RunPostingTasksOptions = {}): Promise<PostingRunResult> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  const limit = Math.max(1, Math.min(opts.limit ?? POSTING_BATCH, 10_000));
  const result: PostingRunResult = { posted: 0, blocked: 0, skipped: 0, remaining: 0 };
  for (const orgId of await enabledOrgIds(opts.orgId)) {
    const tasks = await dbInternal.postingTask.findMany({
      where: { orgId, status: { in: ["PENDING", "BLOCKED"] } },
      select: { id: true },
      // INVOICE < PAYMENT (alphabetisch): Rechnungen vor Zahlungen, dann Anlagereihenfolge.
      orderBy: [{ origin: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: limit,
    });
    for (const t of tasks) {
      const outcome = await processPostingTask(orgId, t.id, { now, actor });
      if (outcome.kind === "POSTED") result.posted++;
      else if (outcome.kind === "BLOCKED") result.blocked++;
      else if (outcome.kind === "SKIPPED") result.skipped++;
    }
    result.remaining += await dbInternal.postingTask.count({ where: { orgId, status: "PENDING" } });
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
  const { posted, blocked, skipped, remaining } = await runPostingTasks({ now });
  return { orgs: orgIds.length, posted, blocked, skippedTasks: skipped, remaining, fiscalYearReminders };
}
