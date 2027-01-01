"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { pageScope } from "@/lib/auth/access-routes";
import { useMayEdit } from "./RoleProvider";

/** Einstellungen nur zum Ansehen: alle Felder und Knoepfe der Seite sind aus, Links gehen weiter. Das eigene Konto bleibt offen. */
export function SettingsLock({ children }: { children: ReactNode }) {
  const mayEdit = useMayEdit();
  const pathname = usePathname();
  const locked = !mayEdit && pageScope(pathname ?? "/") !== null;
  return (
    <fieldset disabled={locked} className="contents">
      {children}
    </fieldset>
  );
}
