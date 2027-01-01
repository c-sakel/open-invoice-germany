import { AllowedLink } from "@/components/auth/AllowedLink";
import type { CategoryTotal } from "@/domain/incoming/category-totals";
import { listHref } from "@/lib/list-query";
import { formatCents } from "@/lib/money";

const SHOWN = 5;

/** Gebuchte Belege nach Kategorie, eine schlanke Zeile: die fuenf groessten, der Rest zusammengefasst. Klick filtert die Liste. */
export function CategoryTotals({ totals, params, active }: { totals: CategoryTotal[]; params: Record<string, string | undefined>; active: string | undefined }) {
  if (totals.length === 0) return null;
  const rest = totals.slice(SHOWN);
  return (
    <section aria-label="Gebucht nach Kategorie" className="text-sm">
      <ul className="flex items-baseline gap-x-5 gap-y-1 max-md:overflow-x-auto max-md:whitespace-nowrap md:flex-wrap">
        <li className="text-ink-muted">Gebucht, ohne Umsatzsteuer:</li>
        {totals.slice(0, SHOWN).map((t) => (
          <li key={t.key}>
            <AllowedLink prefetch={false} href={listHref("/eingang", { ...params, kategorie: t.key })} aria-current={t.key === active ? "true" : undefined} className={`hover:underline ${t.key === active ? "font-semibold text-pen" : "text-ink-soft"}`}>
              {t.name} <span className="tabular font-medium text-ink">{formatCents(t.cents, "EUR")}</span>
            </AllowedLink>
          </li>
        ))}
        {rest.length > 0 ? (
          <li className="text-ink-soft" title={rest.map((t) => t.name).join(", ")}>
            {rest.length} weitere <span className="tabular font-medium text-ink">{formatCents(rest.reduce((sum, t) => sum + t.cents, 0), "EUR")}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
