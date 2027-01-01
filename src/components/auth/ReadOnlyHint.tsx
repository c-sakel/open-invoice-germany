"use client";

import { useMayEdit } from "./RoleProvider";

/** Kleiner Hinweis auf Seiten, in deren Bereich das Konto nichts aendern darf. */
export function ReadOnlyHint() {
  if (useMayEdit()) return null;
  return (
    <p role="note" className="mb-4 inline-block rounded-full bg-well px-3 py-1 text-xs font-medium text-ink-soft print:hidden">
      Nur ansehen: Du kannst hier lesen und herunterladen, aber nichts ändern.
    </p>
  );
}
