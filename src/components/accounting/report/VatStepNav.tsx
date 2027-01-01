import { AllowedLink } from "@/components/auth/AllowedLink";
import { VAT_STEPS, type VatStepKey, type VatStepState } from "./vat-prepare-ui";

/** Schrittleiste: am Handy nur Nummern, ab `sm` mit Namen. Jeder Schritt ist anwählbar. */
export function VatStepNav({ current, states, hrefFor }: { current: number; states: Record<VatStepKey, VatStepState>; hrefFor: (step: number) => string }) {
  return (
    <nav aria-label="Schritte" className="print:hidden">
      <ol className="flex gap-1.5 sm:gap-3">
        {VAT_STEPS.map((s, i) => {
          const n = i + 1;
          const st = states[s.key];
          const active = n === current;
          const status = st.state === "done" ? "erledigt" : st.state === "open" ? `${st.count} offen` : "";
          return (
            <li key={s.key} className="min-w-0 flex-1">
              <AllowedLink
                href={hrefFor(n)}
                aria-current={active ? "step" : undefined}
                aria-label={`Schritt ${n}: ${s.title}${status ? `, ${status}` : ""}`}
                className={`block min-h-11 border-t-4 pt-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen ${active ? "border-pen font-semibold text-pen" : st.state === "done" ? "border-ledger text-ink-soft" : "border-rule-strong text-ink-soft"}`}
              >
                <span className="flex items-center justify-center gap-1 sm:justify-start">
                  <span aria-hidden="true">{st.state === "done" ? "✓" : n}</span>
                  <span className="hidden truncate sm:inline">{s.short}</span>
                  {st.state === "open" && <span className="tabular rounded-full bg-stamp-fill px-1.5 text-[0.625rem] font-semibold text-on-accent">{st.count > 99 ? "99+" : st.count}</span>}
                </span>
              </AllowedLink>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
