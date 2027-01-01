import Link from "next/link";
import { LIST_SEARCH_MAX } from "@/schemas/list-search";

/**
 * Suchfeld ueber einer Liste (Kunden, Produkte, Mahnwesen …): GET-Formular, die Seite filtert serverseitig ueber `q`.
 * `keep` haelt die uebrigen Filter; die Seitenzahl gehoert nicht hinein (eine neue Suche beginnt auf Seite 1).
 */
export function ListSearch({
  basePath,
  q,
  placeholder,
  keep = {},
}: {
  basePath: string;
  q: string;
  placeholder: string;
  keep?: Record<string, string | undefined>;
}) {
  const kept = Object.entries(keep).filter((e): e is [string, string] => Boolean(e[1]));
  const reset = new URLSearchParams(kept).toString();
  return (
    <form method="get" action={basePath} role="search" className="flex flex-wrap items-center gap-2">
      {kept.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input
        // Ohne `key` behielte das Feld nach "Suche zuruecksetzen" den alten Text (gleiche Seite, anderes `defaultValue`).
        key={q}
        type="search"
        name="q"
        defaultValue={q}
        maxLength={LIST_SEARCH_MAX}
        aria-label="Suche"
        placeholder={placeholder}
        className="w-full max-w-sm min-w-0 flex-1 rounded-md border border-rule-strong px-3 py-2 text-sm focus:border-pen sm:w-80 sm:flex-none"
      />
      <button type="submit" className="rounded-md bg-sheet shadow-card ring-1 ring-inset ring-rule px-4 py-2 text-sm font-medium text-ink-soft hover:bg-paper">
        Suchen
      </button>
      {q && (
        <Link href={reset ? `${basePath}?${reset}` : basePath} className="text-sm text-ink-muted hover:text-ink">
          Suche zurücksetzen
        </Link>
      )}
    </form>
  );
}
