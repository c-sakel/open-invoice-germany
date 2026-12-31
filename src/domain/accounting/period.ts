/**
 * Buchungsperioden (Berliner Kalendermonate): schliessen (der Reihe nach), wieder oeffnen (Pflichtgrund, Nachtrag bei
 * uebergebenem Monat) und an die Kanzlei uebergeben. Jede Aenderung laeuft unter der Org-Sperre in einer Transaktion
 * und schreibt einen ChangeLog-Eintrag `ACCOUNTING_PERIOD` (CLOSE | REOPEN | HANDOVER). Schreiben nur bei eingerichteter
 * und eingeschalteter Buchhaltung (NOT_SET_UP / NOT_ENABLED). Schreiben nur ueber dbInternal
 * (der geschuetzte Client sperrt AccountingPeriod). Ein Monat ohne Zeile gilt als offen.
 */
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { periodCloseSchema, periodReopenSchema } from "@/schemas/accounting";
import { AccountingError } from "./errors";
import { parseManual } from "@/domain/incoming/update";
import { berlinDayOfIso } from "./incoming/read";
import { incomeRefs } from "@/domain/income/refs";
import { candidateLineWhere } from "./asset/read";

export const PERIOD_ENTITY = "ACCOUNTING_PERIOD";

export interface PeriodView {
  year: number;
  month: number;
  status: "OPEN" | "CLOSED";
  closedAt: Date | null;
  closedBy: string | null;
  reopenedAt: Date | null;
  reopenedBy: string | null;
  reopenReason: string | null;
  handedOverAt: Date | null;
  handedOverBy: string | null;
  supplementOpen: boolean;
  /** Buchungsaufgaben PENDING mit Quelldatum im Monat. */
  openTasks: number;
  /** Buchungsaufgaben BLOCKED mit Quelldatum im Monat. */
  blockedTasks: number;
  /** Belege (Rechnung/Einnahme/Eingangsrechnung) mit Belegdatum im Monat ohne Buchung. */
  unbookedDocuments: number;
  /** Hinweis: Bankumsaetze (EUR, OPEN/PARTIAL, auch Rueckgabe eigener Zahlung) mit Buchungstag im Monat, die noch nicht zugeordnet sind. */
  openBankTransactions: number;
  /** Hinweis: ignorierte Bankumsaetze (EUR, IGNORED) mit Buchungstag im Monat; sie haben keine Buchung im Journal. */
  ignoredBankTransactions: number;
  /** Hinweis: Kategorie-Buchungen von Bank und Kasse mit Belegpflicht und Datum im Monat, an denen noch kein Beleg haengt. */
  missingReceipts: number;
  /** Hinweis: Anlagenkäufe ohne Anlagegut (Soll-Zeilen auf Anlagekonten mit Buchungsdatum im Monat, an denen noch kein Anlagegut hängt). */
  assetCandidates: number;
}

export interface ClosePeriodResult {
  year: number;
  month: number;
  /** Hinweis: ungebuchte Belege im Monat (verhindern das Schliessen nicht). */
  unbookedDocuments: number;
  /** Hinweis: offene Bankumsaetze im Monat (verhindern das Schliessen nicht). */
  openBankTransactions: number;
  /** Hinweis: ignorierte Bankumsaetze im Monat (verhindern das Schliessen nicht). */
  ignoredBankTransactions: number;
  /** Hinweis: fehlende Belege (Belegpflicht) im Monat (verhindern das Schliessen nicht). */
  missingReceipts: number;
  /** Hinweis: Anlagenkäufe ohne Anlagegut im Monat (verhindern das Schliessen nicht). */
  assetCandidates: number;
}

interface Options {
  now?: Date;
}

type Client = Prisma.TransactionClient;

const ID_CHUNK = 500;
const OPEN_BANK_STATUSES = ["OPEN", "PARTIAL"] as const;

function cleanActor(actor: string): string {
  const a = actor.trim();
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

function assertNow(now: Date): void {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
}

function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += ID_CHUNK) out.push(items.slice(i, i + ID_CHUNK));
  return out;
}

interface TaskBucket {
  status: "PENDING" | "BLOCKED";
  /** Berliner Monat des Quelldatums. */
  year: number;
  month: number;
}

