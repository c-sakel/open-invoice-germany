/**
 * Handbuchung, Privatbuchungen und Storno einer Buchung (Schreibpfad, GoBD).
 *
 * `createManualEntry`: Eingabe mit `manualEntrySchema` pruefen, unter Org-Sperre Kategorien/Konten laden, mit
 * `planManualEntry` (rein) den Entwurf bilden und ueber den Journal-Dienst buchen. Die Idempotenz-Id der Eingabe
 * bildet den Herkunftsschluessel `MANUAL:<id>`: eine Wiederholung mit gleichem Inhalt liefert die vorhandene Buchung
 * (`replayed`), abweichender Inhalt -> DUPLICATE_ORIGIN. Der Inhaltsvergleich nutzt die geprueften Zeilen (Konto, Seite,
 * Betrag, Schluessel, Kennzahl, Basis, Kategorie, Anteil), nicht die laufende Nummer.
 *
 * `reverseJournalEntry`: Generalumkehr. Erlaubt fuer Herkunft MANUAL/IMPORT und fuer Buchungen, deren Buchungsaufgabe
 * von Hand geloest (MANUAL) oder bestaetigt (CONFIRMED) wurde; diese Aufgabe wird in derselben Transaktion wieder BLOCKED
 * (`MANUAL_REQUIRED`, "Handbuchung storniert, neu von Hand buchen", ChangeLog `POSTING_TASK`/REOPEN_AFTER_REVERSAL) und
 * erscheint wieder unter "Buchungen klaeren". Herkunft ASSET (AfA, Abgang) -> ASSET_VIA_ASSETS (Storno nur ueber die Anlagen).
 * Alle anderen Herkuenfte -> ORIGIN_NOT_REVERSIBLE (Korrektur ueber den Beleg). Das Datum folgt
 * der Periodenregel des Journal-Dienstes (geschlossener Monat -> 1. des naechsten offenen Monats).
 *
 * Das Konto eines Kassenbuchs wird nie von Hand bebucht (`CASH_VIA_CASHBOOK`).
 *
 * Beides nur bei eingerichteter UND eingeschalteter Buchhaltung. Sperrreihenfolge: Org-Sperre zuerst, dann alles weitere.
 */
import { z, ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight, berlinParts, berlinYear } from "@/lib/berlin-time";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { smallBusinessOn } from "./tax-code/small-business";
import { AccountingError } from "./errors";
import { ensureFiscalYearsWithinTx } from "./fiscal-year-auto";
import { CATEGORY_DIRECTIONS, LEDGER_KINDS, manualEntrySchema, type ManualEntryInput } from "@/schemas/accounting";
import { planManualEntry, type ManualAccount, type ManualCategory } from "./posting/manual";
import type { Taxation } from "./posting/journal-common";
import { validateEntryDraft, type ValidatedEntryDraft } from "./journal/draft";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx, type JournalWriteResult } from "./journal/write";
import { reopenTaskAfterReversalWithinTx } from "./posting/reset-task";
import { appendChangeLog } from "@/domain/audit";
import { POSTING_TASK_ENTITY } from "./clarify";
import { assertCashReversalWithinTx } from "./cash/read";

export interface ManualEntryResult {
  id: string;
  fiscalYear: number;
  seq: number;
  originKey: string;
  totalCents: number;
  bookingDate: Date;
  /** true: die Idempotenz-Id war schon verbucht (gleicher Inhalt), es wurde nichts neu geschrieben. */
  replayed: boolean;
}

export type ManualReverseResult = JournalWriteResult;

interface Options {
  now?: Date;
}

const reverseInputSchema = z.object({
  reason: z.string("Grund: 10 bis 500 Zeichen").trim().min(10, "Grund: 10 bis 500 Zeichen").max(500, "Grund: 10 bis 500 Zeichen"),
});

