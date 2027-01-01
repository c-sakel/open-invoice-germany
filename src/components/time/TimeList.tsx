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
  NOT_BILLABLE: { text: "Ohne Berechnung", tone: "text-ink-muted" },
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

export function TimeList({ rows, hideProject = false, hideCustomer = false, people }: { rows: NamedTimeRow[]; /** Auf der Projektseite steht das Projekt schon oben. */ hideProject?: boolean; /** Alle Zeiten sind für denselben, oben genannten Kunden. */ hideCustomer?: boolean; /** Person nennen, wenn mehrere erfassen. */ people: boolean }) {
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
                <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto_7rem_auto]">
                  <div className="min-w-0">
                    <p className="font-medium break-words text-ink">{r.activity}</p>
                    <p className="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-ink-muted">
                      {!hideProject && r.projectId && (
                        <Link href={`/projekte/${r.projectId}`} className="inline-flex items-center gap-1.5 text-ink-soft hover:underline">
                          <ProjectDot color={r.projectColor ?? "gray"} className="h-2 w-2" />
                          {r.projectName}
                        </Link>
                      )}
                      <span>{[...(hideCustomer ? [] : [r.customerName]), ...(r.startTime ? [`${r.startTime} bis ${r.endTime}`] : []), ...(people ? [r.personName] : [])].join(" · ")}</span>
                    </p>
                  </div>
                  <span className="self-start text-right tabular-nums sm:order-3 sm:self-auto">
                    <span className="block font-semibold text-ink">{durationLabel(r.minutes)}</span>
                    {r.billable && <span className="block text-[0.8125rem] text-ink-muted">{formatCents(r.amountCents)}</span>}
                  </span>
                  <span className={`text-[0.8125rem] font-medium sm:order-2 ${STATE[r.state].tone}`}>
                    {r.invoiceId ? (
                      <Link href={`/rechnungen/${r.invoiceId}`} className="hover:underline">
                        {STATE[r.state].text}
                        {r.invoiceNumber ? ` ${r.invoiceNumber}` : ""}
                      </Link>
                    ) : (
                      STATE[r.state].text
                    )}
                  </span>
                  {/* Auch ohne Knöpfe bleibt die Spalte stehen, damit Zahlen untereinander stehen. */}
                  <span className="-mr-2 flex justify-end sm:order-4 sm:min-w-36">
                    {editable && (
                      <>
                        <Button variant="quiet" size="sm" disabled={pending} onClick={() => edit(r)} aria-label={`${r.activity} ändern`}>
                          Ändern
                        </Button>
                        <Button variant="danger-quiet" size="sm" disabled={pending} aria-label={`${r.activity} löschen`} onClick={() => ask(`„${r.activity}“ vom ${germanDay(r.day)} löschen?`, "Löschen", () => run(() => deleteTimeAction(r.id)))}>
                          Löschen
                        </Button>
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
