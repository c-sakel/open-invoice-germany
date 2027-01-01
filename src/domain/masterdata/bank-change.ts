/** Aenderungen an Bankverbindungen stehen im Aenderungsprotokoll: sie entscheiden, wohin Kunden zahlen. */
import type { Prisma } from "@/generated/prisma/client";
import { appendChangeLog } from "@/domain/audit";

type BankFields = Record<string, string | null | undefined>;

export async function logBankChange(
  tx: Prisma.TransactionClient,
  input: { orgId: string; entityId: string; target: "ORGANIZATION" | "PAYMENT_METHOD"; actor: string; before: BankFields | null; after: BankFields; now?: Date },
): Promise<void> {
  const changes: Record<string, { from: string | null; to: string | null }> = {};
  for (const [field, value] of Object.entries(input.after)) {
    const from = input.before?.[field] || null;
    const to = value || null;
    if (from !== to) changes[field] = { from, to };
  }
  if (Object.keys(changes).length === 0) return;
  await appendChangeLog(tx, { orgId: input.orgId, entity: "SETTINGS", entityId: input.entityId, action: "BANK_DETAILS", actor: input.actor, at: input.now ?? new Date(), diff: { target: input.target, changes } });
}
