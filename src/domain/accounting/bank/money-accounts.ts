/**
 * Geldkonten je Bankkonto: die IBAN haengt am Konto des Kontenplans (`LedgerAccount.iban`, Art MONEY oder Systemkonto BANK).
 * Erstes Setzen ist jederzeit erlaubt (auch nach dem Bestandsaufbau); Aendern oder Entfernen nur, solange das Konto keine
 * Buchungszeile hat (`IBAN_LOCKED`). Kassenkonten fuehren nie eine IBAN. Die Zuordnung wird nie geraten: ohne Konto zur IBAN
 * liefert `resolveBankMoneyAccount` `MONEY_ACCOUNT_MISSING`.
 *
 * Im ChangeLog steht die IBAN nur maskiert und als HMAC.
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { maskIban, normalizeIban } from "@/lib/iban";
import { appendChangeLog } from "@/domain/audit";
import { bankIbanHash } from "@/domain/bank/suggest";
import { ledgerIbanSchema } from "@/schemas/bank-accounting";
import { LEDGER_ACCOUNT_ENTITY } from "../clarify";
import { AccountingError } from "../errors";

type Tx = Prisma.TransactionClient;

const ACTOR_MAX = 200;

const setIbanSchema = z
  .object({
    accountNumber: z.number("Kontonummer: ganze Zahl").int("Kontonummer: ganze Zahl").min(1, "Kontonummer: ungültig").max(99_999_999, "Kontonummer: ungültig"),
    iban: ledgerIbanSchema,
  })
  .strict();

export interface SetLedgerIbanResult {
  accountNumber: number;
  /** Maskierte IBAN; null = Zuordnung entfernt. */
  ibanMasked: string | null;
  /** false = keine Aenderung (gleicher Wert). */
  changed: boolean;
}

export async function setLedgerIban(orgId: string, raw: unknown, actor: string, options: { now?: Date } = {}): Promise<SetLedgerIbanResult> {
  const parsed = setIbanSchema.safeParse(raw);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { accountNumber, iban } = parsed.data;
  const who = actor.trim();
  if (who.length === 0 || who.length > ACTOR_MAX) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true } });
      if (!settings?.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      const account = await tx.ledgerAccount.findUnique({
        where: { orgId_number: { orgId, number: accountNumber } },
        select: { id: true, kind: true, systemKey: true, archived: true, iban: true, cashBook: { select: { id: true } } },
      });
      if (!account) throw new AccountingError("ACCOUNT_UNKNOWN");
      if (account.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
      // Geldtransit ist nie ein Bankkonto (sonst liefen Umsätze auf Transit und Umbuchungen wären unmöglich).
      if (account.systemKey === "TRANSIT") throw new AccountingError("TRANSIT_ACCOUNT");
      if (!(account.kind === "MONEY" || account.systemKey === "BANK") || account.systemKey === "CASH" || account.cashBook !== null) throw new AccountingError("VALIDATION");
      if (account.iban === iban) return { accountNumber, ibanMasked: iban === null ? null : maskIban(iban), changed: false };

      if (iban !== null) {
        const other = await tx.ledgerAccount.findFirst({ where: { orgId, iban, id: { not: account.id } }, select: { id: true } });
        if (other) throw new AccountingError("IBAN_IN_USE");
      }
      // Erstes Setzen immer; Aendern/Entfernen nur ohne Buchungszeile.
      if (account.iban !== null) {
        const line = await tx.journalLine.findFirst({ where: { orgId, ledgerAccountId: account.id }, select: { id: true } });
        if (line) throw new AccountingError("IBAN_LOCKED");
      }
      await tx.ledgerAccount.update({ where: { id: account.id }, data: { iban }, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: LEDGER_ACCOUNT_ENTITY,
        entityId: account.id,
        action: "IBAN_SET",
        actor: who,
        at: now,
        diff: {
          number: accountNumber,
          iban: iban === null ? null : maskIban(iban),
          ibanHmac: bankIbanHash(iban),
          previousIban: account.iban === null ? null : maskIban(account.iban),
          previousIbanHmac: bankIbanHash(account.iban),
        },
      });
      return { accountNumber, ibanMasked: iban === null ? null : maskIban(iban), changed: true };
    }),
  );
}

