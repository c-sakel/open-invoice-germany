"use client";

import { Suspense, use } from "react";
import type { CategorySuggestions } from "./incoming-list-core";

/** Marke „Vorschlag“: erkannt oder gelernt, noch nicht uebernommen. */
export function SuggestedChip() {
  return <span className="ml-1.5 inline-block rounded bg-pen/10 px-1.5 py-0.5 align-middle text-xs font-medium text-ink-soft">Vorschlag</span>;
}

function Suggested({ id, suggestions, none }: { id: string; suggestions: Promise<CategorySuggestions>; none?: string }) {
  const s = use(suggestions)[id];
  return s ? (
    <p className="text-ink-soft [overflow-wrap:anywhere]">
      {s.name}
      <SuggestedChip />
    </p>
  ) : none ? (
    <span className="text-ink-muted">{none}</span>
  ) : null;
}

/** Kategorievorschlag einer Zeile; er kommt nach der Liste an und haelt sie nicht auf. */
export function RowCategorySuggestion(props: { id: string; suggestions: Promise<CategorySuggestions>; /** Text, wenn es keinen Vorschlag gibt. */ none?: string }) {
  return (
    <Suspense fallback={null}>
      <Suggested {...props} />
    </Suspense>
  );
}