/**
 * Offene (PENDING/BLOCKED) Buchungsaufgaben mit Berliner Monat der Buchung: Ausweichdatum der Aufgabe
 * (`bookingDateOverride`, "im nächsten offenen Monat buchen"), sonst Datum der Quelle (Rechnung issueDate, Zahlung paidAt).
 * Eine Zahlung vor dem Buchfuehrungsbeginn auf eine Rechnung danach zaehlt im Monat der Rechnung: der frueheste Monat, der
 * sich schliessen laesst und in dem ihre Umsatzsteuer zu klaeren ist.
 */
export async function openTaskBuckets(client: Client, orgId: string): Promise<{ buckets: TaskBucket[]; unresolved: number }> {
  const tasks = await client.postingTask.findMany({
    where: { orgId, status: { in: ["PENDING", "BLOCKED"] } },
    select: { origin: true, originId: true, status: true, bookingDateOverride: true },
  });
  const invoiceIds = tasks.filter((t) => t.origin === "INVOICE").map((t) => t.originId);
  const paymentIds = tasks.filter((t) => t.origin === "PAYMENT").map((t) => t.originId);
  const start = (await client.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } }))?.bookkeepingStart ?? null;
  const dates = new Map<string, Date>();
  for (const ids of chunks(invoiceIds)) {
    const rows = await client.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, issueDate: true } });
    for (const r of rows) dates.set(`INVOICE:${r.id}`, r.issueDate);
  }
  for (const ids of chunks(paymentIds)) {
    const rows = await client.payment.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select: { id: true, paidAt: true, invoice: { select: { issueDate: true } } } });
    for (const r of rows) dates.set(`PAYMENT:${r.id}`, start !== null && r.paidAt < start && r.invoice.issueDate >= start ? r.invoice.issueDate : r.paidAt);
  }
  const incomeIds = tasks.filter((t) => t.origin === "INCOME" || t.origin === "INCOME_PAYMENT").map((t) => t.originId);
  if (incomeIds.length > 0) {
    for (const [id, r] of await incomeRefs(client, orgId, incomeIds)) dates.set(`${r.origin}:${id}`, start !== null && r.date < start && r.issueDate >= start ? r.issueDate : r.date);
  }
  const out: TaskBucket[] = [];
  let unresolved = 0;
  for (const t of tasks) {
    const sourceDate = dates.get(`${t.origin}:${t.originId}`);
    if (!sourceDate) {
      unresolved += 1; // Quelle nicht aufloesbar: nicht still ignorieren (Schliessen faellt sicher aus)
      continue;
    }
    const { year, month } = berlinParts(t.bookingDateOverride ?? sourceDate);
    out.push({ status: t.status === "BLOCKED" ? "BLOCKED" : "PENDING", year, month });
  }
  return { buckets: out, unresolved };
}

/**
 * Zahl ungebuchter Belege je Berliner Monat des Jahres (Index 0..11). Ab Buchfuehrungsbeginn, ohne Entwuerfe/Abgelehnte.
 * Rechnungen: ohne aktive Buchung (nicht gegengebucht), absichtlich uebergangene (Aufgabe SKIPPED) zaehlen nicht.
 * Eingangsbelege: ungebucht, buchbarer Belegtyp, keine Dublette; Belegdatum aus der Datei oder der Erfassung von Hand.
 */
