/**
 * "Buchungen klären": Liste der offenen und blockierten Buchungsaufgaben mit festem Grund und erlaubten Aktionen
 * sowie die Klär-Aktionen (Schreibpfade, GoBD). Jede Aktion läuft in einer Transaktion in `withChangeLogRetry`, nimmt
 * zuerst die Org-Sperre, prüft eingerichtet und eingeschaltet, schreibt einen ChangeLog-Eintrag `POSTING_TASK`/<Aktion>
 * (mit Grundcode und Begründung) und setzt Aufgaben ausschließlich über `resetPostingTaskWithinTx` bzw. mit dem
 * Journal-Dienst um. Falscher Status oder Grund der Aufgabe -> `TASK_STATE`.
 *
 * - `retryTasks`: blockierte Aufgaben wieder offen (ohne Wartezeit, `retryAfter` leer).
 * - `addMissingAccount`: Konto anlegen (Nummer und Bezeichnung nennt der Bediener, nie geraten); alle Aufgaben mit
 *   `MISSING_MAPPING|UNKNOWN_ACCOUNT|MISSING_TAX_ACCOUNT|FISCAL_YEAR_MISSING` werden wieder offen.
 * - `bookInNextOpenMonth`: nur `PERIOD_CLOSED`; Ausweichdatum = 1. des ältesten offenen Monats nach dem Quellmonat.
 * - `resolveManually`: Buchung von Hand (Journal mit Herkunft = Aufgabe, Kennzahlen über `deriveKz`), Aufgabe POSTED
 *   mit Lösung MANUAL; danach werden wartende Aufgaben freigegeben und der Altexport markiert. Erlaubt bei den Gründen
 *   `MANUAL_REQUIRED|DIFFERENZ|PRE_START_INVOICE|IST_CREDIT_AFTER_PAYMENT` und bei einer von Hand gelösten oder
 *   bestätigten Aufgabe, deren Buchung storniert wurde (neue Buchung `#n`; ist die Buchung noch aktiv: `DUPLICATE_ORIGIN`).
 *   Der Storno einer solchen Buchung setzt die Aufgabe selbst wieder auf BLOCKED `MANUAL_REQUIRED` (manual-entry.ts).
 *   Ein gewähltes Datum liegt zwischen Belegdatum und morgen (`BOOKING_DATE_INVALID`); Zeilen auf Forderungen bzw.
 *   Verbindlichkeiten tragen den Kunden der Quelle.
 * - `previewIstCredit` / `confirmIstCredit`: nur `IST_CREDIT_AFTER_PAYMENT`; Vorschau und Buchung sind dieselbe Planung
 *   (`planIstCreditAfterTransfer`), Lösung CONFIRMED. Optional prüft `confirmIstCredit` den Digest der Vorschau.
 * - `dismissTask`: ohne Buchung erledigen (SKIPPED `DISMISSED`, Lösung DISMISSED) nur mit Begründung und nur bei den
 *   Gründen der Handbuchung; eine wartende Aufgabe (DEPENDENCY) nur, wenn ihre Quelle ohne Buchung erledigt ist.
 */
import { readTransaction } from "@/lib/db-read";
import { createHash } from "node:crypto";
import { z, ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal, prisma } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { AccountingError } from "./errors";
import { ensureFiscalYearsWithinTx } from "./fiscal-year-auto";
import { MAX_JOURNAL_CENTS, POSTING_REASON, POSTING_REASON_TEXT } from "./constants";
import { ACCOUNTING_CHARTS, JOURNAL_SIDES, LEDGER_KINDS, type LedgerKind } from "@/schemas/accounting";
import { TAX_CODE_LIST } from "./tax-code/codes";
import { chartRows } from "./chart";
import { isSystemKey } from "./chart/system-keys";
import { ADD_ACCOUNT_RELEASE_REASONS, DISMISS_REASONS, MANUAL_RESOLVE_REASONS, clarifyActionsFor, clarifyGuide, type ClarifyAction } from "./clarify-texts";
import { cleanJournalText, type JournalEntryDraft, type JournalLineDraft } from "./journal/draft";
import { writeJournalEntryWithinTx } from "./journal/write";
import { nextOpenMonthStartWithinTx } from "./journal/bookable";
import { deriveKz } from "./posting/kz";
import { planIstCreditAfterTransfer } from "./posting/ist-credit";
import { resetPostingTaskWithinTx } from "./posting/reset-task";
import { releaseDependentTasksWithinTx } from "./posting/release";
import { markLegacyExportWithinTx } from "./posting/legacy-export";
import { docItemKey, paymentItemKey, planOutgoingDocument } from "./posting/outgoing";
import { findActiveEntry, loadInvoiceLedger, loadPostingEnvironment, withBookingDateOverride } from "./posting/inputs";
import { berlinDay, isBlocked, isSkipped } from "./posting/journal-common";
import { incomeRefs } from "@/domain/income/refs";
import { isPostingOrigin, type PostingOrigin } from "./posting/enqueue";
import { loadDocInputs } from "@/domain/export/datev/load";

