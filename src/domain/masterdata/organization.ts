/**
 * Firmendaten anlegen und ändern: der eine Weg für Oberfläche und KI-Assistent. Jede Änderung steht im Änderungsprotokoll,
 * in derselben Transaktion; die Bankverbindung in einem eigenen Eintrag. Neue Wege, die Firmendaten schreiben, gehen hier durch (bank-change.test.ts achtet darauf).
 */
import type { Organization, Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { logBankChange } from "./bank-change";
import { recordCreated, recordedChange } from "@/domain/audit/record";

const BANK = { iban: true, bic: true, bankName: true, accountHolder: true } as const;
type BankFields = Record<keyof typeof BANK, string | null>;
const bankOf = (o: BankFields): BankFields => ({ iban: o.iban, bic: o.bic, bankName: o.bankName, accountHolder: o.accountHolder });

export async function updateOrganization(orgId: string, data: Prisma.OrganizationUncheckedUpdateInput, actor: string): Promise<Organization> {
  return recordedChange({ orgId, actor }, { table: "ORGANIZATION", where: { id: orgId } }, async (tx) => {
    const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: BANK });
    const updated = await tx.organization.update({ where: { id: orgId }, data });
    await logBankChange(tx, { orgId, entityId: orgId, target: "ORGANIZATION", actor, before: bankOf(before), after: bankOf(updated) });
    return updated;
  });
}

/** Ersteinrichtung: mit ihr beginnt das Änderungsprotokoll der Firma. */
export async function createOrganizationWithinTx(tx: Prisma.TransactionClient, data: Prisma.OrganizationUncheckedCreateInput, actor: string): Promise<Organization> {
  const org = await tx.organization.create({ data });
  await recordCreated(tx, { orgId: org.id, actor }, "ORGANIZATION", org.id);
  // Das Konto aus der Ersteinrichtung ist aelter als die Firma und steht deshalb erst jetzt im Protokoll.
  const users = await tx.user.findMany({ where: { orgId: null }, select: { id: true } });
  await recordCreated(tx, { orgId: org.id, actor }, "USER", users.map((u) => u.id));
  await logBankChange(tx, { orgId: org.id, entityId: org.id, target: "ORGANIZATION", actor, before: null, after: bankOf(org) });
  return org;
}

export const createOrganization = (data: Prisma.OrganizationUncheckedCreateInput, actor: string): Promise<Organization> =>
  dbInternal.$transaction((tx) => createOrganizationWithinTx(tx, data, actor));