function parseOrThrow<T>(fn: () => T): T {
  try {
    return fn();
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

/** Buchungstag (ISO, Berliner Kalendertag) höchstens morgen, sonst BOOKING_DATE_INVALID (wie Eingangsbuchung). */
export function assertNotAfterTomorrow(day: string, now: Date): void {
  const today = berlinParts(now);
  const latest = berlinMidnight(today.year, today.month, today.day + 1);
  const d = berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)));
  if (d.getTime() > latest.getTime()) throw new AccountingError("BOOKING_DATE_INVALID");
}

async function assertEnabledWithinTx(tx: Prisma.TransactionClient, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

async function loadContext(tx: Prisma.TransactionClient, orgId: string, day: Date): Promise<{ categories: ManualCategory[]; accounts: ManualAccount[]; smallBusiness: boolean }> {
  const [cats, accs, smallBusiness] = await Promise.all([
    tx.bookingCategory.findMany({
      where: { orgId },
      select: { key: true, direction: true, defaultTaxCode: true, deductibleBasisPoints: true, archived: true, ledgerAccount: { select: { number: true } } },
    }),
    tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, kind: true, systemKey: true, archived: true } }),
    smallBusinessOn(tx, orgId, day),
  ]);
  const categories: ManualCategory[] = [];
  for (const c of cats) {
    const direction = CATEGORY_DIRECTIONS.find((d) => d === c.direction);
    if (!direction) continue; // unbekannte Richtung: Kategorie nicht nutzbar (CATEGORY_UNUSABLE im Plan)
    categories.push({
      key: c.key,
      direction,
      accountNumber: c.ledgerAccount?.number ?? null,
      defaultTaxCode: c.defaultTaxCode,
      deductibleBasisPoints: c.deductibleBasisPoints,
      archived: c.archived,
    });
  }
  const accounts: ManualAccount[] = [];
  for (const a of accs) {
    const kind = LEDGER_KINDS.find((k) => k === a.kind);
    if (!kind) continue;
    accounts.push({ number: a.number, kind, systemKey: a.systemKey, archived: a.archived });
  }
  return { categories, accounts, smallBusiness };
}

/** Das Konto eines Kassenbuchs wird nur über das Kassenbuch bebucht (D11); ohne Kassenbuch bleibt das Kassenkonto frei. */
async function assertNoCashAccountWithinTx(tx: Prisma.TransactionClient, orgId: string, numbers: readonly number[]): Promise<void> {
  const cash = await tx.ledgerAccount.findFirst({
    where: { orgId, number: { in: [...numbers] }, cashBook: { isNot: null } },
    select: { id: true },
  });
  if (cash) throw new AccountingError("CASH_VIA_CASHBOOK");
}

/** Vergleichbare Fassung einer Buchung (ohne Nummer, Zeitstempel, Ids). */
function fingerprint(v: {
  documentDate: Date;
  bookingDate: Date;
  text: string;
  reason: string | null;
  lines: readonly {
    accountNumber: number;
    side: string;
    amountCents: number;
    taxCode: string | null;
    vatKz: string | null;
    vatBaseCents: number | null;
    categoryKey: string | null;
    deductibleBasisPoints: number;
    text: string | null;
  }[];
}): string {
  return JSON.stringify({
    d: v.documentDate.getTime(),
    b: v.bookingDate.getTime(),
    t: v.text,
    r: v.reason,
    l: v.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode, l.vatKz, l.vatBaseCents, l.categoryKey, l.deductibleBasisPoints, l.text]),
  });
}

function validatedFingerprint(v: ValidatedEntryDraft): string {
  return fingerprint(v);
}

