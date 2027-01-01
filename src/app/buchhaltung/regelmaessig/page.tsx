import { AllowedLink } from "@/components/auth/AllowedLink";
import { ReminderDoneButton, DismissButton } from "@/components/expense/ExpenseButtons";
import { STATE_TEXT, statusText } from "@/components/expense/expense-ui";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { expenseTodos, listExpenses, type ExpenseView } from "@/domain/expense/overview";
import { suggestExpenses } from "@/domain/expense/suggest";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { EXPENSE_INTERVAL_LABELS } from "@/schemas/expense";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/regelmaessig";
const LINK = "font-medium text-pen hover:underline [overflow-wrap:anywhere]";
const ROW = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm";

export default async function RegelmaessigPage() {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const [all, suggestions] = await Promise.all([listExpenses(org.id), suggestExpenses(org.id)]);
  const { missing, reminders } = expenseTodos(all);
  const running = all.filter((e) => e.status !== "ENDED").sort((a, b) => (a.nextDue ?? "9999").localeCompare(b.nextDue ?? "9999"));
  const ended = all.filter((e) => e.status === "ENDED");
  const list = (rows: ExpenseView[]) => (
    <ul className="divide-y divide-rule">
      {rows.map((e) => (
        <li key={e.id}>
          <AllowedLink href={`${BASE}/${e.id}`} className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm hover:bg-well">
            <span className="min-w-0">
              <span className="block font-medium text-ink [overflow-wrap:anywhere]">{e.name}</span>
              <span className="text-ink-muted">{EXPENSE_INTERVAL_LABELS[e.interval]} · {statusText(e)}</span>
            </span>
            <span className="tabular shrink-0 font-medium">{formatCents(e.amountCents)}</span>
          </AllowedLink>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Regelmäßige Ausgaben" subtitle="Du siehst, was als Nächstes kommt und ob ein Beleg oder eine Zahlung fehlt." actions={<AllowedLink hide href={`${BASE}/neu`} className={buttonClass(all.length === 0 && suggestions.length > 0 ? "secondary" : "primary")}>Neue Ausgabe</AllowedLink>} />
      {missing.length + reminders.length > 0 ? (
        <Card title="Bitte prüfen">
          <ul className="divide-y divide-rule">
            {missing.map(({ expense, occurrence }) => (
              <li key={`${expense.id}|${occurrence.due}`} className={ROW}>
                <span className="min-w-0">
                  <AllowedLink href={`${BASE}/${expense.id}`} className={LINK}>{expense.name}</AllowedLink>
                  <span className="block text-ink-muted">Termin {formatIsoDayDe(occurrence.due)}</span>
                </span>
                <span className="font-medium text-stamp">{STATE_TEXT[occurrence.state]}</span>
              </li>
            ))}
            {reminders.map((e) => (
              <li key={`r-${e.id}`} className={ROW}>
                <span className="min-w-0">
                  <AllowedLink href={`${BASE}/${e.id}`} className={LINK}>{e.name}: Kündigungsfrist prüfen</AllowedLink>
                  {e.cancelNote ? <span className="block text-ink-muted [overflow-wrap:anywhere]">{e.cancelNote}</span> : null}
                </span>
                <ReminderDoneButton id={e.id} name={e.name} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {suggestions.length > 0 ? (
        <Card title="Kommt das regelmäßig?">
          <ul className="divide-y divide-rule">
            {suggestions.map((s) => (
              <li key={s.source.id} className={ROW}>
                <span className="min-w-0">
                  <span className="block font-medium text-ink [overflow-wrap:anywhere]">{s.name}</span>
                  <span className="text-ink-muted">{EXPENSE_INTERVAL_LABELS[s.interval]}, zuletzt {formatCents(s.amountCents)}, {s.count}-mal gefunden</span>
                </span>
                <span className="flex items-start gap-2">
                  <DismissButton source={s.source} name={s.name} />
                  <AllowedLink hide href={`${BASE}/neu?${s.source.kind === "RECEIPT" ? "beleg" : "zahlung"}=${s.source.id}`} className={buttonClass("secondary", "sm")} aria-label={`${s.name} übernehmen`}>
                    Übernehmen
                  </AllowedLink>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {running.length > 0 ? <Card>{list(running)}</Card> : suggestions.length === 0 ? <EmptyState text="Noch keine regelmäßige Ausgabe. Du kannst sie hier, an einem Beleg oder an einer Zahlung anlegen." /> : null}
      {ended.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-ink-soft">Beendet ({ended.length})</summary>
          <div className="mt-3"><Card>{list(ended)}</Card></div>
        </details>
      ) : null}
    </div>
  );
}
