/**
 * Geldkonto zu einem frisch verbundenen Bankkonto: Nutzer ohne Buchhaltungswissen sollen nach dem Verbinden nicht erst im
 * Kontenplan eine Zuordnung suchen muessen.
 *
 * - Gibt es schon ein Konto mit dieser IBAN, bleibt alles, wie es ist.
 * - Das Systemkonto Bank erhaelt die IBAN nur, wenn es noch keine hat und die IBAN die der Firma ist oder die Firma keine
 *   hinterlegt hat; sonst entsteht ein eigenes Konto mit der naechsten freien Nummer neben dem Bankkonto
 *   (SKR03 1210 bis 1290, SKR04 1810 bis 1890, in Zehnerschritten).
 * - Ohne eingerichtete Buchhaltung geschieht nichts.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { maskIban, normalizeIban } from "@/lib/iban";
import { appendChangeLog } from "@/domain/audit";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { bankIbanHash } from "@/domain/bank/suggest";
import { LEDGER_ACCOUNT_ENTITY } from "../clarify";

const STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90];

export interface EnsuredAccount {
  number: number;
  name: string;
  created: boolean;
}

export async function ensureBankMoneyAccount(orgId: string, raw: { iban: string; name: string }, actor: string, now: Date = new Date()): Promise<EnsuredAccount | null> {
  const iban = normalizeIban(raw.iban);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true } });
      if (!settings?.setupCompletedAt) return null;
      const known = await tx.ledgerAccount.findFirst({ where: { orgId, iban }, select: { number: true, name: true } });
      if (known) return { ...known, created: false };
      const bank = await tx.ledgerAccount.findFirst({ where: { orgId, systemKey: "BANK", archived: false }, select: { id: true, number: true, name: true, iban: true } });
      if (!bank) return null;
      const log = (entityId: string, action: "IBAN_SET" | "CREATE", number: number, name: string) =>
        appendChangeLog(tx, {
          orgId,
          entity: LEDGER_ACCOUNT_ENTITY,
          entityId,
          action,
          actor,
          at: now,
          diff: { number, name, iban: maskIban(iban), ibanHmac: bankIbanHash(iban), via: "BANK_CONNECT" },
        });
      if (bank.iban === null && iban !== PAYPAL_ACCOUNT_ID) {
        const org = await tx.organization.findUnique({ where: { id: orgId }, select: { iban: true } });
        const own = org?.iban ? normalizeIban(org.iban) : null;
        if (own === null || own === iban) {
          await tx.ledgerAccount.update({ where: { id: bank.id }, data: { iban }, select: { id: true } });
          await log(bank.id, "IBAN_SET", bank.number, bank.name);
          return { number: bank.number, name: bank.name, created: false };
        }
      }
      const used = new Set((await tx.ledgerAccount.findMany({ where: { orgId, number: { gt: bank.number, lte: bank.number + 90 } }, select: { number: true } })).map((a) => a.number));
      const number = STEPS.map((s) => bank.number + s).find((n) => !used.has(n));
      if (number === undefined) return null;
      const name = raw.name.trim().slice(0, 60) || "Bank";
      const created = await tx.ledgerAccount.create({ data: { orgId, number, name, kind: "MONEY", euerKey: "NEUTRAL_GELD", iban }, select: { id: true } });
      await log(created.id, "CREATE", number, name);
      return { number, name, created: true };
    }),
  );
}
