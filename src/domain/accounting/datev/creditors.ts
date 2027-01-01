/**
 * Kreditorennummern (Personenkonten ab 7·10^n) für den DATEV-Stapel aus dem Journal: Vergabe beim Lauf, Pflege von Hand mit
 * Sperre nach der ersten Übergabe, dazu die Einstellungen Sammelkreditor und Art der Kreditoren (`AccountingSettings`).
 * Der Sammelkreditor nimmt im Modus COLLECTIVE alle Belege auf, im Modus PERSONAL die ohne zugeordneten Lieferanten.
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { inJournalBatchWithinTx } from "@/domain/export/datev/debtors";
import { DatevError } from "@/domain/export/datev/errors";
import { accountRules, getDatevSettings } from "@/domain/export/datev/settings";
import { journalBatchSettingsSchema } from "@/schemas/accounting-datev";
import { ACCOUNTING_SETTINGS_ENTITY } from "../setup";
import { recordChanges, recordedTx } from "@/domain/audit/record";
import { changesOf } from "@/domain/audit/record";

type Tx = Prisma.TransactionClient;

export interface CreditorSettings {
  creditorMode: "COLLECTIVE" | "PERSONAL";
  collectiveCreditorAccount: number | null;
}

export async function creditorSettings(orgId: string, db: Tx | typeof dbInternal = dbInternal): Promise<CreditorSettings> {
  const row = await db.accountingSettings.findUnique({ where: { orgId }, select: { creditorMode: true, collectiveCreditorAccount: true } });
  return { creditorMode: row?.creditorMode === "PERSONAL" ? "PERSONAL" : "COLLECTIVE", collectiveCreditorAccount: row?.collectiveCreditorAccount ?? null };
}

async function assertCreditorAccountWithinTx(tx: Tx, orgId: string, account: number, what: string): Promise<void> {
  const { creditorMin, creditorMax } = accountRules((await getDatevSettings(orgId, tx)).accountLength);
  if (account < creditorMin || account > creditorMax) throw new DatevError("ACCOUNT_OUT_OF_RANGE", `${what} muss zwischen ${creditorMin} und ${creditorMax} liegen.`);
}

export async function saveCreditorSettings(orgId: string, raw: z.input<typeof journalBatchSettingsSchema>, actor: string, now: Date = new Date()): Promise<CreditorSettings> {
  const input = journalBatchSettingsSchema.parse(raw);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const before = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true } });
      const old = await creditorSettings(orgId, tx);
      if (!before) throw new DatevError("SETTINGS_INCOMPLETE", "Die Buchhaltung ist noch nicht eingerichtet.");
      const account = input.collectiveCreditorAccount;
      if (typeof account === "number") {
        await assertCreditorAccountWithinTx(tx, orgId, account, "Sammelkreditor");
        const taken = await tx.customer.findFirst({ where: { orgId, datevCreditorAccount: account }, select: { id: true } });
        if (taken) throw new DatevError("DEBTOR_DUPLICATE", "Diese Nummer gehört bereits einem Lieferanten.");
      }
      await tx.accountingSettings.update({ where: { orgId }, data: input, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ACCOUNTING_SETTINGS_ENTITY, entityId: before.id, action: "UPDATE", actor, at: now, diff: { changes: changesOf({ values: { ...old }, hidden: {} }, { values: { ...(await creditorSettings(orgId, tx)) }, hidden: {} }) } });
      return creditorSettings(orgId, tx);
    }),
  );
}

/** Kreditorennummer eines Kontakts setzen oder löschen (null); gesperrt, sobald eine Buchung des Lieferanten übergeben ist. */
export async function setCreditorAccount(orgId: string, contactId: string, account: number | null, actor: string): Promise<void> {
  if (account !== null && !Number.isInteger(account)) throw new DatevError("VALIDATION", "Kreditorennummer: ganze Zahl.");
  await recordedTx(orgId, async (tx) => {
    const contact = await tx.customer.findFirst({ where: { id: contactId, orgId }, select: { datevCreditorAccount: true } });
    if (!contact) throw new DatevError("NOT_FOUND", "Kontakt nicht gefunden.");
    if (contact.datevCreditorAccount === account) return;
    if (await inJournalBatchWithinTx(tx, orgId, contactId, "PAYABLES")) throw new DatevError("DEBTOR_LOCKED", "Die Kreditorennummer ist nach der ersten Übergabe gesperrt.");
    if (account !== null) {
      await assertCreditorAccountWithinTx(tx, orgId, account, "Kreditorennummer");
      const clash = await tx.customer.findFirst({ where: { orgId, datevCreditorAccount: account }, select: { id: true } });
      if (clash || (await creditorSettings(orgId, tx)).collectiveCreditorAccount === account) throw new DatevError("DEBTOR_DUPLICATE", "Die Kreditorennummer ist bereits vergeben.");
    }
    await recordChanges(tx, { orgId, actor }, { table: "CUSTOMER", where: { id: contactId, orgId } }, () => tx.customer.update({ where: { id: contactId }, data: { datevCreditorAccount: account }, select: { id: true } }));
    await logActivity(tx, { orgId, entityType: "CUSTOMER", entityId: contactId, type: "DATEV_CREDITOR_ACCOUNT_SET", actor, data: { cleared: account === null } });
  });
}

/** Kreditorennummern der Lieferanten; fehlende werden fortlaufend vergeben (Reihenfolge Name, Id). Sperre hält der Aufrufer. */
export async function assignCreditorAccountsWithinTx(tx: Tx, orgId: string, contactIds: readonly string[], accountLength: number, collective: number | null, actor: string = "system"): Promise<Map<string, number>> {
  const { creditorMin, creditorMax } = accountRules(accountLength);
  const contacts = await tx.customer.findMany({
    where: { orgId, id: { in: [...new Set(contactIds)] } },
    select: { id: true, datevCreditorAccount: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const top = await tx.customer.aggregate({ where: { orgId, datevCreditorAccount: { not: null } }, _max: { datevCreditorAccount: true } });
  let next = Math.max(top._max.datevCreditorAccount ?? 0, creditorMin - 1) + 1;
  const out = new Map<string, number>();
  for (const c of contacts) if (c.datevCreditorAccount !== null) out.set(c.id, c.datevCreditorAccount);
  const missing = contacts.filter((c) => c.datevCreditorAccount === null);
  if (missing.length === 0) return out;
  await recordChanges(tx, { orgId, actor }, { table: "CUSTOMER", where: { orgId, id: { in: missing.map((c) => c.id) } } }, async () => {
    for (const c of missing) {
      if (next === collective) next += 1;
      if (next > creditorMax) throw new DatevError("DEBTOR_RANGE_EXHAUSTED", "Im Kreditorenbereich ist keine Nummer mehr frei.");
      await tx.customer.update({ where: { id: c.id }, data: { datevCreditorAccount: next }, select: { id: true } });
      out.set(c.id, next);
      next += 1;
    }
  });
  return out;
}