async function unbookedPerMonth(client: Client, orgId: string, year: number, start: Date | null): Promise<number[]> {
  const counts = new Array<number>(12).fill(0);
  const from = berlinMidnight(year, 1, 1);
  const to = berlinMidnight(year + 1, 1, 1);
  const lower = start && start.getTime() > from.getTime() ? start : from;

  const invoices = await client.invoice.findMany({
    where: { orgId, status: { not: "DRAFT" }, issueDate: { gte: lower, lt: to } },
    select: { id: true, issueDate: true },
  });
  if (invoices.length > 0) {
    const booked = new Set<string>();
    for (const ids of chunks(invoices.map((i) => i.id))) {
      const entries = await client.journalEntry.findMany({
        where: { orgId, origin: "INVOICE", reversesEntryId: null, reversedBy: { is: null }, originId: { in: ids } },
        select: { originId: true },
      });
      for (const e of entries) if (e.originId) booked.add(e.originId);
      const skipped = await client.postingTask.findMany({
        where: { orgId, origin: "INVOICE", status: "SKIPPED", originId: { in: ids } },
        select: { originId: true },
      });
      for (const t of skipped) booked.add(t.originId);
    }
    for (const inv of invoices) {
      if (booked.has(inv.id)) continue;
      counts[berlinParts(inv.issueDate).month - 1] += 1;
    }
  }

  // Einnahmen ohne eigene Rechnung: noch zu pruefen oder ohne aktive Buchung.
  const incomes = await client.externalIncome.findMany({ where: { orgId, status: { not: "DISCARDED" }, issueDate: { gte: lower, lt: to } }, select: { id: true, status: true, issueDate: true } });
  const done = new Set<string>();
  for (const ids of chunks(incomes.filter((i) => i.status === "CONFIRMED").map((i) => i.id))) {
    for (const e of await client.journalEntry.findMany({ where: { orgId, origin: "INCOME", reversesEntryId: null, reversedBy: { is: null }, originId: { in: ids } }, select: { originId: true } })) if (e.originId) done.add(e.originId);
    for (const t of await client.postingTask.findMany({ where: { orgId, origin: "INCOME", status: "SKIPPED", originId: { in: ids } }, select: { originId: true } })) done.add(t.originId);
  }
  for (const i of incomes) if (i.issueDate !== null && !done.has(i.id)) counts[berlinParts(i.issueDate).month - 1] += 1;

  const incoming = await client.incomingInvoice.findMany({
    where: {
      orgId,
      bookedEntryId: null,
      status: { not: "REJECTED" },
      docType: { not: "OTHER" },
      duplicateOfId: null,
      OR: [{ issueDate: { gte: lower, lt: to } }, { issueDate: null, manualJson: { not: null } }],
    },
    select: { issueDate: true, manualJson: true },
  });
  for (const inc of incoming) {
    const manual = inc.issueDate === null ? parseManual(inc.manualJson) : null;
    const day = inc.issueDate ?? (manual ? berlinDayOfIso(manual.issueDate) : null);
    if (!day || day.getTime() < lower.getTime() || day.getTime() >= to.getTime()) continue;
    counts[berlinParts(day).month - 1] += 1;
  }
  return counts;
}

/**
 * Bankumsaetze (EUR, ab Buchfuehrungsbeginn) mit den Status `statuses` je Monat des Buchungstags (UTC-Datum = Kalendertag).
 * Arten: regulaer und Rueckgabe eigener Zahlung (OWN_RETURN, per Umbuchung zuzuordnen).
 */
async function bankPerMonth(client: Client, orgId: string, year: number, start: Date | null, statuses: readonly string[]): Promise<number[]> {
  const counts = new Array<number>(12).fill(0);
  const startDay = start ? berlinParts(start) : null;
  const lowerYmd = startDay ? `${startDay.year}-${String(startDay.month).padStart(2, "0")}-${String(startDay.day).padStart(2, "0")}` : null;
  const from = new Date(Date.UTC(year, 0, 1));
  const lower = lowerYmd !== null && new Date(`${lowerYmd}T00:00:00.000Z`).getTime() > from.getTime() ? new Date(`${lowerYmd}T00:00:00.000Z`) : from;
  const rows = await client.bankTransaction.findMany({
    where: { orgId, kind: { in: ["REGULAR", "OWN_RETURN"] }, currency: "EUR", status: { in: [...statuses] }, bookingDate: { gte: lower, lt: new Date(Date.UTC(year + 1, 0, 1)) } },
    select: { bookingDate: true },
  });
  for (const r of rows) counts[r.bookingDate.getUTCMonth()] += 1;
  return counts;
}

/**
 * Buchungen mit Belegpflicht ohne Beleg je Monat (Bank: Buchungstag der Zuordnung, Kasse: Berliner Tag des Eintrags):
 * aktive Kategorie-Zuordnungen und nicht stornierte Kasseneintraege der Art CATEGORY mit Kategorie "Beleg erforderlich",
 * an deren Buchung noch kein Beleg haengt (gleiche Regel wie die Liste "Beleg fehlt").
 */
