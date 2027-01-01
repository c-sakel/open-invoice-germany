import Link from "next/link";
import type { ReactNode } from "react";

interface Props {
  title: string;
  subtitle?: ReactNode;
  /** Buttons/Links rechts (z. B. "Neue Rechnung"). */
  actions?: ReactNode;
  backHref?: string;
  backLabel?: string;
}

/** Einheitlicher Seitenkopf (Phase 11a): Titel links, Aktionen rechts, optional Zurueck-Link. */
export function PageHeader({ title, subtitle, actions, backHref, backLabel }: Props) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        {backHref && (
          <Link href={backHref} className="text-sm text-ink-muted hover:text-ink">
            ← {backLabel ?? "Zurück"}
          </Link>
        )}
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-ink">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-ink-muted">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
