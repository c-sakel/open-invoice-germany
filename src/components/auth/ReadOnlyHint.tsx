/** Kleiner Hinweis fuer Rollen, die nichts aendern duerfen. */
export function ReadOnlyHint() {
  return (
    <p role="note" className="mb-4 inline-block rounded-full bg-well px-3 py-1 text-xs font-medium text-ink-soft print:hidden">
      Nur ansehen: Du kannst alles lesen und herunterladen, aber nichts ändern.
    </p>
  );
}