async function missingReceiptsPerMonth(client: Client, orgId: string, year: number, start: Date | null): Promise<number[]> {
  const counts = new Array<number>(12).fill(0);
  const keys = (await client.bookingCategory.findMany({ where: { orgId, receiptRequired: true }, select: { key: true } })).map((c) => c.key);
  if (keys.length === 0) return counts;
  const from = berlinMidnight(year, 1, 1);
  const to = berlinMidnight(year + 1, 1, 1);
  const lower = start && start.getTime() > from.getTime() ? start : from;
  const noReceipt = { is: { incomingBooked: { is: null } } } as const;
  const bank = await client.bankAssignment.findMany({
    where: {
      orgId,
      kind: "ASSIGN",
      target: "CATEGORY",
      undoneBy: { is: null },
      categoryKey: { in: keys },
      journalEntry: noReceipt,
      transaction: { bookingDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
    },
    select: { transaction: { select: { bookingDate: true } } },
  });
  const startDay = start ? berlinParts(start) : null;
  for (const a of bank) {
    const d = a.transaction.bookingDate;
    if (startDay && Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) < Date.UTC(startDay.year, startDay.month - 1, startDay.day)) continue;
    counts[d.getUTCMonth()] += 1;
  }
  const cash = await client.cashEntry.findMany({
    where: {
      orgId,
      kind: "CATEGORY",
      reversesCashEntryId: null,
      reversedBy: { is: null },
      categoryKey: { in: keys },
      journalEntry: noReceipt,
      entryDate: { gte: lower, lt: to },
    },
    select: { entryDate: true },
  });
  for (const e of cash) counts[berlinParts(e.entryDate).month - 1] += 1;
  return counts;
}

/**
 * Anlagenkäufe ohne Anlagegut je Monat (Berliner Monat des Buchungsdatums, ab Buchfuehrungsbeginn): Kandidatenzeilen nach
 * Plan D8 (Soll auf Anlagekonto mit Schluessel NEUTRAL_ANLAGE, aktive Buchung, kein Anlagegut). Nur Hinweis, kein Blocker.
 */
async function assetCandidatesPerMonth(client: Client, orgId: string, year: number, start: Date | null): Promise<number[]> {
  const counts = new Array<number>(12).fill(0);
  const from = berlinMidnight(year, 1, 1);
  const to = berlinMidnight(year + 1, 1, 1);
  const lower = start && start.getTime() > from.getTime() ? start : from;
  const rows = await client.journalLine.findMany({
    where: { AND: [candidateLineWhere(orgId), { entry: { bookingDate: { gte: lower, lt: to } } }] },
    select: { entry: { select: { bookingDate: true } } },
  });
  for (const r of rows) counts[berlinParts(r.entry.bookingDate).month - 1] += 1;
  return counts;
}

type PeriodRow = {
  year: number;
  month: number;
  status: string;
  closedAt: Date | null;
  closedBy: string | null;
  reopenedAt: Date | null;
  reopenedBy: string | null;
  reopenReason: string | null;
  handedOverAt: Date | null;
  handedOverBy: string | null;
  supplementOpen: boolean;
};

const PERIOD_SELECT = {
  year: true,
  month: true,
  status: true,
  closedAt: true,
  closedBy: true,
  reopenedAt: true,
  reopenedBy: true,
  reopenReason: true,
  handedOverAt: true,
  handedOverBy: true,
  supplementOpen: true,
} as const;

