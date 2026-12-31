/**
 * Ziel CASH: Bargeldabhebung (DBIT, Geld kommt in die Kasse) bzw. -einzahlung (CRDT, Geld verlässt die Kasse) zwischen Bankkonto
 * und Kassenbuch. Genau EINE Buchung je Zuordnung (Herkunft `BANK`, Herkunfts-Id = Zuordnung): Abhebung D Kasse / C Bank,
 * Einzahlung D Bank / C Kasse (`planBankCashEntry`). Der Kassenbucheintrag (`kind BANK`, `bankAssignmentId`) verweist auf
 * dieselbe Buchung; er entsteht nach der Zuordnungszeile (`afterAssign`). Eine Einzahlung unterliegt der Bestandsprüfung
 * (`CASH_NEGATIVE`), ebenso die Rücknahme einer Abhebung. Rücknahme: Storno der Buchung und Gegeneintrag `REVERSAL`
 * (`afterUndo`, verweist auf die UNDO-Zeile). Sperren: Org -> Umsatz -> Kassenbuch; die Rücknahme sperrt das Kassenbuch erst
 * nach dem Lesen des (unveränderlichen) Eintrags, nach allen übrigen Sperren (D12).
 */
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { lockRow } from "@/lib/db-lock";
import { berlinDateKey } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { AccountingError } from "../../errors";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "../../journal/write";
import { planBankCashEntry, planDay } from "../../posting/bank";
import { loadCashBookWithinTx } from "../../cash/book";
import { CASH_ENTRY_ENTITY, nextCashSeqWithinTx, oppositeDirection, signedDelta, type CashDirection } from "../../cash/entry";
import { assertCashReversalWithinTx, assertCashRunningWithinTx } from "../../cash/read";
import { cashReversalText } from "../../cash/texts";
import type { TargetHandler, Tx } from "../assign-targets";
import { loadCategoryContext } from "./category";

type CashLine = Extract<BankAssignmentLineInput, { target: "CASH" }>;

const ENTRY_TEXT_MAX = 200;

function asDirection(value: string): CashDirection {
  if (value === "IN" || value === "OUT") return value;
  throw new AccountingError("ASSIGNMENT_STATE");
}

/** Kassenbucheintrag einer aktiven Bankzuordnung (Original der Abhebung/Einzahlung). */
async function entryOfAssignment(tx: Tx, orgId: string, assignmentId: string) {
  const e = await tx.cashEntry.findFirst({
    where: { orgId, bankAssignmentId: assignmentId, kind: "BANK" },
    select: { id: true, cashBookId: true, seq: true, direction: true, amountCents: true, journalEntryId: true, journalEntry: { select: { bookingDate: true } } },
  });
  if (!e) throw new AccountingError("ASSIGNMENT_STATE");
  return e;
}

