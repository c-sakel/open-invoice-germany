import { AllowedLink } from "@/components/auth/AllowedLink";
import type { ChangeFact, ChangeLine } from "@/domain/changelog-view/describe";
import { clockTextDe } from "@/domain/changelog-view/fields";
import type { ChangeLogView } from "@/domain/changelog-view/list";
import { berlinDateKey } from "@/lib/berlin-time";

const dayHead = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** So viele Angaben stehen offen da; der Rest klappt auf. */
const OPEN_LINES = 6;

const wrap = "min-w-0 whitespace-pre-line [overflow-wrap:anywhere]";

function Facts({ facts }: { facts: readonly ChangeFact[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[13rem_minmax(0,1fr)]">
      {facts.map((f, i) => (
        <div key={i} className="contents">
          <dt className="text-ink-muted max-sm:mt-1">{f.label}</dt>
          <dd className={wrap}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Changes({ changes }: { changes: readonly ChangeLine[] }) {
  return (
    <dl className="space-y-2 text-sm sm:space-y-1">
      {changes.map((c, i) => (
        <div key={i} className="grid gap-x-4 sm:grid-cols-[13rem_minmax(0,1fr)_minmax(0,1fr)]">
          <dt className="text-ink-muted">{c.label}</dt>
          {c.hidden ? (
            <dd className="sm:col-span-2">geändert. Der Inhalt wird hier nicht gespeichert.</dd>
          ) : (
            <>
              <dd className={`${wrap} text-ink-soft`}><span className="text-ink-muted">Vorher: </span>{c.from}</dd>
              <dd className={`${wrap} font-medium`}><span className="font-normal text-ink-muted">Nachher: </span>{c.to}</dd>
            </>
          )}
        </div>
      ))}
    </dl>
  );
}

function More({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="group/more text-sm">
      <summary className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-ink-muted hover:text-ink">
        <span aria-hidden="true" className="transition-transform group-open/more:rotate-90">›</span>
        {summary}
      </summary>
      <div className="pb-2 pt-1">{children}</div>
    </details>
  );
}

/** Neu Angelegtes hat kein „vorher“, Gelöschtes kein „nachher“: dort genügt eine Spalte, und leere Angaben entfallen. */
function oneSided(e: ChangeLogView): ChangeFact[] | null {
  if (e.changes.length === 0 || e.changes.some((c) => c.hidden === false && c.from !== "leer" && c.to !== "leer")) return null;
  const side = e.action === "CREATE" ? "to" : e.action === "DELETE" ? "from" : null;
  if (side === null) return null;
  return e.changes.filter((c) => !c.hidden && c[side] !== "leer").map((c) => ({ label: c.label, value: c[side] }));
}

function Details({ e }: { e: ChangeLogView }) {
  const single = oneSided(e);
  const facts = single ? [...single, ...e.facts] : e.facts;
  const changes = single ? [] : e.changes;
  const [openChanges, restChanges] = [changes.slice(0, OPEN_LINES), changes.slice(OPEN_LINES)];
  const [openFacts, restFacts] = [facts.slice(0, OPEN_LINES), facts.slice(OPEN_LINES)];
  const rest = restChanges.length + restFacts.length;
  return (
    <>
      {openChanges.length > 0 && <Changes changes={openChanges} />}
      {openFacts.length > 0 && <Facts facts={openFacts} />}
      {rest > 0 && (
        <More summary={rest === 1 ? "1 weitere Angabe" : `${rest} weitere Angaben`}>
          {restChanges.length > 0 && <Changes changes={restChanges} />}
          {restFacts.length > 0 && <Facts facts={restFacts} />}
        </More>
      )}
    </>
  );
}

function Technical({ e }: { e: ChangeLogView }) {
  const rows: [string, string][] = [["Eintrag", String(e.id)], ["Art", `${e.entity} ${e.action}`], ["Kennung", e.entityId], ["Gespeichert von", e.actor], ["Zeit (UTC)", e.at.toISOString()], ["Prüfwert", e.hash], ["Prüfwert davor", e.prevHash || "erster Eintrag"]];
  return (
    <More summary="Technische Ansicht">
      <div className="space-y-2 rounded-md bg-well p-3">
        <dl className="grid gap-x-4 gap-y-1 text-[0.8125rem] sm:grid-cols-[9rem_minmax(0,1fr)]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-muted">{k}</dt>
              <dd className="font-mono [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{JSON.stringify(e.diff, null, 2)}</pre>
      </div>
    </More>
  );
}

/** Einträge des Änderungsprotokolls, nach Tagen getrennt: wer, wann, was, vorher, nachher. Server-Komponente, nur lesend. */
export function ChangeLogList({ rows }: { rows: readonly ChangeLogView[] }) {
  const days = new Map<string, ChangeLogView[]>();
  for (const r of rows) {
    const key = berlinDateKey(r.at);
    days.set(key, [...(days.get(key) ?? []), r]);
  }
  return (
    <div className="space-y-6">
      {[...days].map(([key, entries]) => (
        <section key={key} aria-label={dayHead.format(entries[0]!.at)}>
          <h3 className="border-b border-rule pb-1.5 text-sm font-semibold text-ink-soft">{dayHead.format(entries[0]!.at)}</h3>
          <ul className="divide-y divide-rule">
            {entries.map((e) => (
              <li key={e.id} className="space-y-1.5 py-3.5" data-testid="aenderung">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                  <p className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">
                    {e.what}
                    {e.target && e.href && (
                      <>
                        {" "}
                        <AllowedLink href={e.href} prefetch={false} className="text-pen underline underline-offset-2">{e.target}</AllowedLink>
                      </>
                    )}
                    {e.target && !e.href && ` „${e.target}“`}
                    {!e.target && e.href && (
                      <>
                        {" "}
                        <AllowedLink href={e.href} prefetch={false} hide className="text-sm font-normal text-pen underline underline-offset-2">Öffnen</AllowedLink>
                      </>
                    )}
                    <span className="font-normal text-ink-soft">{`: ${e.did}`}</span>
                  </p>
                  <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{`${clockTextDe(e.at)}, ${e.who}`}</p>
                </div>
                <Details e={e} />
                <Technical e={e} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
