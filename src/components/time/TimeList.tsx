"use client";

/** Zeiten nach Tagen; offene lassen sich ändern und löschen. */
import Link from "next/link";
import { deleteTimeAction } from "@/app/actions/time";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ProjectDot } from "@/components/project/ProjectDot";
import { Button } from "@/components/ui/Button";
import { durationLabel } from "@/domain/time/calc";
import type { NamedTimeRow, TimeState } from "@/domain/time/entries";
import { germanDay } from "@/domain/travel/calc";
import { formatCents } from "@/lib/money";
import { useTimes } from "./TimesProvider";

const STATE: Record<TimeState, { text: string; tone: string }> = {
  OPEN: { text: "Offen", tone: "text-seal" },
  NOT_BILLABLE: { text: "Wird nicht berechnet", tone: "text-ink-muted" },
  DRAFT: { text: "Entwurf", tone: "text-pen" },
  BILLED: { text: "Berechnet", tone: "text-ledger" },
  CANCELLED: { text: "Rechnung storniert", tone: "text-stamp" },
};
const dayName = new Intl.DateTimeFormat("de-DE", { weekday: "long", timeZone: "UTC" });

function days(rows: readonly NamedTimeRow[]): { day: string; rows: NamedTimeRow[] }[] {
  const out: { day: string; rows: NamedTimeRow[] }[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last?.day === r.day) last.rows.push(r);
    else out.push({ day: r.day, rows: [r] });
  }
  return out;
}

export function TimeList({ rows, hideProject = false, people }: { rows: NamedTimeRow[]; /** Auf der Projektseite steht das Projekt schon oben. */ hideProject?: boolean; /** Person nennen, wenn mehrere erfassen. */ people: boolean }) {
  const { edit, ask, run, pending } = useTimes();
  const mayEdit = useMayEdit();
  return (
    <div className="space-y-4">
      {days(rows).map((d) => (
        <section key={d.day} aria-label={germanDay(d.day)}>
          <h3 className="flex items-baseline justify-between gap-3 border-b border-rule pb-1 text-[0.8125rem] font-semibold text-ink-soft">
            <span>
              {dayName.format(new Date(`${d.day}T00:00:00.000Z`))}, {germanDay(d.day)}
            </span>
            <span className="tabular-nums">{durationLabel(d.rows.reduce((s, r) => s + r.minutes, 0))}</span>
          </h3>
          <ul className="divide-y divide-rule text-sm">
            {d.rows.map((r) => {
              const editable = mayEdit && (r.state === "OPEN" || r.state === "NOT_BILLABLE");
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="font-medium break-words text-ink">{r.activity}</p>
                    <p className="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-ink-muted">
                      {!hideProject && r.projectId && (
                        <Link href={`/projekte/${r.projectId}`} className="inline-flex items-center gap-1.5 text-ink-soft hover:underline">
                          <ProjectDot color={r.projectColor ?? "gray"} className="h-2 w-2" />
                          {r.projectName}
                        </Link>
                      )}
                      {!hideProject && r.projectId && <span>·</span>}
                      <span>{r.customerName}</span>
                      {r.startTime && <span className="tabular-nums">· {r.startTime} bis {r.endTime}</span>}
                      {people && <span>· {r.personName}</span>}
                    </p>
                  </div>
                  <span className={`text-[0.8125rem] font-medium ${STATE[r.state].tone}`}>
                    {r.invoiceId ? (
                      <Link href={`/rechnungen/${r.invoiceId}`} className="hover:underline">
                        {STATE[r.state].text}
                        {r.invoiceNumber ? ` ${r.invoiceNumber}` : ""}
                      </Link>
                    ) : (
                      STATE[r.state].text
                    )}
                  </span>
                  <span className="w-28 text-right tabular-nums">
                    <span className="block font-semibold text-ink">{durationLabel(r.minutes)}</span>
                    {r.billable && <span className="block text-[0.8125rem] text-ink-muted">{formatCents(r.amountCents)}</span>}
                  </span>
                  {editable && (
                    <span className="-mr-2 flex max-sm:-ml-3 max-sm:w-full">
                      <Button variant="quiet" size="sm" disabled={pending} onClick={() => edit(r)} aria-label={`${r.activity} ändern`}>
                        Ändern
                      </Button>
                      <Button variant="danger-quiet" size="sm" disabled={pending} aria-label={`${r.activity} löschen`} onClick={() => ask(`„${r.activity}“ vom ${germanDay(r.day)} löschen?`, "Löschen", () => run(() => deleteTimeAction(r.id)))}>
                        Löschen
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
