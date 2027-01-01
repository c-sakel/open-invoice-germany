import { AllowedLink } from "@/components/auth/AllowedLink";
import { ExpenseForm } from "@/components/expense/ExpenseForm";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { expenseForSource, prefillExpense } from "@/domain/expense/suggest";
import { berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";
import { searchParam } from "@/schemas/list-search";
import type { ExpenseSource } from "@/schemas/expense";
import { costCenterOptions } from "@/domain/cost-center/manage";

export const dynamic = "force-dynamic";

export default async function NeueAusgabePage({ searchParams }: { searchParams: Promise<{ beleg?: string; zahlung?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const sp = await searchParams;
  const beleg = searchParam(sp.beleg);
  const zahlung = searchParam(sp.zahlung);
  const source: ExpenseSource | null = beleg ? { kind: "RECEIPT", id: beleg } : zahlung ? { kind: "PAYMENT", id: zahlung } : null;
  const now = new Date();
  const [prefill, known] = source ? await Promise.all([prefillExpense(org.id, source, now), expenseForSource(org.id, source)]) : [null, null];

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="Regelmäßige Ausgabe" backHref="/buchhaltung/regelmaessig" backLabel="Regelmäßige Ausgaben" />
      {known ? (
        <p role="note" className="rounded-md bg-well px-4 py-3 text-sm">
          {known.linked ? "Gehört schon zu" : "Von diesem Lieferanten gibt es schon"} <AllowedLink href={`/buchhaltung/regelmaessig/${known.id}`} className="font-medium text-pen hover:underline">{known.name}</AllowedLink>.
        </p>
      ) : null}
      {known?.linked ? null : (
        <>
          {source && !prefill ? (
            <p role="note" className="rounded-md bg-seal-tint/12 px-4 py-3 text-sm">
              {source.kind === "RECEIPT" ? "Am Beleg fehlen noch Lieferant oder Betrag, oder er ist nicht in Euro." : "Zu dieser Zahlung fehlt der Empfänger."} Bitte hier von Hand eintragen.
            </p>
          ) : null}
          <Card>
            <ExpenseForm
              source={prefill?.source}
              costCenters={await costCenterOptions(org.id)}
              values={{ name: prefill?.name ?? "", interval: prefill?.interval ?? "MONTHLY", amountCents: prefill?.amountCents ?? null, nextDue: prefill?.nextDue ?? berlinDateKey(now), receiptExpected: true, cancelNote: null, remindOn: null }}
            />
          </Card>
        </>
      )}
    </div>
  );
}
