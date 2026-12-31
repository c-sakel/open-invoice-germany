"use client";

import { useRouter } from "next/navigation";
import { NavIcon } from "@/components/shell/NavIcons";

/** `iconOnly` (Abschluss-Review M8): Icon-Button fuer die eingeklappte Sidebar — sonst
 *  gaebe es dort keine Moeglichkeit, sich abzumelden. */
export function LogoutButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const router = useRouter();
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }
  if (iconOnly) {
    return (
      <button
        type="button"
        onClick={logout}
        aria-label="Abmelden"
        title="Abmelden"
        className="grid h-9 w-9 place-items-center rounded-md text-ink-muted hover:bg-well hover:text-ink"
      >
        <NavIcon name="logout" className="h-4 w-4" />
      </button>
    );
  }
  return (
    <button onClick={logout} className="min-h-9 text-sm text-ink-muted hover:text-ink">
      Abmelden
    </button>
  );
}
