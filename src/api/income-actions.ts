/** Gemeinsame Antwort der Einnahmen-Routen: nach jeder Aktion der aktuelle Stand. */
import { getIncome, incomeConflicts } from "@/domain/income/read";
import { apiData } from "./response";
import { serializeIncome } from "./serializers/income";

export const INCOME_IDEMPOTENCY_REQUIRED = "Der Header Idempotency-Key ist Pflicht.";

export async function incomeResponse(orgId: string, id: string, status = 200) {
  const income = await getIncome(orgId, id);
  return apiData(serializeIncome(income, income.status === "DRAFT" ? await incomeConflicts(orgId, id) : []), status);
}
