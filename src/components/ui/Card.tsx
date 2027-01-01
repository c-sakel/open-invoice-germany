import type { ReactNode } from "react";

interface CardProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Flaeche auf dem Papier-Hintergrund (Phase 16f): weicher Schatten statt Linie, Titel links, Aktion rechts. */
export function Card({ title, action, children, className }: CardProps) {
  return (
    <section className={`card p-4 sm:p-5.5${className ? ` ${className}` : ""}`}>
      {(title || action) && (
        <div className="mb-3.5 flex items-center justify-between gap-3">
          {title ? <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">{title}</h2> : <span />}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
