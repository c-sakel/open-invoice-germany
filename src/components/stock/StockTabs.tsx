import { AllowedLink } from "@/components/auth/AllowedLink";
import { ScanField } from "./ScanField";

const TABS = [
  { key: "bestand", href: "/lager", label: "Bestand" },
  { key: "orte", href: "/lager/orte", label: "Lagerorte" },
  { key: "etiketten", href: "/lager/etiketten", label: "Etiketten" },
] as const;

/** Reiter der Lagerseiten; darunter das Feld zum Scannen oder Suchen (nicht bei den Etiketten). */
export function StockTabs({ active, locationId, q }: { active: (typeof TABS)[number]["key"]; locationId?: string; q?: string }) {
  return (
    <div className="space-y-4">
      <nav aria-label="Lager" className="flex gap-5 border-b border-rule text-sm">
        {TABS.map((t) => (
          <AllowedLink
            key={t.key}
            href={t.href}
            aria-current={active === t.key ? "page" : undefined}
            className={`-mb-px inline-flex min-h-11 items-center border-b-2 px-1 font-medium ${active === t.key ? "border-pen text-pen" : "border-transparent text-ink-muted hover:text-ink"}`}
          >
            {t.label}
          </AllowedLink>
        ))}
      </nav>
      {active !== "etiketten" && <ScanField locationId={locationId} q={q} />}
    </div>
  );
}
