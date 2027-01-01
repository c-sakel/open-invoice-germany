/**
 * Kunde aendern inklusive Debitorennummer. Die Nummer geht ausschliesslich ueber `setCustomerDatevAccountWithinTx`
 * (Bereich, Eindeutigkeit, Sperre nach dem ersten Export); alle uebrigen Felder wie in `updateCustomer`.
 * Nummer und uebrige Felder laufen in EINER Transaktion: scheitert eines, wird nichts geschrieben.
 */
import { recordedTx } from "@/domain/audit/record";
import { datevAccountInputSchema } from "@/schemas/datev";
import { setCustomerDatevAccountWithinTx } from "@/domain/export/datev/debtors";
import type { Customer } from "@/generated/prisma/client";
import { updateCustomer, updateCustomerWithinTx } from "./save";

export async function updateCustomerWithDatev(orgId: string, id: string, rawInput: unknown, actor: string): Promise<Customer> {
  const raw = rawInput && typeof rawInput === "object" ? { ...(rawInput as Record<string, unknown>) } : {};
  if (raw.datevAccount === undefined) {
    delete raw.datevAccount;
    return updateCustomer(orgId, id, raw, actor);
  }
  const account = datevAccountInputSchema.parse(raw.datevAccount);
  delete raw.datevAccount;
  return recordedTx(orgId, async (tx) => {
    await setCustomerDatevAccountWithinTx(tx, orgId, id, account, actor);
    return updateCustomerWithinTx(tx, orgId, id, raw, actor);
  });
}