/** Eingabe-Vergleich ohne Neuplanung: Tag, Text, Grund, Gesamtbetrag (Soll) sowie Konten bzw. Kategorie und Geldkonto. */
function sameAsInput(
  e: { documentDate: Date; text: string; reason: string | null; lines: readonly { accountNumber: number; side: string; amountCents: number; taxCode: string | null; categoryKey: string | null }[] },
  input: ManualEntryInput,
): boolean {
  const d = e.documentDate;
  const day = new Date(d.getTime() + 12 * 3_600_000).toISOString().slice(0, 10); // Berliner Mitternacht -> Tag
  if (day !== input.date || e.reason !== input.reason) return false;
  const debit = e.lines.filter((l) => l.side === "D").reduce((sum, l) => sum + l.amountCents, 0);
  if (input.mode === "ACCOUNTS") {
    return debit === input.amountCents && e.lines.length === 2 && e.lines.some((l) => l.side === "D" && l.accountNumber === input.debitAccount) && e.lines.some((l) => l.side === "C" && l.accountNumber === input.creditAccount);
  }
  const moneySide = input.flow === "IN" ? "D" : "C";
  // § 13b/ig. Erwerb: Steuer und Vorsteuer stehen zusätzlich zum gezahlten Betrag in Soll und Haben.
  const selfAssessed = e.lines.some((l) => l.taxCode !== null && taxCodeByValue(l.taxCode)?.counterAccountKey != null);
  return (
    (debit === input.grossCents || (selfAssessed && debit > input.grossCents)) &&
    e.lines.some((l) => l.categoryKey === input.categoryKey) &&
    e.lines.some((l) => l.side === moneySide && l.accountNumber === input.moneyAccountNumber && l.amountCents === input.grossCents)
  );
}

export async function createManualEntry(orgId: string, raw: unknown, actor: string, options: Options = {}): Promise<ManualEntryResult> {
  const input: ManualEntryInput = parseOrThrow(() => manualEntrySchema.parse(raw));
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  assertNotAfterTomorrow(input.date, now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);

      // Wiederholung mit gleicher Idempotenz-Id: vorhandene Buchung, wenn der Inhalt gleich ist.
      const existing = await tx.journalEntry.findUnique({
        where: { orgId_originKey: { orgId, originKey: `MANUAL:${input.idempotencyKey}` } },
        select: {
          id: true,
          fiscalYear: true,
          seq: true,
          originKey: true,
          documentDate: true,
          bookingDate: true,
          text: true,
          reason: true,
          lines: {
            orderBy: { lineNo: "asc" },
            select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, deductibleBasisPoints: true, text: true },
          },
        },
      });

      const bookingDay = new Date(`${input.date}T12:00:00.000Z`);
      const ctx = await loadContext(tx, orgId, bookingDay);
      if (!existing) await ensureFiscalYearsWithinTx(tx, orgId, now);
      const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinYear(bookingDay) } }, select: { taxation: true } });
      // Replay haengt nicht an aktuellen Stammdaten: fehlendes Jahr ist nur ohne vorhandene Buchung ein Fehler.
      if (!fy && !existing) throw new AccountingError("FISCAL_YEAR_MISSING");
      const taxation: Taxation = fy?.taxation === "IST" ? "IST" : "SOLL";

      if (existing) {
        let same: boolean;
        try {
          same = fingerprint(existing) === validatedFingerprint(validateEntryDraft(planManualEntry(input, { ...ctx, taxation })));
        } catch (e) {
          if (!(e instanceof AccountingError)) throw e;
          // Stammdaten haben sich seit der Buchung geaendert (z. B. Kategorie archiviert): Vergleich anhand der Eingabe.
          same = sameAsInput(existing, input);
        }
        if (!same) throw new AccountingError("DUPLICATE_ORIGIN");
        const total = existing.lines.filter((l) => l.side === "D").reduce((s, l) => s + l.amountCents, 0);
        return {
          id: existing.id,
          fiscalYear: existing.fiscalYear,
          seq: existing.seq,
          originKey: existing.originKey,
          totalCents: total,
          bookingDate: existing.bookingDate,
          replayed: true,
        };
      }

      await assertNoCashAccountWithinTx(tx, orgId, input.mode === "ACCOUNTS" ? [input.debitAccount, input.creditAccount] : [input.moneyAccountNumber]);
      const draft = planManualEntry(input, { ...ctx, taxation });
      const r = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
      return { id: r.id, fiscalYear: r.fiscalYear, seq: r.seq, originKey: r.originKey, totalCents: r.totalCents, bookingDate: r.bookingDate, replayed: false };
    }),
  );
}

