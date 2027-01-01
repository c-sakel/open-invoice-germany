const STEPS = ["Schlüssel holen", "Verbinden", "Ansehen und einschalten"] as const;

/** Die drei Schritte beim Verbinden; `from`/`to` = was auf dieser Seite zu tun ist. */
export function ShopSteps({ from, to }: { from: number; to: number }) {
  return (
    <ol className="flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label="Schritte">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const active = n >= from && n <= to;
        return (
          <li key={label} aria-current={active ? "step" : undefined} className={`flex items-center gap-2 ${active ? "font-semibold text-ink" : "text-ink-muted"}`}>
            <span aria-hidden="true" className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-bold ${active ? "bg-pen-fill text-on-accent" : "bg-well text-ink-soft"}`}>
              {n < from ? "✓" : n}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}
