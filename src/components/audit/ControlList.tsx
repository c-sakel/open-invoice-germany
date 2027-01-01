import { AllowedLink } from "@/components/auth/AllowedLink";
import { TonePill } from "@/components/StatusBadge";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { headline, STATE_TEXT, subline } from "@/domain/audit/controls/state-text";
import { CONTROL_GROUPS, DETAIL_MAX, type ControlGroup, type ControlOverview, type ControlRow, type ControlState } from "@/domain/audit/controls/types";

/** Zeichen und Farbe je Stand; die Farbe allein sagt nie etwas, Zeichen und Wort stehen immer dabei. */
const MARK: Readonly<Record<ControlState, { sign: string; cls: string; tone: "ledger" | "seal" | "stamp" | "neutral" }>> = {
  OK: { sign: "✓", cls: "bg-ledger-tint/12 text-ledger", tone: "ledger" },
  HINT: { sign: "i", cls: "bg-seal-tint/12 text-seal", tone: "seal" },
  ACTION: { sign: "!", cls: "bg-stamp-tint/12 text-stamp", tone: "stamp" },
  UNKNOWN: { sign: "?", cls: "bg-well text-ink-muted", tone: "neutral" },
};

const overall = (o: ControlOverview): ControlState => (o.action > 0 ? "ACTION" : o.hint > 0 ? "HINT" : "OK");

/** Gesamtstand in einem Satz, darunter alles Offene (Rotes zuerst) mit direktem Weg zur Stelle, an der es sich erledigen laesst. */
export function ControlHeadline({ overview }: { overview: ControlOverview }) {
  const mark = MARK[overall(overview)];
  const open = [...overview.rows.filter((r) => r.state === "ACTION"), ...overview.rows.filter((r) => r.state === "HINT")];
  return (
    <Card>
      <div className="flex items-start gap-4" data-testid="gesamtstand" data-state={overall(overview)}>
        <span aria-hidden="true" className={`grid size-14 shrink-0 place-items-center rounded-full text-2xl font-bold ${mark.cls}`}>
          {mark.sign}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xl font-bold leading-snug tracking-tight">{headline(overview)}</p>
          <p className="mt-0.5 text-sm text-ink-soft">{subline({ ...overview, total: overview.rows.length })}</p>
          {open.length > 0 && (
            <ul className="mt-3 flex flex-col">
              {open.map((r) => (
                <li key={r.key} className="flex items-start gap-2 text-sm">
                  <span aria-hidden="true" className={`mt-1.5 grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold ${MARK[r.state].cls}`}>
                    {MARK[r.state].sign}
                  </span>
                  <AllowedLink href={r.href} className="inline-flex min-h-8 min-w-0 items-center py-1 font-medium text-pen hover:underline">
                    {r.text}
                  </AllowedLink>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

function Row({ row }: { row: ControlRow }) {
  const mark = MARK[row.state];
  const todo = row.state === "ACTION" || row.state === "HINT";
  return (
    <li id={`kontrolle-${row.key}`} data-testid={`kontrolle-${row.key}`} data-state={row.state} className="flex scroll-mt-24 items-start gap-3 py-3.5 first:pt-0 last:pb-0">
      <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-full font-bold ${mark.cls}`}>
        {mark.sign}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">
            <p className="font-semibold leading-snug">{row.title}</p>
            <p className={`mt-0.5 text-sm [overflow-wrap:anywhere] ${row.state === "ACTION" ? "text-stamp" : "text-ink-soft"}`}>{row.text}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TonePill tone={mark.tone}>{STATE_TEXT[row.state]}</TonePill>
            <AllowedLink hide href={row.href} aria-label={`${row.title}: ${todo ? row.action : "Ansehen"}`} className={buttonClass(todo ? "secondary" : "quiet", "sm")}>
              {todo ? row.action : "Ansehen"}
            </AllowedLink>
          </div>
        </div>
        {row.details && row.details.length > 0 && (
          <ul className="mt-2 rounded-[var(--radius-control)] bg-well px-3 py-1.5 text-sm">
            {row.details.map((d) => (
              <li key={d.text} className="[overflow-wrap:anywhere]">
                {d.href ? (
                  <AllowedLink href={d.href} className="inline-flex min-h-8 items-center text-pen hover:underline">
                    {d.text}
                  </AllowedLink>
                ) : (
                  <span className="inline-flex min-h-8 items-center">{d.text}</span>
                )}
              </li>
            ))}
            {row.details.length >= DETAIL_MAX && row.count > DETAIL_MAX && <li className="py-1 text-ink-muted">und weitere</li>}
          </ul>
        )}
        <details className="group mt-1 text-sm">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-ink-muted hover:text-ink [&::-webkit-details-marker]:hidden">
            Warum?
            <span aria-hidden="true" className="transition-transform group-open:rotate-90">
              ›
            </span>
          </summary>
          <p className="max-w-2xl pb-1 text-ink-soft">
            {row.why} <span className="whitespace-nowrap text-ink-muted">({row.rz})</span>
          </p>
        </details>
      </div>
    </li>
  );
}

/** Kontrollen nach Bereichen, je Bereich eine Karte. */
export function ControlGroups({ rows }: { rows: readonly ControlRow[] }) {
  return (
    <>
      {(Object.keys(CONTROL_GROUPS) as ControlGroup[]).map((group) => {
        const own = rows.filter((r) => r.group === group);
        if (own.length === 0) return null;
        return (
          <Card key={group} title={CONTROL_GROUPS[group]}>
            <ul className="divide-y divide-rule">
              {own.map((r) => (
                <Row key={r.key} row={r} />
              ))}
            </ul>
          </Card>
        );
      })}
    </>
  );
}
