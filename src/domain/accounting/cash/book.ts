/**
 * Kassenbücher anlegen und archivieren (Schreibpfad, GoBD). Ein Kassenbuch gehört zu genau einem Konto des Kontenplans
 * (Art MONEY oder Systemkonto Kasse, ohne IBAN, noch keinem anderen Kassenbuch zugeordnet). Ohne Kontonummer dient das
 * Systemkonto Kasse. Der Bestand ist der Journalsaldo des Kontos; ein Kassenbuch lässt sich nur bei Bestand 0 archivieren.
 * Sperrreihenfolge: Org -> Kassenbuch. ChangeLog `CASH_BOOK` (`CREATE`, `ARCHIVE`).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { cashBookSchema } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { getDatevSettings } from "@/domain/export/datev/settings";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { cashIdFor } from "./entry";
import { cashBalanceBeforeWithinTx } from "./read";
import { CASH_BOOK_NOT_FOUND, CASH_DETAIL } from "./texts";

type Tx = Prisma.TransactionClient;

export const CASH_BOOK_ENTITY = "CASH_BOOK";

export interface CashBookRef {
  id: string;
  name: string;
  currency: string;
  archived: boolean;
  ledgerAccountId: string;
  accountNumber: number;
}

export interface CreateCashBookResult {
  id: string;
  name: string;
  accountNumber: number;
  /** true: gleicher Idempotenz-Schlüssel mit gleichem Inhalt schon verarbeitet, nichts neu geschrieben. */
  replayed: boolean;
}

export interface ArchiveCashBookResult {
  id: string;
  /** false: das Kassenbuch war schon archiviert. */
  changed: boolean;
}

export async function assertAccountingEnabledWithinTx(tx: Tx, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

export function checkedCashId(id: string): string {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new NotFoundError(CASH_BOOK_NOT_FOUND);
  return id;
}

/** Kassenbuch der Firma (fremde oder unbekannte Id -> 404). */
export async function loadCashBookWithinTx(tx: Tx, orgId: string, id: string): Promise<CashBookRef> {
  const row = await tx.cashBook.findFirst({
    where: { id, orgId },
    select: { id: true, name: true, currency: true, archived: true, ledgerAccountId: true, ledgerAccount: { select: { number: true } } },
  });
  if (!row) throw new NotFoundError(CASH_BOOK_NOT_FOUND);
  return { id: row.id, name: row.name, currency: row.currency, archived: row.archived, ledgerAccountId: row.ledgerAccountId, accountNumber: row.ledgerAccount.number };
}

export async function createCashBook(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CreateCashBookResult> {
  const input = parseOrValidation(() => cashBookSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      // Idempotenz: Id aus Firma und Schlüssel; gleicher Inhalt = Replay, anderer = Konflikt (vor allen Namens-/Kontoprüfungen).
      const bookId = input.idempotencyKey === undefined ? null : cashIdFor(orgId, "book", input.idempotencyKey);
      if (bookId !== null) {
        const prior = await tx.cashBook.findFirst({ where: { id: bookId, orgId }, select: { id: true, name: true, ledgerAccount: { select: { number: true } } } });
        if (prior) {
          if (prior.name !== input.name || (input.accountNumber !== undefined && input.accountNumber !== prior.ledgerAccount.number)) throw new AccountingError("IDEMPOTENCY_CONFLICT");
          return { id: prior.id, name: prior.name, accountNumber: prior.ledgerAccount.number, replayed: true };
        }
      }
      // Das Standard-Kassenbuch nimmt das Kassenkonto der DATEV-Einstellungen, auf das auch Barzahlungen aus Rechnungen
      // gebucht werden (eine Wahrheit, D11); fehlt es oder weicht ein Systemkonto Kasse davon ab, wird nicht geraten.
      const cashSetting = (await getDatevSettings(orgId, tx)).cashAccount;
      const number = input.accountNumber ?? cashSetting;
      if (number === null || number === undefined) throw new AccountingError("CASH_ACCOUNT_MISMATCH");
      const account = await tx.ledgerAccount.findUnique({
        where: { orgId_number: { orgId, number } },
        select: { id: true, number: true, kind: true, systemKey: true, archived: true, iban: true, cashBook: { select: { id: true } } },
      });
      if (!account) throw new AccountingError("ACCOUNT_UNKNOWN");
      if (account.systemKey === "CASH" && cashSetting !== null && cashSetting !== account.number) throw new AccountingError("CASH_ACCOUNT_MISMATCH");
      if (account.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
      // Geldtransit ist nie eine Kasse (sonst buchte jede Bank-Umbuchung die Kasse ohne Kassenbucheintrag, D11).
      if (account.systemKey === "TRANSIT") throw new AccountingError("TRANSIT_ACCOUNT");
      if (!(account.kind === "MONEY" || account.systemKey === "CASH") || account.systemKey === "BANK" || account.iban !== null) throw new AccountingError("VALIDATION", [CASH_DETAIL.ACCOUNT_NOT_CASH_CAPABLE]);
      if (account.cashBook !== null) throw new AccountingError("VALIDATION", [CASH_DETAIL.ACCOUNT_IN_USE]);
      const sameName = await tx.cashBook.findFirst({ where: { orgId, name: input.name }, select: { id: true } });
      if (sameName) throw new AccountingError("VALIDATION", [CASH_DETAIL.NAME_IN_USE]);
      const created = await tx.cashBook.create({ data: { ...(bookId === null ? {} : { id: bookId }), orgId, name: input.name, ledgerAccountId: account.id, currency: "EUR", createdBy: who }, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: CASH_BOOK_ENTITY,
        entityId: created.id,
        action: "CREATE",
        actor: who,
        at: now,
        diff: { name: input.name, accountNumber: account.number },
      });
      return { id: created.id, name: input.name, accountNumber: account.number, replayed: false };
    }),
  );
}

export async function archiveCashBook(orgId: string, cashBookId: string, actor: string, options: WriteOptions = {}): Promise<ArchiveCashBookResult> {
  const id = checkedCashId(cashBookId);
  const who = cleanActor(actor);
  const now = resolveNow(options);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      await lockRow(tx, "CashBook", id, orgId);
      const book = await loadCashBookWithinTx(tx, orgId, id);
      if (book.archived) return { id, changed: false };
      const balance = await cashBalanceBeforeWithinTx(tx, orgId, book.ledgerAccountId, new Date(Date.UTC(9999, 0, 1)));
      if (balance !== 0) throw new AccountingError("CASH_NOT_EMPTY");
      await tx.cashBook.update({ where: { id }, data: { archived: true }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: CASH_BOOK_ENTITY, entityId: id, action: "ARCHIVE", actor: who, at: now, diff: { name: book.name, accountNumber: book.accountNumber } });
      return { id, changed: true };
    }),
  );
}
