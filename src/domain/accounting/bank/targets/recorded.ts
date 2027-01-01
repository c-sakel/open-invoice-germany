/**
 * Ziel RECORDED der Bankzuordnung: Der Umsatz gehoert zu einer schon eingetragenen Zahlung (Onlineshop, Zahlungsanbieter).
 * Angelegt wird es nur von `@/domain/bank/recorded`, nie aus einer Eingabe; hier steht nur die Ruecknahme. Sie storniert die
 * eigene Buchung (falls es eine gibt) und laesst die eingetragene Zahlung unveraendert.
 */
import { reverseJournalEntryWithinTx } from "../../journal/write";
import type { UndoHandler } from "../assign-targets";

export const recordedTarget: UndoHandler = {
  undoLocks: () => ({}),
  async undo(ctx, row) {
    if (row.journalEntryId === null) return { journalEntryId: null, bookingDate: ctx.bankTx.bookingDate, shifted: false, changeLog: { recordedKey: row.recordedKey } };
    const res = await reverseJournalEntryWithinTx(ctx.tx, ctx.orgId, row.journalEntryId, { actor: ctx.actor, now: ctx.now, reason: ctx.reason });
    return { journalEntryId: res.id, bookingDate: res.bookingDate, shifted: res.shifted, changeLog: { recordedKey: row.recordedKey } };
  },
};