/** Zwoelf Monate eines Jahres mit Status, Uebergabe, Nachtrag und Zaehlern. */
export async function listPeriods(orgId: string, input: { year: number }): Promise<PeriodView[]> {
  const { year } = input;
  if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new AccountingError("VALIDATION");
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } });
  const rows: PeriodRow[] = await dbInternal.accountingPeriod.findMany({ where: { orgId, year }, select: PERIOD_SELECT });
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const buckets = (await openTaskBuckets(dbInternal, orgId)).buckets.filter((b) => b.year === year);
  const unbooked = await unbookedPerMonth(dbInternal, orgId, year, settings?.bookkeepingStart ?? null);
  const openBank = await bankPerMonth(dbInternal, orgId, year, settings?.bookkeepingStart ?? null, OPEN_BANK_STATUSES);
  const ignoredBank = await bankPerMonth(dbInternal, orgId, year, settings?.bookkeepingStart ?? null, ["IGNORED"]);
  const missing = await missingReceiptsPerMonth(dbInternal, orgId, year, settings?.bookkeepingStart ?? null);
  const candidates = await assetCandidatesPerMonth(dbInternal, orgId, year, settings?.bookkeepingStart ?? null);
  const out: PeriodView[] = [];
  for (let month = 1; month <= 12; month += 1) {
    const r = byMonth.get(month);
    out.push({
      year,
      month,
      status: r?.status === "CLOSED" ? "CLOSED" : "OPEN",
      closedAt: r?.closedAt ?? null,
      closedBy: r?.closedBy ?? null,
      reopenedAt: r?.reopenedAt ?? null,
      reopenedBy: r?.reopenedBy ?? null,
      reopenReason: r?.reopenReason ?? null,
      handedOverAt: r?.handedOverAt ?? null,
      handedOverBy: r?.handedOverBy ?? null,
      supplementOpen: r?.supplementOpen ?? false,
      openTasks: buckets.filter((b) => b.month === month && b.status === "PENDING").length,
      blockedTasks: buckets.filter((b) => b.month === month && b.status === "BLOCKED").length,
      unbookedDocuments: unbooked[month - 1] ?? 0,
      openBankTransactions: openBank[month - 1] ?? 0,
      ignoredBankTransactions: ignoredBank[month - 1] ?? 0,
      missingReceipts: missing[month - 1] ?? 0,
      assetCandidates: candidates[month - 1] ?? 0,
    });
  }
  return out;
}

/** Eingerichtet und eingeschaltet (REST/MCP rufen die Dienste direkt auf), sonst NOT_SET_UP bzw. NOT_ENABLED. */
export async function assertEnabledWithinTx(tx: Client, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

function parseOrThrow<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}

/** Schliesst einen abgelaufenen Monat, wenn alle Vormonate zu sind und keine offene/blockierte Aufgabe im Monat liegt. */
export async function closePeriod(orgId: string, year: number, month: number, actor: string, options: Options = {}): Promise<ClosePeriodResult> {
  const input = parseOrThrow(() => periodCloseSchema.parse({ year, month }));
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  assertNow(now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true, bookkeepingStart: true } });
      if (!settings || settings.chart === null || settings.bookkeepingStart === null) throw new AccountingError("NOT_SET_UP");
      const start = berlinParts(settings.bookkeepingStart);
      const target = monthIndex(input.year, input.month);
      const first = monthIndex(start.year, start.month);
      if (target < first) throw new AccountingError("VALIDATION");
      if (now.getTime() < berlinMidnight(input.year, input.month + 1, 1).getTime()) throw new AccountingError("PERIOD_NOT_ENDED");

      const existing = await tx.accountingPeriod.findUnique({
        where: { orgId_year_month: { orgId, year: input.year, month: input.month } },
        select: { id: true, status: true },
      });
      if (existing?.status === "CLOSED") throw new AccountingError("PERIOD_CLOSED");

      const closedRows = await tx.accountingPeriod.findMany({
        where: { orgId, status: "CLOSED", year: { gte: start.year, lte: input.year } },
        select: { year: true, month: true },
      });
      const closed = new Set(closedRows.map((r) => monthIndex(r.year, r.month)));
      for (let i = first; i < target; i += 1) {
        if (!closed.has(i)) throw new AccountingError("PERIOD_ORDER");
      }

      const { buckets, unresolved } = await openTaskBuckets(tx, orgId);
      const inMonth = buckets.filter((b) => b.year === input.year && b.month === input.month);
      if (inMonth.length > 0 || unresolved > 0) {
        const blocked = inMonth.filter((b) => b.status === "BLOCKED").length;
        throw new AccountingError("PERIOD_OPEN_TASKS", [`OPEN_TASKS:${inMonth.length}`, `BLOCKED_TASKS:${blocked}`, `UNRESOLVED_TASKS:${unresolved}`]);
      }

      const unbooked = (await unbookedPerMonth(tx, orgId, input.year, settings.bookkeepingStart))[input.month - 1] ?? 0;
      const openBank = (await bankPerMonth(tx, orgId, input.year, settings.bookkeepingStart, OPEN_BANK_STATUSES))[input.month - 1] ?? 0;
      const ignoredBank = (await bankPerMonth(tx, orgId, input.year, settings.bookkeepingStart, ["IGNORED"]))[input.month - 1] ?? 0;
      const missing = (await missingReceiptsPerMonth(tx, orgId, input.year, settings.bookkeepingStart))[input.month - 1] ?? 0;
      const candidates = (await assetCandidatesPerMonth(tx, orgId, input.year, settings.bookkeepingStart))[input.month - 1] ?? 0;
      const row = existing
        ? await tx.accountingPeriod.update({
            where: { id: existing.id },
            data: { status: "CLOSED", closedAt: now, closedBy: who },
            select: { id: true },
          })
        : await tx.accountingPeriod.create({
            data: { orgId, year: input.year, month: input.month, status: "CLOSED", closedAt: now, closedBy: who },
            select: { id: true },
          });
      await appendChangeLog(tx, {
        orgId,
        entity: PERIOD_ENTITY,
        entityId: row.id,
        action: "CLOSE",
        actor: who,
        at: now,
        diff: { year: input.year, month: input.month },
      });
      return { year: input.year, month: input.month, unbookedDocuments: unbooked, openBankTransactions: openBank, ignoredBankTransactions: ignoredBank, missingReceipts: missing, assetCandidates: candidates };
    }),
  );
}

