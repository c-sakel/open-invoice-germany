/**
 * Firmendaten ändern: der eine Weg für Oberfläche und KI-Assistent. Ändert sich die Bankverbindung, steht das im Änderungsprotokoll,
 * in derselben Transaktion. Neue Wege, die Firmendaten schreiben, gehen hier durch (bank-change.test.ts achtet darauf).
 */
import type { Organization, Prisma } from "@/generated/prisma/client";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { dbInternal } from "@/lib/db";
import { logBankChange } from "./bank-change";

const BANK = { iban: true, bic: true, bankName: true, accountHolder: true } as const;
type BankFields = Record<keyof typeof BANK, string | null>;
const bankOf = (o: BankFields): BankFields => ({ iban: o.iban, bic: o.bic, bankName: o.bankName, accountHolder: o.accountHolder });

export async function updateOrganization(orgId: string, data: Prisma.OrganizationUncheckedUpdateInput, actor: string): Promise<Organization> {
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: BANK });
      const updated = await tx.organization.update({ where: { id: orgId }, data });
      await logBankChange(tx, { orgId, entityId: orgId, target: "ORGANIZATION", actor, before: bankOf(before), after: bankOf(updated) });
      return updated;
    }),
  );
}
