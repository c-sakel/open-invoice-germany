import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import type { ReportNote } from "@/domain/accounting/report/bwa/notes";

/** Was in BWA und GuV noch fehlen kann: zuerst, was sich erledigen lässt, dann die festen Hinweise zum Aufklappen. */
export function ResultNotes({ notes, partialWarning }: { notes: readonly ReportNote[]; partialWarning: string | null }) {
  const todo = notes.filter((n) => n.href !== null || n.key === "running" || n.key === "unassigned");
  const fixed = notes.filter((n) => !todo.includes(n));
  return (
    <div className="space-y-2 text-sm">
      {partialWarning === null ? null : <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] border border-stamp px-4 py-3 font-semibold text-stamp">{partialWarning}</p>}
      {todo.length === 0 ? null : (
        <ul className="max-w-3xl space-y-1.5">
          {todo.map((n) => (
            <li key={n.key} data-note={n.key} className="rounded-[var(--radius-card)] bg-well px-4 py-2.5 text-ink-soft">
              {n.text}
              {n.href !== null && n.action !== null ? (
                <IfAllowed href={n.href}>
                  {" "}
                  <AllowedLink href={n.href} className="-my-1 inline-flex min-h-8 items-center font-medium text-pen hover:underline">{n.action}</AllowedLink>
                </IfAllowed>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {fixed.length === 0 ? null : (
        <details className="max-w-3xl">
          <summary className="inline-flex min-h-9 cursor-pointer items-center font-medium text-pen hover:underline">Die Zahlen sind vorläufig. Was heißt das?</summary>
          <ul className="list-disc space-y-1 pb-1 pl-5 text-ink-soft">
            {fixed.map((n) => <li key={n.key} data-note={n.key}>{n.text}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
