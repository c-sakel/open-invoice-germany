"use client";

/** Offene Zeiten eines Kunden oder Projekts: zusammenfassen wählen, Vorschau sehen, Rechnungsentwurf anlegen. */
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { billTimesAction, type TimeBillResponse } from "@/app/actions/time";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { inputCls } from "@/components/forms/fields";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { clockDuration, durationLabel } from "@/domain/time/calc";
import type { NamedTimeRow } from "@/domain/time/entries";
import { billLines, GROUPING_LABEL } from "@/domain/time/lines";
import { formatCents } from "@/lib/money";
import { TIME_GROUPINGS, type TimeGrouping } from "@/schemas/time";
import { TimeList } from "./TimeList";
import { useTimes } from "./TimesProvider";

/** Mehr Vorschauzeilen stehen nur als Zahl da. */
const PREVIEW = 6;

export function BillCard({ rows: all, title, projectId, people }: { /** Offene Zeiten genau eines Kunden, nach Tag sortiert. */ rows: NamedTimeRow[]; title: string; /** Nur dieses Projekt (Projektseite). */ projectId?: string; people: boolean }) {
  const { run, pending } = useTimes();
  const mayEdit = useMayEdit("PROJEKTE", "RECHNUNGEN");
  const router = useRouter();
  const [grouping, setGrouping] = useState<TimeGrouping>("ACTIVITY");
  const [report, setReport] = useState(false);
  const [only, setOnly] = useState("");
  const [showTimes, setShowTimes] = useState(false);
  const selectId = useId();
  const projects = projectId === undefined ? [...new Map(all.filter((r) => r.projectId !== null).map((r) => [r.projectId!, r.projectName!]))] : [];
  const mixed = projects.length > 1 || (projects.length === 1 && all.some((r) => r.projectId === null));
  const chosen = projects.some(([id]) => id === only) ? only : "";
  const rows = chosen === "" ? all : all.filter((r) => r.projectId === chosen);
  const lines = billLines(rows, grouping);
  const total = lines.reduce((s, l) => s + l.cents, 0);
  const minutes = rows.reduce((s, r) => s + r.minutes, 0);
  const customerId = all[0]!.customerId;
  const project = projectId ?? (chosen || undefined);

  const bill = () =>
    run(
      () => billTimesAction({ customerId, grouping, attachReport: report, ...(project === undefined ? {} : { projectId: project }) }),
      (res: TimeBillResponse) => {
        if (res.ok && res.invoiceId) router.push(`/rechnungen/${res.invoiceId}/bearbeiten`);
      },
    );

  return (
    <Card title={title} action={<span className="shrink-0 text-sm font-medium text-ink-soft tabular-nums">{durationLabel(minutes)}</span>}>
      <div className="space-y-4">
        {mixed && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor={selectId} className="font-medium text-ink-soft">
              Projekt
            </label>
            <select id={selectId} className={`${inputCls} max-w-full min-w-0`} value={chosen} onChange={(e) => setOnly(e.target.value)}>
              <option value="">Alle Zeiten des Kunden</option>
              {projects.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}
        {mayEdit && (
          <div role="group" aria-label="Positionen auf der Rechnung" className="flex flex-wrap gap-2">
            {TIME_GROUPINGS.map((g) => (
              <button key={g} type="button" aria-pressed={g === grouping} onClick={() => setGrouping(g)} className={chipClass(g === grouping)}>
                {GROUPING_LABEL[g]}
              </button>
            ))}
          </div>
        )}
        <div className="rounded-[var(--radius-card)] bg-well px-4 py-1 text-sm">
          <p className="sr-only">So steht es auf der Rechnung:</p>
          <ul className="divide-y divide-rule">
            {lines.slice(0, PREVIEW).map((l, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3 py-2">
                <span className="min-w-0 flex-1 break-words text-ink">{l.description}</span>
                <span className="shrink-0 text-right text-ink-soft tabular-nums">
                  {clockDuration(l.minutes)} <span className="max-sm:hidden">× {formatCents(l.rateCents)}</span>
                </span>
                <span className="w-24 shrink-0 text-right font-medium text-ink tabular-nums">{formatCents(l.cents)}</span>
              </li>
            ))}
            {lines.length > PREVIEW && <li className="py-2 text-ink-muted">und {lines.length - PREVIEW} weitere Positionen</li>}
          </ul>
        </div>
        {mayEdit && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex min-h-10 items-center gap-2 text-sm font-medium text-ink">
              <input type="checkbox" className="h-5 w-5" checked={report} onChange={(e) => setReport(e.target.checked)} />
              Stundennachweis (PDF) anhängen
            </label>
            <Button variant="primary" disabled={pending} className="min-h-12 w-full text-base sm:w-auto sm:px-6" onClick={bill}>
              {pending ? "Legt an…" : `Rechnung schreiben: ${formatCents(total)}`}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap gap-1 border-t border-rule pt-2">
          <Button variant="quiet" size="sm" aria-expanded={showTimes} onClick={() => setShowTimes((v) => !v)}>
            {showTimes ? "Zeiten ausblenden" : `${rows.length === 1 ? "1 Zeit" : `${rows.length} Zeiten`} ansehen`}
          </Button>
          <a href={`/zeiten/nachweis?kunde=${customerId}&status=open${project === undefined ? "" : `&projekt=${project}`}`} className={buttonClass("quiet", "sm")}>
            Stundennachweis (PDF)
          </a>
        </div>
        {showTimes && <TimeList rows={rows} people={people} hideProject={projectId !== undefined} hideCustomer />}
      </div>
    </Card>
  );
}