export const cashTarget: TargetHandler<CashLine> = {
  locks: (line) => ({ cashBooks: [line.cashBookId] }),
  undoLocks: () => ({}),

  async assign(ctx, line, assignmentId) {
    const { tx, orgId, bankTx } = ctx;
    const book = await loadCashBookWithinTx(tx, orgId, line.cashBookId);
    if (book.archived) throw new AccountingError("CASH_BOOK_ARCHIVED");
    if (bankTx.kind !== "REGULAR") throw new AccountingError("BANK_TX_NOT_ASSIGNABLE");
    // Abhebung (DBIT): Geld kommt in die Kasse; Einzahlung (CRDT): Geld verlässt die Kasse.
    const direction: CashDirection = bankTx.direction === "DBIT" ? "IN" : "OUT";
    const { accounts } = await loadCategoryContext(tx, orgId);
    const draft = planBankCashEntry({
      direction: bankTx.direction,
      amountCents: line.amountCents,
      day: ctx.day,
      bankMoney: ctx.moneyAccount,
      cashMoney: book.accountNumber,
      assignmentId,
      accounts,
      ...(ctx.inputText !== null ? { text: ctx.inputText } : {}),
    });
    await assertCashRunningWithinTx(tx, orgId, book.ledgerAccountId, ctx.day, signedDelta(direction, line.amountCents));
    const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: ctx.actor, now: ctx.now });
    return { journalEntryId: res.id };
  },

  async afterAssign(ctx, line, assignmentId, outcome) {
    const { tx, orgId } = ctx;
    const direction: CashDirection = ctx.bankTx.direction === "DBIT" ? "IN" : "OUT";
    if (outcome.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const journal = await tx.journalEntry.findFirst({ where: { id: outcome.journalEntryId, orgId }, select: { text: true } });
    if (!journal) throw new AccountingError("ASSIGNMENT_STATE");
    const seq = await nextCashSeqWithinTx(tx, line.cashBookId);
    const created = await tx.cashEntry.create({
      data: {
        orgId,
        cashBookId: line.cashBookId,
        seq,
        entryDate: planDay(ctx.day),
        direction,
        amountCents: line.amountCents,
        kind: "BANK",
        text: journal.text.slice(0, ENTRY_TEXT_MAX),
        journalEntryId: outcome.journalEntryId,
        bankAssignmentId: assignmentId,
        createdBy: ctx.actor,
      },
      select: { id: true },
    });
    await appendChangeLog(tx, {
      orgId,
      entity: CASH_ENTRY_ENTITY,
      entityId: created.id,
      action: "CREATE",
      actor: ctx.actor,
      at: ctx.now,
      diff: { cashBookId: line.cashBookId, seq, kind: "BANK", direction, amountCents: line.amountCents, categoryKey: null, date: ctx.day, journalEntryId: outcome.journalEntryId, bankAssignmentId: assignmentId },
    });
  },

  async sameAsStored(ctx, line, row) {
    if (row.target !== "CASH") return false;
    const e = await ctx.tx.cashEntry.findFirst({ where: { orgId: ctx.orgId, bankAssignmentId: row.id, kind: "BANK" }, select: { cashBookId: true } });
    return e !== null && e.cashBookId === line.cashBookId;
  },

  async undo(ctx, row) {
    const { tx, orgId } = ctx;
    if (row.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const orig = await entryOfAssignment(tx, orgId, row.id);
    await lockRow(tx, "CashBook", orig.cashBookId, orgId);
    const book = await loadCashBookWithinTx(tx, orgId, orig.cashBookId);
    if (book.archived) throw new AccountingError("CASH_BOOK_ARCHIVED");
    const direction = oppositeDirection(asDirection(orig.direction));
    await assertCashReversalWithinTx(tx, orgId, book.ledgerAccountId, orig.journalEntry.bookingDate, signedDelta(direction, orig.amountCents), ctx.now);
    const res = await reverseJournalEntryWithinTx(tx, orgId, row.journalEntryId, { actor: ctx.actor, now: ctx.now, reason: ctx.reason });
    return { journalEntryId: res.id, bookingDate: res.bookingDate, shifted: res.shifted, changeLog: { cashEntryId: orig.id, cashBookId: orig.cashBookId } };
  },

  async afterUndo(ctx, row, undoId, outcome) {
    const { tx, orgId } = ctx;
    if (outcome.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const orig = await entryOfAssignment(tx, orgId, row.id);
    const direction = oppositeDirection(asDirection(orig.direction));
    const seq = await nextCashSeqWithinTx(tx, orig.cashBookId);
    const created = await tx.cashEntry.create({
      data: {
        orgId,
        cashBookId: orig.cashBookId,
        seq,
        entryDate: outcome.bookingDate,
        direction,
        amountCents: orig.amountCents,
        kind: "REVERSAL",
        text: cashReversalText(orig.seq),
        journalEntryId: outcome.journalEntryId,
        reversesCashEntryId: orig.id,
        bankAssignmentId: undoId,
        createdBy: ctx.actor,
      },
      select: { id: true },
    });
    await appendChangeLog(tx, {
      orgId,
      entity: CASH_ENTRY_ENTITY,
      entityId: created.id,
      action: "REVERSE",
      actor: ctx.actor,
      at: ctx.now,
      diff: {
        cashBookId: orig.cashBookId,
        seq,
        reversesCashEntryId: orig.id,
        reversesSeq: orig.seq,
        direction,
        amountCents: orig.amountCents,
        journalEntryId: outcome.journalEntryId,
        bookingDate: berlinDateKey(outcome.bookingDate),
        shifted: outcome.shifted,
        bankAssignmentId: undoId,
      },
    });
  },
};
