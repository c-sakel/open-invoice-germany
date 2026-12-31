"use client";

/**
 * Zugeklappter Abschnitt des Beleg-Editors: Der Titel nennt den gewaehlten Wert ("Zahlungsart: Überweisung"), damit
 * niemand zum Nachsehen aufklappen muss. Er oeffnet sich von selbst, wenn der Wert vom Ueblichen abweicht oder nach dem
 * Speichern eine Meldung zu ihm gehoert; von Hand laesst er sich jederzeit auf- und zuklappen. Der Inhalt bleibt auch
 * zugeklappt im Dokument, Eingaben gehen beim Zuklappen also nicht verloren.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import type { DraftProblem, DraftState } from "@/lib/editor/draft";
import { sectionInfo, type EditorSectionId, type SectionContext } from "@/lib/editor/sections";

interface EditorSectionsValue {
  context: SectionContext;
  /** Offene Meldungen seit dem letzten Speicherversuch. */
  problems: readonly DraftProblem[];
  /** Zaehlt die Speicherversuche: jeder Versuch oeffnet Abschnitte mit Meldung erneut. */
  attempt: number;
}

const EMPTY: EditorSectionsValue = {
  context: { currency: "EUR", defaultCurrency: "EUR", symbol: "€", defaultTaxScheme: "REGULAR" },
  problems: [],
  attempt: 0,
};

export const EditorSectionsContext = createContext<EditorSectionsValue>(EMPTY);

/** Meldungen zu einer Stelle des Editors (Abschnitt, Kunde oder Positionen). */
export function useProblemsOf(where: DraftProblem["where"]): string[] {
  return useContext(EditorSectionsContext)
    .problems.filter((p) => p.where === where)
    .map((p) => p.text);
}

export function ProblemList({ texts }: { texts: readonly string[] }) {
  if (texts.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-sm text-stamp">
      {[...new Set(texts)].map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

export function EditorSection({ id, draft, children }: { id: EditorSectionId; draft: DraftState; children: ReactNode }) {
  const { context, attempt } = useContext(EditorSectionsContext);
  const problems = useProblemsOf(id);
  const info = sectionInfo(id, draft, context);
  const [open, setOpen] = useState(info.changed);
  // Zustand waehrend des Renderns nachziehen: nur der Wechsel oeffnet, danach entscheidet wieder der Nutzer.
  const [seen, setSeen] = useState({ changed: info.changed, attempt: 0 });
  const attention = problems.length > 0 ? attempt : seen.attempt;
  if (info.changed !== seen.changed || attention !== seen.attempt) {
    setSeen({ changed: info.changed, attempt: attention });
    if (info.changed || attention !== seen.attempt) setOpen(true);
  }

  return (
    <details data-section={id} open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group/section border-t border-rule first:border-t-0">
      <summary className="flex min-h-11 cursor-pointer select-none list-none items-center gap-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-medium text-ink">
            {info.title}
            <span className="sr-only">: </span>
          </span>
          <span className={`min-w-0 max-w-full truncate ${problems.length > 0 ? "font-medium text-stamp" : "text-ink-muted"} ${id === "adjustments" && info.changed ? "tabular" : ""}`}>
            {problems.length > 0 ? "Bitte prüfen" : info.value}
          </span>
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open/section:rotate-180">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="@container space-y-4 pb-4 pt-1">
        <ProblemList texts={problems} />
        {children}
      </div>
    </details>
  );
}

/** Raster fuer Felder in einem Abschnitt: richtet sich nach der Breite des Formulars, nicht des Fensters. */
export const sectionGridCls = "grid grid-cols-1 gap-4 @md:grid-cols-2 @3xl:grid-cols-3";
