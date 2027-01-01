"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useGrant } from "@/components/auth/RoleProvider";
import { navGroupsFor } from "@/components/shell/Sidebar";
import { NavIcon } from "@/components/shell/NavIcons";
import { Card } from "@/components/ui/Card";

/** Startseite fuer Konten mit wenigen Bereichen: die eigenen Seiten als grosse Knoepfe statt einer leeren Seite. */
export function AreaLinks() {
  const groups = navGroupsFor(useGrant(), false).filter((g) => g.key !== "home" && g.key !== "einstellungen");
  if (groups.length === 0) return null;
  return (
    <Card title="Deine Bereiche">
      <ul className="grid gap-2 sm:grid-cols-2">
        {groups.flatMap((g) =>
          g.items.slice(0, 4).map((i) => (
            <li key={i.href}>
              <AllowedLink href={i.href} className="flex min-h-12 items-center gap-3 rounded-md bg-well/60 px-3 text-sm font-medium text-ink hover:bg-well">
                <NavIcon name={i.icon ?? g.icon} className="h-5 w-5 text-pen" />
                {i.label}
              </AllowedLink>
            </li>
          )),
        )}
      </ul>
    </Card>
  );
}