type Tx = Prisma.TransactionClient;

export const POSTING_TASK_ENTITY = "POSTING_TASK";
export const LEDGER_ACCOUNT_ENTITY = "LEDGER_ACCOUNT";

/** Höchstzahl Aufgaben je Sammelaktion (erneut versuchen). */
export const CLARIFY_RETRY_MAX = 200;

interface Options {
  now?: Date;
}

// ---------------------------------------------------------------------------------------------------------------------
// Eingaben (Zod)

const REASON_MESSAGE = "Begründung: 10 bis 500 Zeichen";
const reasonSchema = z.string(REASON_MESSAGE).trim().min(10, REASON_MESSAGE).max(500, REASON_MESSAGE);
const idSchema = z.string("Id fehlt").min(1).max(100);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = z
  .string("Datum: Tag im Format JJJJ-MM-TT")
  .regex(ISO_DAY, "Datum: Tag im Format JJJJ-MM-TT")
  .refine((s) => new Date(`${s}T00:00:00.000Z`).toISOString().slice(0, 10) === s, "Datum: Tag im Format JJJJ-MM-TT");
const accountNumberSchema = z.number("Konto: ganze Zahl von 1 bis 99999999").int().min(1).max(99_999_999);
const taxCodeSchema = z.string("Steuerschlüssel: unbekannt").refine((v) => TAX_CODE_LIST.some((t) => t.code === v), "Steuerschlüssel: unbekannt");

const retrySchema = z.union([
  z.object({ ids: z.array(idSchema).min(1).max(CLARIFY_RETRY_MAX) }).strict(),
  z.object({ reason: z.enum(POSTING_REASON.BLOCKED) }).strict(),
]);
export type RetrySelection = z.input<typeof retrySchema>;

const missingAccountSchema = z
  .object({
    systemKey: z.string().trim().min(1).max(60).optional(),
    number: accountNumberSchema,
    name: z.string("Kontobezeichnung: 1 bis 60 Zeichen").trim().min(1, "Kontobezeichnung: 1 bis 60 Zeichen").max(60, "Kontobezeichnung: 1 bis 60 Zeichen"),
    kind: z.enum(LEDGER_KINDS).optional(),
  })
  .strict();
export type MissingAccountRequest = z.input<typeof missingAccountSchema>;

const manualLineSchema = z
  .object({
    accountNumber: accountNumberSchema,
    side: z.enum(JOURNAL_SIDES),
    amountCents: z.number("Betrag: ganze Cent von 1 bis 21474836,47 EUR").int().min(1).max(MAX_JOURNAL_CENTS),
    taxCode: taxCodeSchema.optional(),
    vatBaseCents: z.number("Bemessungsgrundlage: ganze Cent").int().min(-MAX_JOURNAL_CENTS).max(MAX_JOURNAL_CENTS).optional(),
    text: z.string().trim().min(1).max(200).optional(),
    settlesEntryId: idSchema.optional(),
  })
  .strict();

