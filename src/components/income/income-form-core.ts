/** Vorgaben der Einnahmen-Maske fuer die Seiten (Server): Firma, Buchhaltung, korrigierbare Rechnungen. */
import { berlinDateKey } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { effectiveTaxScheme } from "@/lib/small-business";
import { accountingScope } from "@/components/incoming/incoming-nav";
import { formatIsoDay } from "@/components/incoming/incoming-ui";
import { costCenterOptions, type CostCenterOption } from "@/domain/cost-center/manage";
import { correctableIncomes } from "@/domain/income/read";
import type { getActiveOrg } from "@/lib/org";
import type { CorrectionOption } from "./IncomeForm";

export async function loadIncomeFormBase(org: Awaited<ReturnType<typeof getActiveOrg>>, costCenterId: string | null = null): Promise<{ smallBusiness: boolean; accounting: boolean; corrections: CorrectionOption[]; costCenters: CostCenterOption[]; today: string }> {
  const [scope, corrections, costCenters] = await Promise.all([accountingScope(org.id), correctableIncomes(org.id), costCenterOptions(org.id, costCenterId)]);
  return {
    smallBusiness: effectiveTaxScheme(org) === "KLEINUNTERNEHMER",
    accounting: scope !== null,
    corrections: corrections.map((c) => ({
      id: c.id,
      label: [c.number ?? "ohne Nummer", c.partner, c.issueDate ? formatIsoDay(berlinDateKey(c.issueDate)) : null, formatCents(c.openCents)].filter(Boolean).join(", "),
      taxScheme: c.taxScheme,
      ossKind: c.ossKind === "GOODS" || c.ossKind === "SERVICE" ? c.ossKind : null,
      buyerCountry: c.buyerCountry,
      customerId: c.customerId,
      customerName: c.partner,
    })),
    costCenters,
    today: berlinDateKey(new Date()),
  };
}
