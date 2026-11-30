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
  if (!view.enabled || (view.unbookedDocuments.count === 0 && view.openTasks.count === 0)) return null;
  const docs = view.unbookedDocuments;
  const tasks = view.openTasks;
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
      </ul>
      <p className="mt-2 text-xs text-ink-muted">{TIMELINESS_NOTE}</p>
    </Card>
  );
}
