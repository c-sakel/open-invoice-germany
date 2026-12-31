import Link from "next/link";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { buttonClass } from "./Button";

interface EmptyStateProps {
  text: string;
  action?: { label: string; href: string };
  /** Ohne eigene Flaeche: steht schon in einer Karte. */
  plain?: boolean;
}

/** Leerer Zustand einer Liste: Satz plus optional eine Handlung als Link. */
export function EmptyState({ text, action, plain = false }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-center gap-3 px-4 py-10 text-center${plain ? "" : " rounded-[var(--radius-card)] bg-well"}`}>
      <p className="text-sm text-ink-soft">{text}</p>
      {action && (
        <IfAllowed href={action.href}>
          <Link href={action.href} className={buttonClass("secondary", "sm")}>
            {action.label}
          </Link>
        </IfAllowed>
      )}
    </div>
  );
}