const resolveSchema = z
  .object({
    reason: reasonSchema,
    lines: z.array(manualLineSchema).min(2, "Mindestens zwei Zeilen").max(50, "Höchstens 50 Zeilen"),
    /** Buchungsdatum (Standard: Belegdatum bzw. Ausweichdatum der Aufgabe). */
    date: isoDay.optional(),
    text: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type ManualResolution = z.input<typeof resolveSchema>;

const dismissSchema = z.object({ reason: reasonSchema }).strict();

export const clarifyListQuerySchema = z
  .object({
    status: z.enum(["PENDING", "BLOCKED"]).optional(),
    reason: z.enum(POSTING_REASON.BLOCKED).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().min(1).max(200).optional(),
  })
  .strict();
export type ClarifyListQuery = z.input<typeof clarifyListQuerySchema>;

function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  try {
    return schema.parse(input);
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}

function cleanActor(actor: string): string {
  const a = typeof actor === "string" ? actor.trim() : "";
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

function checkedNow(now: Date | undefined): Date {
  const n = now ?? new Date();
  if (!(n instanceof Date) || Number.isNaN(n.getTime())) throw new AccountingError("VALIDATION");
  return n;
}

function checkedId(id: unknown): string {
  if (typeof id !== "string" || id.length === 0 || id.length > 100) throw new AccountingError("VALIDATION");
  return id;
}

async function assertEnabledWithinTx(tx: Tx, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

// ---------------------------------------------------------------------------------------------------------------------
// Quelle einer Aufgabe

interface TaskRow {
  id: string;
  origin: string;
  originId: string;
  status: string;
  reasonCode: string | null;
  resolution: string | null;
  journalEntryId: string | null;
  bookingDateOverride: Date | null;
}

const TASK_ROW = { id: true, origin: true, originId: true, status: true, reasonCode: true, resolution: true, journalEntryId: true, bookingDateOverride: true } as const;

async function loadTaskWithinTx(tx: Tx, orgId: string, taskId: string): Promise<TaskRow> {
  const t = await tx.postingTask.findFirst({ where: { id: taskId, orgId }, select: TASK_ROW });
  if (!t) throw new AccountingError("VALIDATION");
  return t;
}

export interface TaskSource {
  kind: PostingOrigin;
  /** Belegnummer der Rechnung (bei Zahlungen die der zugehörigen Rechnung). */
  number: string | null;
  date: Date;
  /** Bruttobetrag des Belegs bzw. Betrag der Zahlung in Cent (Vorzeichen wie im Beleg). */
  amountCents: number;
}

async function loadSources(db: Tx, orgId: string, tasks: readonly { origin: string; originId: string }[]): Promise<Map<string, TaskSource>> {
  const out = new Map<string, TaskSource>();
  const invoiceIds = tasks.filter((t) => t.origin === "INVOICE").map((t) => t.originId);
  const paymentIds = tasks.filter((t) => t.origin === "PAYMENT").map((t) => t.originId);
  if (invoiceIds.length > 0) {
    const rows = await db.invoice.findMany({ where: { orgId, id: { in: invoiceIds } }, select: { id: true, number: true, issueDate: true, grossTotalCents: true } });
    for (const r of rows) out.set(`INVOICE:${r.id}`, { kind: "INVOICE", number: r.number, date: r.issueDate, amountCents: r.grossTotalCents });
  }
  if (paymentIds.length > 0) {
    const rows = await db.payment.findMany({ where: { id: { in: paymentIds }, invoice: { orgId } }, select: { id: true, paidAt: true, amountCents: true, invoice: { select: { number: true } } } });
    for (const r of rows) out.set(`PAYMENT:${r.id}`, { kind: "PAYMENT", number: r.invoice.number, date: r.paidAt, amountCents: r.amountCents });
  }
  const incomeTasks = tasks.filter((t) => t.origin === "INCOME" || t.origin === "INCOME_PAYMENT");
  if (incomeTasks.length > 0) {
    for (const [id, r] of await incomeRefs(db, orgId, incomeTasks.map((t) => t.originId))) out.set(`${r.origin}:${id}`, { kind: r.origin, number: r.number, date: r.date, amountCents: r.amountCents });
  }
  return out;
}

async function sourceOf(tx: Tx, orgId: string, task: Pick<TaskRow, "origin" | "originId">): Promise<TaskSource> {
  const s = (await loadSources(tx, orgId, [task])).get(`${task.origin}:${task.originId}`);
  if (!s) throw new AccountingError("VALIDATION");
  return s;
}

function primaryKey(task: Pick<TaskRow, "origin" | "originId">): string {
  return task.origin === "INVOICE" || task.origin === "INCOME" ? docItemKey(task.originId) : paymentItemKey(task.originId);
}

function narrowOrigin(origin: string): PostingOrigin {
  if (!isPostingOrigin(origin)) throw new AccountingError("TASK_STATE");
  return origin;
}

async function logTask(tx: Tx, orgId: string, taskId: string, action: string, actor: string, at: Date, diff: Record<string, unknown>): Promise<void> {
  await appendChangeLog(tx, { orgId, entity: POSTING_TASK_ENTITY, entityId: taskId, action, actor, at, diff });
}

// ---------------------------------------------------------------------------------------------------------------------
// Liste

export interface ClarificationItem {
  id: string;
  origin: string;
  originId: string;
  status: string;
  reasonCode: string | null;
  /** Fester Grundtext aus dem Grundcode (nie Freitext aus der Datenbank). */
  reasonText: string | null;
  hint: string | null;
  actions: readonly ClarifyAction[];
  attempts: number;
  /** Frühester nächster automatischer Versuch (Wartezeit nach wiederholtem Fehler). */
  retryAfter: Date | null;
  bookingDateOverride: Date | null;
  createdAt: Date;
  ageDays: number;
  source: TaskSource | null;
}

export interface ClarificationList {
  items: ClarificationItem[];
  nextCursor: string | null;
  total: number;
  /** Zähler über alle offenen und blockierten Aufgaben der Firma (unabhängig von Filter und Seite). */
  counts: { total: number; pending: number; byReason: Record<string, number> };
}

const DAY_MS = 86_400_000;

export async function listClarifications(orgId: string, input: ClarifyListQuery = {}, options: Options = {}): Promise<ClarificationList> {
  const q = parseOrThrow(clarifyListQuerySchema, input);
  const now = checkedNow(options.now);
  if (q.status === "PENDING" && q.reason !== undefined) throw new AccountingError("VALIDATION");
  const statuses = q.reason !== undefined ? ["BLOCKED"] : q.status !== undefined ? [q.status] : ["PENDING", "BLOCKED"];
  const where = { orgId, status: { in: statuses }, ...(q.reason !== undefined ? { reasonCode: q.reason } : {}) };
  if (q.cursor !== undefined && !(await prisma.postingTask.findFirst({ where: { id: q.cursor, orgId }, select: { id: true } }))) throw new AccountingError("VALIDATION");

  const [total, rows, groups] = await Promise.all([
    prisma.postingTask.count({ where }),
    prisma.postingTask.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: q.limit + 1,
      ...(q.cursor !== undefined ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { ...TASK_ROW, attempts: true, retryAfter: true, createdAt: true },
    }),
    prisma.postingTask.groupBy({ by: ["status", "reasonCode"], where: { orgId, status: { in: ["PENDING", "BLOCKED"] } }, _count: { _all: true } }),
  ]);
  const page = rows.slice(0, q.limit);
  const sources = await readTransaction((tx) => loadSources(tx, orgId, page));
  const items = page.map((t): ClarificationItem => {
    const guide = t.status === "BLOCKED" && t.reasonCode !== null ? clarifyGuide(t.reasonCode) : null;
    return {
      id: t.id,
      origin: t.origin,
      originId: t.originId,
      status: t.status,
      reasonCode: t.reasonCode,
      reasonText: guide?.text ?? null,
      hint: guide?.hint ?? null,
      actions: clarifyActionsFor(t.status, t.reasonCode),
      attempts: t.attempts,
      retryAfter: t.retryAfter,
      bookingDateOverride: t.bookingDateOverride,
      createdAt: t.createdAt,
      ageDays: Math.max(0, Math.floor((now.getTime() - t.createdAt.getTime()) / DAY_MS)),
      source: sources.get(`${t.origin}:${t.originId}`) ?? null,
    };
  });
  const counts: ClarificationList["counts"] = { total: 0, pending: 0, byReason: {} };
  for (const g of groups) {
    const n = g._count._all;
    counts.total += n;
    if (g.status === "PENDING") counts.pending += n;
    else {
      const key = g.reasonCode ?? "UNKNOWN";
      counts.byReason[key] = (counts.byReason[key] ?? 0) + n;
    }
  }
  return { items, nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null, total, counts };
}

// ---------------------------------------------------------------------------------------------------------------------
// Erneut versuchen

export async function retryTasks(orgId: string, selection: RetrySelection, actor: string, options: Options = {}): Promise<{ reset: number; capped: boolean }> {
  const sel = parseOrThrow(retrySchema, selection);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      let tasks: { id: string; reasonCode: string | null; status: string }[];
      if ("ids" in sel) {
        const ids = [...new Set(sel.ids)];
        tasks = await tx.postingTask.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, reasonCode: true, status: true } });
        if (tasks.length !== ids.length) throw new AccountingError("VALIDATION");
        if (tasks.some((t) => t.status !== "BLOCKED")) throw new AccountingError("TASK_STATE");
      } else {
        tasks = await tx.postingTask.findMany({
          where: { orgId, status: "BLOCKED", reasonCode: sel.reason },
          select: { id: true, reasonCode: true, status: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: CLARIFY_RETRY_MAX + 1,
        });
      }
      const capped = tasks.length > CLARIFY_RETRY_MAX && !("ids" in sel);
      if (capped) tasks = tasks.slice(0, CLARIFY_RETRY_MAX);
      let reset = 0;
      for (const t of tasks) {
        if (!(await resetPostingTaskWithinTx(tx, orgId, t.id))) throw new AccountingError("TASK_STATE");
        reset += 1;
        await logTask(tx, orgId, t.id, "RETRY", who, now, { reasonCode: t.reasonCode });
      }
      return { reset, capped };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Konto nachtragen

export interface AddedAccountResult {
  accountId: string;
  number: number;
  /** Wieder offen gewordene Aufgaben. */
  released: number;
}

export async function addMissingAccount(orgId: string, raw: MissingAccountRequest, actor: string, options: Options = {}): Promise<AddedAccountResult> {
  const input = parseOrThrow(missingAccountSchema, raw);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true } });
      const chart = ACCOUNTING_CHARTS.find((c) => c === settings?.chart);
      if (!chart) throw new AccountingError("NOT_SET_UP");

      if (await tx.ledgerAccount.findUnique({ where: { orgId_number: { orgId, number: input.number } }, select: { id: true } })) throw new AccountingError("VALIDATION");
      let kind: LedgerKind | undefined = input.kind;
      let euerKey: string | null = null;
      let defaultTaxCode: string | null = null;
      if (input.systemKey !== undefined) {
        if (!isSystemKey(input.systemKey)) throw new AccountingError("VALIDATION");
        if (await tx.ledgerAccount.findFirst({ where: { orgId, systemKey: input.systemKey }, select: { id: true } })) throw new AccountingError("VALIDATION");
        const row = chartRows(chart).find((r) => r.systemKey === input.systemKey);
        if (!row) throw new AccountingError("VALIDATION");
        kind = kind ?? row.kind;
        euerKey = row.euerKey ?? null;
        defaultTaxCode = row.defaultTaxCode ?? null;
      }
      if (kind === undefined) throw new AccountingError("VALIDATION");

      const created = await tx.ledgerAccount.create({
        data: { orgId, number: input.number, name: input.name, kind, systemKey: input.systemKey ?? null, euerKey, defaultTaxCode, system: input.systemKey !== undefined },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: LEDGER_ACCOUNT_ENTITY,
        entityId: created.id,
        action: "CREATE",
        actor: who,
        at: now,
        diff: { number: input.number, name: input.name, kind, systemKey: input.systemKey ?? null, via: "CLARIFY" },
      });

      const tasks = await tx.postingTask.findMany({
        where: { orgId, status: "BLOCKED", reasonCode: { in: [...ADD_ACCOUNT_RELEASE_REASONS] } },
        select: { id: true, reasonCode: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      let released = 0;
      for (const t of tasks) {
        if (!(await resetPostingTaskWithinTx(tx, orgId, t.id))) continue;
        released += 1;
        await logTask(tx, orgId, t.id, "ADD_ACCOUNT", who, now, { reasonCode: t.reasonCode, accountNumber: input.number });
      }
      return { accountId: created.id, number: input.number, released };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Im nächsten offenen Monat buchen

export async function bookInNextOpenMonth(orgId: string, taskId: string, actor: string, options: Options = {}): Promise<{ bookingDate: Date }> {
  const id = checkedId(taskId);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const task = await loadTaskWithinTx(tx, orgId, id);
      if (task.status !== "BLOCKED" || task.reasonCode !== "PERIOD_CLOSED") throw new AccountingError("TASK_STATE");
      const src = await sourceOf(tx, orgId, task);
      const day = await nextOpenMonthStartWithinTx(tx, orgId, src.date, now);
      await ensureFiscalYearsWithinTx(tx, orgId, now);
      const fiscalYear = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinParts(day).year } }, select: { id: true } });
      if (!fiscalYear) throw new AccountingError("FISCAL_YEAR_MISSING");
      if (!(await resetPostingTaskWithinTx(tx, orgId, task.id, { bookingDateOverride: day }))) throw new AccountingError("TASK_STATE");
      await logTask(tx, orgId, task.id, "BOOK_NEXT_OPEN_MONTH", who, now, { reasonCode: task.reasonCode, bookingDateOverride: day.toISOString() });
      return { bookingDate: day };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Von Hand buchen