const REVERSIBLE_ORIGINS: ReadonlySet<string> = new Set(["MANUAL", "IMPORT"]);
const REVERSIBLE_RESOLUTIONS: ReadonlySet<string> = new Set(["MANUAL", "CONFIRMED"]);

export async function reverseJournalEntry(
  orgId: string,
  entryId: string,
  input: { reason: string },
  actor: string,
  options: Options = {},
): Promise<ManualReverseResult> {
  const { reason } = parseOrThrow(() => reverseInputSchema.parse(input));
  if (typeof entryId !== "string" || entryId.length === 0) throw new AccountingError("VALIDATION");
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      // Sperrreihenfolge D12: berührt die Buchung ein Kassenbuch-Konto, wird das Kassenbuch gesperrt (nach Org, Umsatz, Beleg).
      const head = await tx.journalEntry.findFirst({
        where: { id: entryId, orgId },
        select: { id: true, origin: true, bookingDate: true, reversesEntryId: true, lines: { select: { side: true, amountCents: true, ledgerAccountId: true } } },
      });
      if (!head) throw new AccountingError("VALIDATION");
      const net = new Map<string, number>();
      for (const l of head.lines) net.set(l.ledgerAccountId, (net.get(l.ledgerAccountId) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
      const cashBooks = await tx.cashBook.findMany({ where: { orgId, ledgerAccountId: { in: [...net.keys()] } }, select: { id: true, ledgerAccountId: true }, orderBy: { id: "asc" } });
      for (const cb of cashBooks) await lockRow(tx, "CashBook", cb.id, orgId);
      const entry = await tx.journalEntry.findFirst({ where: { id: entryId, orgId }, select: { id: true, origin: true, reversesEntryId: true } });
      if (!entry) throw new AccountingError("VALIDATION");
      if (entry.reversesEntryId !== null) throw new AccountingError("REVERSAL_OF_REVERSAL");
      // Buchungen der Anlagenbuchhaltung (AfA, Abgang) nur über die Anlagen gegenbuchen (Ereignis + Journal gemeinsam).
      if (entry.origin === "ASSET") throw new AccountingError("ASSET_VIA_ASSETS");
      let taskId: string | null = null;
      if (!REVERSIBLE_ORIGINS.has(entry.origin)) {
        const task = await tx.postingTask.findFirst({ where: { orgId, journalEntryId: entry.id }, select: { id: true, resolution: true } });
        if (!task || task.resolution === null || !REVERSIBLE_RESOLUTIONS.has(task.resolution)) throw new AccountingError("ORIGIN_NOT_REVERSIBLE");
        taskId = task.id;
      }
      // Die Kasse darf durch das Storno an keinem Tag ab dem tatsächlichen Storno-Datum negativ werden.
      for (const cb of cashBooks) await assertCashReversalWithinTx(tx, orgId, cb.ledgerAccountId, head.bookingDate, -(net.get(cb.ledgerAccountId) ?? 0), now);
      const reversed = await reverseJournalEntryWithinTx(tx, orgId, entry.id, { actor: who, now, reason });
      if (taskId !== null) {
        // Die Quelle hat keine aktive Buchung mehr: Aufgabe wieder offen (BLOCKED, neu von Hand buchen).
        if (!(await reopenTaskAfterReversalWithinTx(tx, orgId, taskId, entry.id))) throw new AccountingError("TASK_STATE");
        await appendChangeLog(tx, {
          orgId,
          entity: POSTING_TASK_ENTITY,
          entityId: taskId,
          action: "REOPEN_AFTER_REVERSAL",
          actor: who,
          at: now,
          diff: { journalEntryId: entry.id, reversalEntryId: reversed.id, reasonCode: "MANUAL_REQUIRED" },
        });
      }
      return reversed;
    }),
  );
}
