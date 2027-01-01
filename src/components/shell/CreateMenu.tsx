// src/components/shell/CreateMenu.tsx
"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRole } from "@/components/auth/RoleProvider";
import { FloatingPanel } from "@/components/ui/FloatingPanel";
import { canAccess } from "@/lib/auth/access-routes";
import type { NavIconName } from "@/lib/nav";
import { NavIcon } from "./NavIcons";

/** Neues anlegen, von jeder Seite aus. Die Reihenfolge folgt der Häufigkeit. */
export const CREATE_ACTIONS: readonly { href: string; label: string; icon: NavIconName }[] = [
  { href: "/rechnungen/neu", label: "Rechnung schreiben", icon: "invoice" },
  { href: "/dokumente/neu", label: "Angebot schreiben", icon: "quote" },
  { href: "/eingang?scan=1", label: "Beleg scannen", icon: "mail" },
  { href: "/einnahmen/neu", label: "Einnahme erfassen", icon: "cash" },
  { href: "/kunden/neu", label: "Kunde anlegen", icon: "customer" },
  { href: "/projekte/neu", label: "Projekt anlegen", icon: "project" },
  { href: "/zeiten?neu=1", label: "Zeit eintragen", icon: "clock" },
  { href: "/aufgaben", label: "Aufgabe merken", icon: "check" },
];

export function CreateMenu({ onNavigate }: { onNavigate?: () => void }) {
  const role = useRole();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const actions = CREATE_ACTIONS.filter((a) => canAccess(role, a.href));
  if (actions.length === 0 || !canAccess(role, "/rechnungen/neu")) return null;
  function close() {
    setOpen(false);
    ref.current?.focus();
  }
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Neu anlegen"
        title="Neu anlegen"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-pen-fill text-on-accent shadow-pen transition-[background-color,transform] duration-150 hover:bg-pen-fill-hover active:scale-95"
      >
        <NavIcon name="plus" className="h-[18px] w-[18px]" />
      </button>
      <FloatingPanel
        anchorRef={ref}
        open={open}
        onClose={() => setOpen(false)}
        width={230}
        aria-label="Neu anlegen"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
        className="rounded-[var(--radius-lg)] bg-sheet-raised p-1.5 shadow-float"
      >
        {actions.map((a) => (
          <Link
            key={a.href}
            href={a.href}
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
            className="flex min-h-10 items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-well"
          >
            <NavIcon name={a.icon} className="h-4 w-4 text-ink-muted" />
            {a.label}
          </Link>
        ))}
      </FloatingPanel>
    </>
  );
}
