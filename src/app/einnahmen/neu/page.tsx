import { PageHeader } from "@/components/PageHeader";
import { loadIncomeFormBase } from "@/components/income/income-form-core";
import { defaultScheme } from "@/components/income/income-ui";
import { IncomeForm } from "@/components/income/IncomeForm";
import { isIncomeKind, type IncomeTaxScheme } from "@/domain/income/types";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** Einnahme ohne Datei. `?art=INTEREST` waehlt die Art vor, `?korrektur=<id>` legt eine Korrektur zu einer Rechnung an. */
export default async function NeueEinnahmePage({ searchParams }: { searchParams: Promise<{ art?: string | string[]; korrektur?: string | string[] }> }) {
  const { art, korrektur } = await searchParams;
  const org = await getActiveOrg();
  const base = await loadIncomeFormBase(org);
  const original = typeof korrektur === "string" ? base.corrections.find((c) => c.id === korrektur) : undefined;
  const kind = original ? "CREDIT_NOTE" : typeof art === "string" && isIncomeKind(art) ? art : "MARKETPLACE";
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Einnahme erfassen" subtitle="Für Geld, zu dem du keine Datei hast. Eine Rechnung als PDF lädst du besser hoch." backHref="/einnahmen" backLabel="Einnahmen" />
      <IncomeForm
        id={null}
        initial={{
          kind, number: "", issueDate: base.today, deliveryDate: "", deliveryEnd: "", dueDate: "", customerId: original?.customerId ?? null, customerName: original?.customerName ?? null, buyerName: original && original.customerId === null ? (original.customerName ?? "") : "", buyerVatId: "", buyerCountry: original?.buyerCountry ?? null, ossKind: original?.ossKind ?? null,
          taxScheme: original ? (original.taxScheme as IncomeTaxScheme) : defaultScheme(kind, base.smallBusiness), lines: [], description: "", note: "", correctsId: original?.id ?? null, costCenterId: null,
        }}
        smallBusiness={base.smallBusiness}
        accounting={base.accounting}
        hasFile={false}
        remaining={0}
        corrections={base.corrections}
        costCenters={base.costCenters}
        conflicts={[]}
        today={base.today}
      />
    </div>
  );
}