const MANUAL_REASON_SET: ReadonlySet<string> = new Set(MANUAL_RESOLVE_REASONS);

export interface ManualResolutionResult {
  journalEntryId: string;
  fiscalYear: number;
  seq: number;
  bookingDate: Date;
}

function eligibleForManual(task: TaskRow): boolean {
  if (task.status === "BLOCKED") return task.reasonCode !== null && MANUAL_REASON_SET.has(task.reasonCode);
  return task.status === "POSTED" && (task.resolution === "MANUAL" || task.resolution === "CONFIRMED");
}

/** Aufgabe nach einer Buchung: POSTED, Lösung, Freigabe wartender Aufgaben und Markierung des Altexports. */
async function finishPostedWithinTx(
  tx: Tx,
  orgId: string,
  task: TaskRow,
  entryId: string,
  resolution: "MANUAL" | "CONFIRMED",
  note: string | null,
  now: Date,
): Promise<void> {
  await resetPostingTaskWithinTx(tx, orgId, task.id); // Wartezeit, Versuche und Grund leeren (bei erledigter Aufgabe ohne Wirkung)
  await tx.postingTask.update({
    where: { id: task.id },
    data: {
      status: "POSTED",
      journalEntryId: entryId,
      postedAt: now,
      reasonCode: null,
      reasonText: null,
      retryAfter: null,
      resolution,
      resolutionNote: note,
    },
    select: { id: true },
  });
  const key = primaryKey(task);
  const origin = narrowOrigin(task.origin);
  // Der bisherige DATEV-Export kennt nur eigene Rechnungen und ihre Zahlungen.
  if (origin === "INVOICE" || origin === "PAYMENT") await markLegacyExportWithinTx(tx, orgId, key, [key], [entryId]);
  await releaseDependentTasksWithinTx(tx, orgId, origin, task.originId);
}

