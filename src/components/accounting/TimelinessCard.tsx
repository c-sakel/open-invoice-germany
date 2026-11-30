import Link from "next/link";
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { Card } from "@/components/ui/Card";
import type { TimelinessGroup, TimelinessView } from "@/domain/accounting/timeliness";
import { TIMELINESS_NOTE, dayLabel } from "./accounting-ui";

function Oldest({ group }: { group: TimelinessGroup }) {
  const first = group.oldest[0];
  if (!first) return null;
  return (
    <span className="text-ink-muted">
      {` · ältester: ${dayLabel(berlinDateKey(first.date))}${first.amountCents === null ? "" : `, ${formatCents(first.amountCents)}`}`}
    </span>
  );
}

/** Zeitnähe-Hinweis (§ 146 Abs. 1 AO): ungebuchte Belege und liegengebliebene Buchungsaufgaben über der Frist. Ohne Befund oder bei ausgeschalteter Buchhaltung nichts. */
export function TimelinessCard({ view }: { view: TimelinessView }) {
  const docs = view.unbookedDocuments;
  const tasks = view.openTasks;
  const bank = view.openBankTransactions;
  const cash = view.cashNotCurrent;
  const negative = view.negativeCashDays;
  if (!view.enabled || (docs.count === 0 && tasks.count === 0 && bank.count === 0 && cash.length === 0 && negative.count === 0)) return null;
  return (
    <Card title="Zeitnähe">
      <ul className="space-y-1.5 text-sm">
        {docs.count > 0 && (
          <li>
            <Link href="/eingang" className="font-medium text-pen hover:underline">
              {`${docs.count} ${docs.count === 1 ? "Beleg" : "Belege"}`}
            </Link>
            <span>{` seit mehr als ${view.days} Tagen ungebucht`}</span>
            <Oldest group={docs} />
          </li>
        )}
        {tasks.count > 0 && (
          <li>
            <Link href="/buchhaltung/klaeren" className="font-medium text-pen hover:underline">
              {`${tasks.count} Buchungsaufgabe${tasks.count === 1 ? "" : "n"}`}
            </Link>
            <span>{` seit mehr als ${view.days} Tagen offen`}</span>
            <Oldest group={tasks} />
          </li>
        )}
        {bank.count > 0 && (
          <li>
            <Link href="/bankabgleich" className="font-medium text-pen hover:underline">
              {`${bank.count} ${bank.count === 1 ? "Bankumsatz" : "Bankumsätze"}`}
            </Link>
            <span>{` seit mehr als ${view.bankDays} Tagen nicht zugeordnet`}</span>
            <Oldest group={bank} />
          </li>
        )}
        {cash.map((c) => (
          <li key={c.cashBookId}>
            <Link href={`/buchhaltung/kasse/${c.cashBookId}`} className="font-medium text-pen hover:underline">
              {c.name}
            </Link>
            <span>{`: letzter Eintrag am ${dayLabel(c.lastEntryDate)}, vor ${c.ageDays} Tagen`}</span>
          </li>
        ))}
        {negative.books.map((b) => (
          <li key={`neg-${b.cashBookId}`}>
            <Link href={`/buchhaltung/kasse/${b.cashBookId}`} className="font-medium text-stamp hover:underline">
              {b.name}
            </Link>
            <span>{`: Tagesendbestand negativ am ${b.days.map(dayLabel).join(", ")}`}</span>
          </li>
        ))}
        {negative.count > negative.books.reduce((n, b) => n + b.days.length, 0) && <li className="text-ink-muted">{`Insgesamt ${negative.count} Tage mit negativem Tagesendbestand.`}</li>}
      </ul>
      <p className="mt-2 text-xs text-ink-muted">{TIMELINESS_NOTE}</p>
    </Card>
  );
}
