import type { ReactNode } from "react";

interface CardProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Flaeche auf dem Papier-Hintergrund (Phase 16f): Blatt mit feiner Linie, Titel links, Aktion rechts. */
export function Card({ title, action, children, className }: CardProps) {
  return (
    <section className={`rounded-[var(--radius-card)] border border-rule bg-sheet p-4 sm:p-5${className ? ` ${className}` : ""}`}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title ? <h2 className="text-base font-semibold text-ink">{title}</h2> : <span />}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