/** Sammelkonten, deren Zeilen den Kunden der Quelle tragen. */
const PERSONAL_SYSTEM_KEYS: ReadonlySet<string> = new Set(["RECEIVABLES", "PAYABLES"]);

/** Kunde der Quelle: Rechnung `customerId`, Zahlung `customerId` der Rechnung. */
async function sourceCustomerId(tx: Tx, orgId: string, task: Pick<TaskRow, "origin" | "originId">): Promise<string | null> {
  if (task.origin === "INVOICE") {
    return (await tx.invoice.findFirst({ where: { id: task.originId, orgId }, select: { customerId: true } }))?.customerId ?? null;
  }
  if (task.origin === "INCOME" || task.origin === "INCOME_PAYMENT") return (await incomeRefs(tx, orgId, [task.originId])).get(task.originId)?.customerId ?? null;
  const p = await tx.payment.findFirst({ where: { id: task.originId, invoice: { orgId } }, select: { invoice: { select: { customerId: true } } } });
  return p?.invoice.customerId ?? null;
}

/** Gewähltes Buchungsdatum frühestens am Belegdatum, spätestens morgen (Berliner Kalendertage), sonst BOOKING_DATE_INVALID. */
function assertManualBookingDay(bookingDay: Date, documentDay: Date, now: Date): void {
  const today = berlinParts(now);
  const latest = berlinMidnight(today.year, today.month, today.day + 1);
  if (bookingDay.getTime() < documentDay.getTime() || bookingDay.getTime() > latest.getTime()) throw new AccountingError("BOOKING_DATE_INVALID");
}