/** Oeffnet einen geschlossenen Monat wieder (Pflichtgrund); bei uebergebenem Monat nur als Nachtrag. */
export async function reopenPeriod(
  orgId: string,
  year: number,
  month: number,
  input: { reason: string; supplement: boolean },
  actor: string,
  options: Options = {},
): Promise<void> {
  const v = parseOrThrow(() => periodReopenSchema.parse({ year, month, reason: input.reason, supplement: input.supplement }));
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  assertNow(now);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      const row = await tx.accountingPeriod.findUnique({
        where: { orgId_year_month: { orgId, year: v.year, month: v.month } },
        select: { id: true, status: true, handedOverAt: true },
      });
      if (!row || row.status !== "CLOSED") throw new AccountingError("PERIOD_NOT_CLOSED");
      const handedOver = row.handedOverAt !== null;
      if (handedOver && !v.supplement) throw new AccountingError("SUPPLEMENT_REQUIRED");
      await tx.accountingPeriod.update({
        where: { id: row.id },
        data: {
          status: "OPEN",
          reopenedAt: now,
          reopenedBy: who,
          reopenReason: v.reason,
          ...(handedOver ? { supplementOpen: true } : {}),
        },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: PERIOD_ENTITY,
        entityId: row.id,
        action: "REOPEN",
        actor: who,
        at: now,
        diff: { year: v.year, month: v.month, reason: v.reason, supplement: handedOver },
      });
    }),
  );
}

/** Uebergibt einen geschlossenen Monat an die Kanzlei; ein offener Nachtrag gilt damit als erledigt. */
export async function handOverPeriod(orgId: string, year: number, month: number, actor: string, options: Options = {}): Promise<void> {
  const v = parseOrThrow(() => periodCloseSchema.parse({ year, month }));
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  assertNow(now);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      await markHandedOverWithinTx(tx, orgId, v.year, v.month, who, now);
    }),
  );
}

/**
 * Übergabevermerk eines geschlossenen Monats (von Hand oder durch den DATEV-Stapel); ein offener Nachtrag gilt damit als
 * erledigt. Organisationssperre und Prüfung „eingeschaltet“ hält der Aufrufer.
 */
export async function markHandedOverWithinTx(tx: Prisma.TransactionClient, orgId: string, year: number, month: number, who: string, now: Date): Promise<void> {
  const row = await tx.accountingPeriod.findUnique({ where: { orgId_year_month: { orgId, year, month } }, select: { id: true, status: true } });
  if (!row || row.status !== "CLOSED") throw new AccountingError("PERIOD_NOT_CLOSED");
  await tx.accountingPeriod.update({ where: { id: row.id }, data: { handedOverAt: now, handedOverBy: who, supplementOpen: false }, select: { id: true } });
  await appendChangeLog(tx, { orgId, entity: PERIOD_ENTITY, entityId: row.id, action: "HANDOVER", actor: who, at: now, diff: { year, month } });
}
