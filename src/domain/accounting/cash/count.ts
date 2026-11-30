/**
 * Kassensturz (Schreibpfad, GoBD): gezählter Bestand gegen den Buchbestand (Journalsaldo des Kassenkontos am Ende des
 * Tages). `CashCount` entsteht immer. Differenz 0: kein Eintrag. Differenz ≠ 0: nur mit vom Bediener gewählter Kategorie
 * (`CASH_DIFF_CATEGORY_REQUIRED`, kein Standardkonto) als Eintrag `COUNT_DIFF` (Mehrbetrag = Einnahme, Fehlbetrag =
 * Ausgabe, Richtungsprüfung und Bestandsprüfung wie jeder Eintrag). Sperrreihenfolge Org -> Kassenbuch; Idempotenz über die
 * aus Firma und Schlüssel abgeleitete Id.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { cashCountSchema } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { planDay } from "../posting/bank";
import { assertAccountingEnabledWithinTx, checkedCashId, loadCashBookWithinTx, CASH_BOOK_ENTITY } from "./book";
import { assertNotFuture, bookCashEntryWithinTx, cashIdFor } from "./entry";
import { cashBalanceAtEndOfDayWithinTx } from "./read";
import { CASH_COUNT_DIFF_TEXT } from "./texts";

export interface CashCountResult {
  id: string;
  cashBookId: string;
  date: string;
  countedCents: number;
  bookBalanceCents: number;
  differenceCents: number;
  /** Differenz-Eintrag (nur bei Differenz ≠ 0). */
  differenceEntryId: string | null;
  differenceSeq: number | null;
  replayed: boolean;
}

export async function countCash(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CashCountResult> {
  const input = parseOrValidation(() => cashCountSchema.parse(raw));
  const bookId = checkedCashId(input.cashBookId);
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const countId = cashIdFor(orgId, "count", input.idempotencyKey);
  const diffEntryId = cashIdFor(orgId, "entry", `diff:${input.idempotencyKey}`);
  const note = input.note !== undefined && input.note.length > 0 ? input.note : null;
  planDay(input.date);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(
      async (tx) => {
        await lockOrganization(tx, orgId);
        await assertAccountingEnabledWithinTx(tx, orgId);
        await lockRow(tx, "CashBook", bookId, orgId);
        const book = await loadCashBookWithinTx(tx, orgId, bookId);

        const existing = await tx.cashCount.findFirst({
          where: { id: countId, orgId },
          select: { id: true, cashBookId: true, countDate: true, countedCents: true, bookBalanceCents: true, differenceCents: true, note: true, differenceEntry: { select: { id: true, seq: true, categoryKey: true } } },
        });
        if (existing) {
          const same =
            existing.cashBookId === book.id &&
            berlinDateKey(existing.countDate) === input.date &&
            existing.countedCents === input.countedCents &&
            existing.note === note &&
            (existing.differenceEntry === null || existing.differenceEntry.categoryKey === (input.differenceCategoryKey ?? null));
          if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
          return {
            id: existing.id,
            cashBookId: existing.cashBookId,
            date: input.date,
            countedCents: existing.countedCents,
            bookBalanceCents: existing.bookBalanceCents,
            differenceCents: existing.differenceCents,
            differenceEntryId: existing.differenceEntry?.id ?? null,
            differenceSeq: existing.differenceEntry?.seq ?? null,
            replayed: true,
          };
        }

        if (book.archived) throw new AccountingError("CASH_BOOK_ARCHIVED");
        assertNotFuture(input.date, now);
        const bookBalance = await cashBalanceAtEndOfDayWithinTx(tx, orgId, book.ledgerAccountId, input.date);
        const difference = input.countedCents - bookBalance;
        let entry: { id: string; seq: number } | null = null;
        if (difference !== 0) {
          if (input.differenceCategoryKey === undefined) throw new AccountingError("CASH_DIFF_CATEGORY_REQUIRED");
          const booked = await bookCashEntryWithinTx(tx, {
            orgId,
            book,
            id: diffEntryId,
            kind: "COUNT_DIFF",
            day: input.date,
            direction: difference > 0 ? "IN" : "OUT",
            amountCents: Math.abs(difference),
            categoryKey: input.differenceCategoryKey,
            text: CASH_COUNT_DIFF_TEXT,
            actor: who,
            now,
          });
          entry = { id: booked.id, seq: booked.seq };
        }
        await tx.cashCount.create({
          data: {
            id: countId,
            orgId,
            cashBookId: book.id,
            countDate: planDay(input.date),
            countedCents: input.countedCents,
            bookBalanceCents: bookBalance,
            differenceCents: difference,
            differenceEntryId: entry?.id ?? null,
            note,
            createdBy: who,
          },
          select: { id: true },
        });
        await appendChangeLog(tx, {
          orgId,
          entity: CASH_BOOK_ENTITY,
          entityId: book.id,
          action: "COUNT",
          actor: who,
          at: now,
          diff: { countId, date: input.date, countedCents: input.countedCents, bookBalanceCents: bookBalance, differenceCents: difference, differenceEntryId: entry?.id ?? null, categoryKey: input.differenceCategoryKey ?? null },
        });
        return {
          id: countId,
          cashBookId: book.id,
          date: input.date,
          countedCents: input.countedCents,
          bookBalanceCents: bookBalance,
          differenceCents: difference,
          differenceEntryId: entry?.id ?? null,
          differenceSeq: entry?.seq ?? null,
          replayed: false,
        };
      },
      { timeout: 60_000, maxWait: 10_000 },
    ),
  );
}