const MANUAL_LABEL: Readonly<Record<PostingOrigin, string>> = { INVOICE: "Rechnung", PAYMENT: "Zahlung zu Rechnung", INCOME: "Einnahme", INCOME_PAYMENT: "Zahlung zu Einnahme" };

export async function resolveManually(orgId: string, taskId: string, raw: ManualResolution, actor: string, options: Options = {}): Promise<ManualResolutionResult> {
  const id = checkedId(taskId);
  const input = parseOrThrow(resolveSchema, raw);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const task = await loadTaskWithinTx(tx, orgId, id);
      if (!eligibleForManual(task)) throw new AccountingError("TASK_STATE");
      const origin = narrowOrigin(task.origin);
      const src = await sourceOf(tx, orgId, task);

      const numbers = [...new Set(input.lines.map((l) => l.accountNumber))];
      const accounts = await tx.ledgerAccount.findMany({ where: { orgId, number: { in: numbers } }, select: { number: true, kind: true, systemKey: true, archived: true } });
      const byNumber = new Map(accounts.map((a) => [a.number, a]));
      // Kunde der Quelle an Zeilen auf dem Forderungs-/Verbindlichkeiten-Sammelkonto (wie im Buchungslauf).
      const customerId = await sourceCustomerId(tx, orgId, task);
      const lines: JournalLineDraft[] = input.lines.map((l) => {
        const acc = byNumber.get(l.accountNumber);
        if (!acc) throw new AccountingError("ACCOUNT_UNKNOWN");
        if (acc.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
        const kind = LEDGER_KINDS.find((k) => k === acc.kind);
        if (!kind) throw new AccountingError("VALIDATION");
        const kz = deriveKz({ side: l.side, taxCode: l.taxCode ?? null, vatBaseCents: l.vatBaseCents ?? null }, { number: acc.number, kind, systemKey: acc.systemKey });
        return {
          accountNumber: l.accountNumber,
          side: l.side,
          amountCents: l.amountCents,
          taxCode: l.taxCode ?? null,
          vatKz: kz.vatKz,
          vatBaseCents: kz.vatBaseCents,
          settlesEntryId: l.settlesEntryId ?? null,
          customerId: acc.systemKey !== null && PERSONAL_SYSTEM_KEYS.has(acc.systemKey) ? customerId : null,
          text: l.text ?? null,
        };
      });

      const documentDate = berlinDay(src.date);
      const bookingDate = input.date !== undefined ? berlinDay(new Date(`${input.date}T12:00:00.000Z`)) : task.bookingDateOverride !== null ? berlinDay(task.bookingDateOverride) : documentDate;
      if (input.date !== undefined) assertManualBookingDay(bookingDate, documentDate, now);
      const label = MANUAL_LABEL[origin];
      const draft: JournalEntryDraft = {
        origin,
        originId: task.originId,
        documentDate,
        bookingDate,
        text: input.text ?? cleanJournalText(src.number !== null ? `${label} ${src.number} von Hand gebucht` : `${label} von Hand gebucht`),
        reason: input.reason,
        lines,
      };
      const written = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
      await finishPostedWithinTx(tx, orgId, task, written.id, "MANUAL", input.reason, now);
      await logTask(tx, orgId, task.id, "RESOLVE_MANUALLY", who, now, {
        reasonCode: task.reasonCode,
        previousStatus: task.status,
        reason: input.reason,
        journalEntryId: written.id,
      });
      return { journalEntryId: written.id, fiscalYear: written.fiscalYear, seq: written.seq, bookingDate: written.bookingDate };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Ist-Gutschrift nach Umbuchung

export interface IstCreditPreviewLine {
  accountNumber: number;
  side: "D" | "C";
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
}

export type IstCreditPreview =
  | { kind: "BOOK"; documentDate: Date; bookingDate: Date; text: string; lines: IstCreditPreviewLine[]; digest: string }
  | { kind: "BLOCKED"; reasonCode: string; reasonText: string };

function digestOf(draft: JournalEntryDraft): string {
  const body = {
    o: draft.origin,
    i: draft.originId ?? null,
    d: draft.documentDate.getTime(),
    b: draft.bookingDate.getTime(),
    l: draft.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode ?? null, l.vatKz ?? null, l.vatBaseCents ?? null, l.settlesEntryId ?? null]),
  };
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

async function planIstCreditWithinTx(tx: Tx, orgId: string, task: TaskRow): Promise<{ kind: "BOOK"; draft: JournalEntryDraft } | { kind: "BLOCKED"; reasonCode: string; reasonText: string }> {
  if (task.status !== "BLOCKED" || task.reasonCode !== "IST_CREDIT_AFTER_PAYMENT" || task.origin !== "INVOICE") throw new AccountingError("TASK_STATE");
  const env = await loadPostingEnvironment(tx, orgId);
  const [doc] = await loadDocInputs(tx, orgId, [task.originId]);
  if (!doc || doc.type !== "CREDIT_NOTE") throw new AccountingError("TASK_STATE");
  const row = await tx.invoice.findFirst({ where: { id: task.originId, orgId }, select: { correctsInvoiceId: true } });
  if (!row?.correctsInvoiceId) throw new AccountingError("TASK_STATE");
  const ledger = await loadInvoiceLedger(tx, orgId, row.correctsInvoiceId);
  if (!ledger) throw new AccountingError("TASK_STATE");
  const plan = planOutgoingDocument(doc, env.context);
  const result = planIstCreditAfterTransfer({ creditPlan: { doc, plan }, correctedLedger: ledger, accounts: env.accounts });
  if (isBlocked(result)) return { kind: "BLOCKED", reasonCode: result.reasonCode, reasonText: result.reasonText };
  if (isSkipped(result)) return { kind: "BLOCKED", reasonCode: result.reasonCode, reasonText: POSTING_REASON_TEXT[result.reasonCode] };
  const withOverride = withBookingDateOverride({ entries: [result], coveredKeys: [] }, task.bookingDateOverride);
  const [draft] = "entries" in withOverride ? withOverride.entries : [];
  if (!draft) throw new AccountingError("VALIDATION");
  return { kind: "BOOK", draft };
}

export async function previewIstCredit(orgId: string, taskId: string): Promise<IstCreditPreview> {
  const id = checkedId(taskId);
  return dbInternal.$transaction(async (tx) => {
    await assertEnabledWithinTx(tx, orgId);
    const task = await loadTaskWithinTx(tx, orgId, id);
    const plan = await planIstCreditWithinTx(tx, orgId, task);
    if (plan.kind === "BLOCKED") return plan;
    const d = plan.draft;
    return {
      kind: "BOOK",
      documentDate: d.documentDate,
      bookingDate: d.bookingDate,
      text: d.text,
      lines: d.lines.map((l) => ({
        accountNumber: l.accountNumber,
        side: l.side,
        amountCents: l.amountCents,
        taxCode: l.taxCode ?? null,
        vatKz: l.vatKz ?? null,
        vatBaseCents: l.vatBaseCents ?? null,
      })),
      digest: digestOf(d),
    };
  });
}

/** `digest` (aus der Vorschau): weicht die aktuelle Planung ab, wird nicht gebucht (VALIDATION, Detail `PREVIEW_CHANGED`). */
export async function confirmIstCredit(orgId: string, taskId: string, actor: string, options: Options & { digest?: string } = {}): Promise<ManualResolutionResult> {
  const id = checkedId(taskId);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const task = await loadTaskWithinTx(tx, orgId, id);
      const plan = await planIstCreditWithinTx(tx, orgId, task);
      if (plan.kind === "BLOCKED") throw new AccountingError("VALIDATION", [plan.reasonCode]);
      if (options.digest !== undefined && options.digest !== digestOf(plan.draft)) throw new AccountingError("VALIDATION", ["PREVIEW_CHANGED"]);
      if (await findActiveEntry(tx, orgId, "INVOICE", task.originId)) throw new AccountingError("DUPLICATE_ORIGIN");
      const written = await writeJournalEntryWithinTx(tx, orgId, plan.draft, { actor: who, now });
      await finishPostedWithinTx(tx, orgId, task, written.id, "CONFIRMED", null, now);
      await logTask(tx, orgId, task.id, "CONFIRM_IST_CREDIT", who, now, { reasonCode: task.reasonCode, journalEntryId: written.id, digest: digestOf(plan.draft) });
      return { journalEntryId: written.id, fiscalYear: written.fiscalYear, seq: written.seq, bookingDate: written.bookingDate };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Ohne Buchung erledigen

const DISMISS_SET: ReadonlySet<string> = new Set(DISMISS_REASONS);

/**
 * Darf eine wartende Aufgabe (DEPENDENCY) ohne Buchung erledigt werden? Nur wenn keiner der Vorgänge, auf die sie wartet
 * (Rechnung der Zahlung, Originalzahlung, korrigierte Rechnung, abgezogene Abschläge), noch offen oder blockiert ist UND
 * keiner eine aktive Buchung hat (dann gehört die Aufgabe gebucht: erneut versuchen).
 */
async function incomeDependencyDismissible(tx: Tx, orgId: string, task: TaskRow): Promise<boolean> {
  const deps: { origin: "INCOME" | "INCOME_PAYMENT"; originId: string }[] = [];
  if (task.origin === "INCOME") {
    const r = await tx.externalIncome.findFirst({ where: { id: task.originId, orgId }, select: { correctsId: true } });
    if (r?.correctsId) deps.push({ origin: "INCOME", originId: r.correctsId });
  } else {
    const p = await tx.externalIncomePayment.findFirst({ where: { id: task.originId, orgId }, select: { incomeId: true, reversesPaymentId: true } });
    if (p) deps.push({ origin: "INCOME", originId: p.incomeId });
    if (p?.reversesPaymentId) deps.push({ origin: "INCOME_PAYMENT", originId: p.reversesPaymentId });
  }
  if (deps.length === 0) return true;
  if ((await tx.postingTask.count({ where: { orgId, status: { in: ["PENDING", "BLOCKED"] }, OR: deps } })) > 0) return false;
  for (const d of deps) if (await findActiveEntry(tx, orgId, d.origin, d.originId)) return false;
  return true;
}

async function dependencyDismissible(tx: Tx, orgId: string, task: TaskRow): Promise<boolean> {
  if (task.origin === "INCOME" || task.origin === "INCOME_PAYMENT") return incomeDependencyDismissible(tx, orgId, task);
  const invoiceIds: string[] = [];
  const paymentIds: string[] = [];
  if (task.origin === "PAYMENT") {
    const p = await tx.payment.findFirst({ where: { id: task.originId, invoice: { orgId } }, select: { invoiceId: true, reversesPaymentId: true } });
    if (p) {
      invoiceIds.push(p.invoiceId);
      if (p.reversesPaymentId) paymentIds.push(p.reversesPaymentId);
    }
  } else {
    const inv = await tx.invoice.findFirst({ where: { id: task.originId, orgId }, select: { correctsInvoiceId: true, finalDeductions: { select: { downpaymentInvoiceId: true } } } });
    if (inv?.correctsInvoiceId) invoiceIds.push(inv.correctsInvoiceId);
    for (const d of inv?.finalDeductions ?? []) if (d.downpaymentInvoiceId) invoiceIds.push(d.downpaymentInvoiceId);
  }
  const or: Prisma.PostingTaskWhereInput[] = [];
  if (invoiceIds.length > 0) or.push({ origin: "INVOICE", originId: { in: invoiceIds } });
  if (paymentIds.length > 0) or.push({ origin: "PAYMENT", originId: { in: paymentIds } });
  if (or.length === 0) return true;
  if ((await tx.postingTask.count({ where: { orgId, status: { in: ["PENDING", "BLOCKED"] }, OR: or } })) > 0) return false;
  for (const id of invoiceIds) if (await findActiveEntry(tx, orgId, "INVOICE", id)) return false;
  for (const id of paymentIds) if (await findActiveEntry(tx, orgId, "PAYMENT", id)) return false;
  return true;
}

export async function dismissTask(orgId: string, taskId: string, raw: { reason: string }, actor: string, options: Options = {}): Promise<{ id: string }> {
  const id = checkedId(taskId);
  const { reason } = parseOrThrow(dismissSchema, raw);
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const task = await loadTaskWithinTx(tx, orgId, id);
      if (task.status !== "BLOCKED" || task.reasonCode === null || !DISMISS_SET.has(task.reasonCode)) throw new AccountingError("TASK_STATE");
      // Wartet die Aufgabe auf einen anderen Vorgang: nur erledigen, wenn dieser ohne Buchung erledigt ist.
      if (task.reasonCode === "DEPENDENCY" && !(await dependencyDismissible(tx, orgId, task))) throw new AccountingError("TASK_STATE");
      const res = await tx.postingTask.updateMany({
        where: { id: task.id, orgId, status: "BLOCKED" },
        data: { status: "SKIPPED", reasonCode: "DISMISSED", reasonText: POSTING_REASON_TEXT.DISMISSED, retryAfter: null, resolution: "DISMISSED", resolutionNote: reason },
      });
      if (res.count !== 1) throw new AccountingError("TASK_STATE");
      await logTask(tx, orgId, task.id, "DISMISS", who, now, { reasonCode: task.reasonCode, reason });
      return { id: task.id };
    }),
  );
}

// Eingabeschemas der Klaer-Aktionen: REST und MCP pruefen mit denselben Schemas wie der Dienst.
export {
  retrySchema as clarifyRetrySchema,
  missingAccountSchema as clarifyMissingAccountSchema,
  resolveSchema as clarifyResolveSchema,
  dismissSchema as clarifyDismissSchema,
};
