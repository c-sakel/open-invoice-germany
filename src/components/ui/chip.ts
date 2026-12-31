/** Runder Filterknopf ueber Listen (Status, Reiter); gewaehlt = gefuellt. */
export function chipClass(active: boolean): string {
  return `inline-flex min-h-9 shrink-0 items-center rounded-full border px-3.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen ${
    active ? "border-ink bg-ink text-paper" : "border-rule bg-sheet text-ink-soft hover:border-rule-strong hover:text-ink"
  }`;
}
