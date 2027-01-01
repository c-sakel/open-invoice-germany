import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound } from "next/navigation";
import { ReminderDoneButton, SkipButton, StatusButtons } from "@/components/expense/ExpenseButtons";
import { ExpenseForm } from "@/components/expense/ExpenseForm";
import { STATE_TEXT, statusText } from "@/components/expense/expense-ui";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { listExpenses, MISSING_STATES } from "@/domain/expense/overview";
import { berlinDateKey } from "@/lib/berlin-time";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { EXPENSE_INTERVAL_LABELS } from "@/schemas/expense";
import { costCenterOptions } from "@/domain/cost-center/manage";

export const dynamic = "force-dynamic";

const LINK = "font-medium text-pen hover:underline";

export default async function RegelmaessigeAusgabePage({ params }: { params: Promise<{ id: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const { id } = await params;
  const e = (await listExpenses(org.id)).find((x) => x.id === id);
  if (!e || e.status === "DISMISSED") notFound();
  const occurrences = [...e.occurrences].reverse();

  return (
    <div className="space-y-6">
      <PageHeader title={e.name} subtitle={`${formatCents(e.amountCents)} ${EXPENSE_INTERVAL_LABELS[e.interval]}, ${statusText(e)}`} backHref="/buchhaltung/regelmaessig" backLabel="Regelmäßige Ausgaben" actions={<StatusButtons id={e.id} status={e.status} />} />
      {e.reminderDue ? (
        <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-seal-tint/12 px-4 py-3 text-sm">
          <p className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">Kündigungsfrist prüfen.</span> {e.cancelNote}</p>
          <ReminderDoneButton id={e.id} name={e.name} />
        </div>
      ) : null}
      <Card title="Termine">
        {occurrences.length === 0 ? (
          <p className="text-sm text-ink-soft">{e.nextDue ? `Der erste Termin ist am ${formatIsoDayDe(e.nextDue)}.` : "Noch keine Termine."}</p>
        ) : (
          <ul className="divide-y divide-rule">
            {occurrences.map((o) => (
              <li key={o.due} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{formatIsoDayDe(o.due)}</p>
                  <p className="flex flex-wrap gap-x-3 text-ink-soft">
                    {o.receipt ? <AllowedLink href={`/eingang/${o.receipt.id}`} className={LINK}>Beleg {o.receipt.number ?? ""} über {formatCents(o.receipt.cents)}</AllowedLink> : null}
                    {o.payment ? <span>Zahlung am {formatIsoDayDe(o.payment.day)}: {formatCents(o.payment.cents)}</span> : null}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={MISSING_STATES.has(o.state) ? "font-medium text-stamp" : o.state === "DONE" ? "text-ledger" : "text-ink-muted"}>{STATE_TEXT[o.state]}</span>
                  {e.status === "ACTIVE" && o.state !== "DONE" ? <SkipButton id={e.id} due={o.due} dueText={formatIsoDayDe(o.due)} skipped={o.state === "SKIPPED"} /> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {e.status !== "ACTIVE" ? null : (
        <Card title="Angaben ändern">
          <ExpenseForm id={e.id} costCenters={await costCenterOptions(org.id, e.costCenterId)} values={{ costCenterId: e.costCenterId, name: e.name, interval: e.interval, amountCents: e.amountCents, nextDue: e.nextDue ?? berlinDateKey(new Date()), receiptExpected: e.receiptExpected, cancelNote: e.cancelNote, remindOn: e.remindOn }} />
        </Card>
      )}
    </div>
  );
}
