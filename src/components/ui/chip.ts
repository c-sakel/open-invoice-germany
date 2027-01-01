/** Runder Filterknopf ueber Listen (Status, Reiter); gewaehlt = gefuellt. */
export function chipClass(active: boolean): string {
  return `inline-flex min-h-9 shrink-0 items-center rounded-full px-3.5 text-sm font-semibold transition-[background-color,color,box-shadow] duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen ${
    active ? "bg-pen-fill text-on-accent shadow-pen" : "bg-sheet text-ink-soft shadow-card hover:text-ink"
  }`;
}
