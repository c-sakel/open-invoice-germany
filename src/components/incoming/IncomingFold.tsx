import type { ReactNode } from "react";
import { CollapsibleSection } from "@/components/detail/CollapsibleSection";

/**
 * Einklappbarer Block der Belegseite. Die Bausteine bringen Rahmen und Ueberschrift selbst mit; beides entfaellt hier,
 * weil die Zeile zum Aufklappen den Titel schon nennt.
 */
export function IncomingFold({ title, summary, open = false, children }: { title: string; summary?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <CollapsibleSection
      title={title}
      summary={
        <span className="flex items-center gap-2 text-right [overflow-wrap:anywhere]">
          {summary}
          <span aria-hidden="true" className="transition-transform [details[open]>summary_&]:rotate-90">
            ›
          </span>
        </span>
      }
      defaultOpen={open}
    >
      <div className="space-y-3 text-sm [&>section]:rounded-none [&>section]:border-0 [&>section]:bg-transparent [&>section]:p-0 [&>section>h2]:hidden">{children}</div>
    </CollapsibleSection>
  );
}