/** Konto des Kontenplans zur IBAN eines Bankumsatzes (nicht archiviert) oder `MONEY_ACCOUNT_MISSING`; nie geraten. */
export async function resolveBankMoneyAccount(tx: Tx, orgId: string, accountIban: string): Promise<number> {
  const iban = normalizeIban(accountIban);
  if (iban.length === 0) throw new AccountingError("MONEY_ACCOUNT_MISSING");
  const row = await tx.ledgerAccount.findFirst({ where: { orgId, iban, archived: false }, select: { number: true } });
  if (!row) throw new AccountingError("MONEY_ACCOUNT_MISSING");
  return row.number;
}

export interface MoneyAccountRow {
  number: number;
  name: string;
  /** Kennung des Kontos im Kontenplan (MONEY, ASSET, ...). */
  kind: string;
  systemKey: string | null;
  archived: boolean;
  /** Maskierte IBAN; null = ohne Bankkonto. */
  ibanMasked: string | null;
  /** Kassenkonto (Kassenbuch oder Systemkonto CASH): fuehrt nie eine IBAN. */
  isCash: boolean;
  /** Das Konto hat Buchungszeilen: eine gesetzte IBAN ist gesperrt. */
  hasLines: boolean;
}

export interface UnassignedIban {
  ibanMasked: string;
  /** Anzahl importierter Umsaetze bzw. Salden mit dieser IBAN. */
  rows: number;
}

export interface MoneyAccountList {
  accounts: MoneyAccountRow[];
  /** IBANs aus Importen, denen noch kein Geldkonto zugeordnet ist (maskiert). */
  unassigned: UnassignedIban[];
}

/** Geldkonten der Firma (IBAN maskiert) und die noch nicht zugeordneten Bankkonten aus Importen. Nur lesend. */
export async function listMoneyAccounts(orgId: string): Promise<MoneyAccountList> {
  const rows = await dbInternal.ledgerAccount.findMany({
    where: { orgId, OR: [{ kind: "MONEY" }, { systemKey: { in: ["BANK", "CASH"] } }, { iban: { not: null } }] },
    select: { id: true, number: true, name: true, kind: true, systemKey: true, archived: true, iban: true, cashBook: { select: { id: true } } },
    orderBy: { number: "asc" },
  });
  const withLines = new Set(
    (await dbInternal.journalLine.findMany({ where: { orgId, ledgerAccountId: { in: rows.map((r) => r.id) } }, select: { ledgerAccountId: true }, distinct: ["ledgerAccountId"] })).map((l) => l.ledgerAccountId),
  );
  const accounts: MoneyAccountRow[] = rows.map((r) => ({
    number: r.number,
    name: r.name,
    kind: r.kind,
    systemKey: r.systemKey,
    archived: r.archived,
    ibanMasked: r.iban === null ? null : maskIban(r.iban),
    isCash: r.cashBook !== null || r.systemKey === "CASH",
    hasLines: withLines.has(r.id),
  }));
  const assigned = new Set(rows.flatMap((r) => (r.iban === null ? [] : [r.iban])));
  const counts = new Map<string, number>();
  for (const g of await dbInternal.bankTransaction.groupBy({ by: ["accountIban"], where: { orgId }, _count: { _all: true } })) counts.set(normalizeIban(g.accountIban), (counts.get(normalizeIban(g.accountIban)) ?? 0) + g._count._all);
  for (const g of await dbInternal.bankStatementBalance.groupBy({ by: ["accountIban"], where: { orgId }, _count: { _all: true } })) counts.set(normalizeIban(g.accountIban), (counts.get(normalizeIban(g.accountIban)) ?? 0) + g._count._all);
  const unassigned: UnassignedIban[] = [...counts.entries()]
    .filter(([iban]) => iban.length > 0 && !assigned.has(iban))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([iban, n]) => ({ ibanMasked: maskIban(iban), rows: n }));
  return { accounts, unassigned };
}
